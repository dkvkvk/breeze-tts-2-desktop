'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { setTimeout: sleep } = require('node:timers/promises');

const { describeSpeakers } = require('./chapter-jobs');
const { voiceNames } = require('./routes/voices');

const maxBytes = 10 * 1024 * 1024;
const defaults = Object.freeze({
  enabled: false, inputDir: '', outputDir: '', castSheetName: '', mode: 'dialogue', format: 'wav',
  masterPreset: 'raw', deEss: false, tone: 'neutral', pauseMs: 500, includeSpeakers: false
});

class WatchError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const unavailable = () => new WatchError('无法访问文件夹，请检查目录和权限。');
const unsafe = () => new WatchError('请使用已存在的独立本地目录，不能是根目录、链接、系统或应用目录。');
const same = (a, b) => path.relative(a, b) === '';
const inside = (a, b) => {
  const rel = path.relative(a, b);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
};
function directory(input, reserved) {
  if (typeof input !== 'string' || !input || input.length > 1024 || !path.isAbsolute(input) ||
      /[\0-\x1f]|^(?:\\\\|\/\/)|(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(input)) throw unsafe();
  if (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(input) ||
      /[:*"<>?|]|[ .](?:[\\/]|$)/.test(input.slice(2)))) throw unsafe();
  const resolved = path.resolve(input);
  const root = path.parse(resolved).root;
  if (same(root, resolved)) throw unsafe();
  const protectedDirs = [...reserved];
  if (process.platform === 'win32') {
    protectedDirs.push(process.env.SystemRoot, process.env.windir, process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'], process.env.ProgramData);
    for (const system of ['Windows', 'Program Files', 'Program Files (x86)', 'System Volume Information', '$Recycle.Bin']) {
      protectedDirs.push(path.join(root, system));
    }
  } else protectedDirs.push('/bin', '/etc', '/dev', '/proc', '/sys', '/usr', '/var/lib', '/boot');
  const forbidden = value => protectedDirs.some(d => d && (inside(d, value) || inside(value, d)));
  if (forbidden(resolved)) throw unsafe();
  try {
    const checkChain = target => {
      const targetRoot = path.parse(target).root;
      if (same(targetRoot, target)) throw unsafe();
      let cursor = target;
      while (!same(cursor, targetRoot)) {
        const info = fs.lstatSync(cursor);
        if (!info.isDirectory() || info.isSymbolicLink()) throw unsafe();
        cursor = path.dirname(cursor);
      }
    };
    checkChain(resolved);
    const actual = fs.realpathSync.native(resolved);
    if (forbidden(actual)) throw unsafe();
    if (!same(actual, resolved)) {
      // On Windows, 8.3 short names (e.g. RUNNER~1) and letter casing expand in realpath without any symlink.
      if (process.platform !== 'win32') throw unsafe();
      checkChain(actual);
      const a = fs.lstatSync(resolved);
      const b = fs.lstatSync(actual);
      if (a.dev !== b.dev || a.ino !== b.ino) throw unsafe();
    }
    return actual;
  } catch (error) { throw error instanceof WatchError ? error : unavailable(); }
}

function validateConfig(raw, reserved = []) {
  if (!raw || Object.getPrototypeOf(raw) !== Object.prototype ||
      Object.keys(raw).some(key => !Object.hasOwn(defaults, key))) throw new WatchError('规则字段无效。');
  const opts = { ...defaults, ...raw };
  if (![opts.enabled, opts.includeSpeakers, opts.deEss].every(v => typeof v === 'boolean') ||
      typeof opts.castSheetName !== 'string' || opts.castSheetName.length > 60 ||
      !['dialogue', 'script'].includes(opts.mode) || !['wav', 'mp3'].includes(opts.format) ||
      !['raw', 'audiobook', 'podcast'].includes(opts.masterPreset) ||
      !['neutral', 'warm', 'clear'].includes(opts.tone) || ![0, 250, 500, 1000].includes(opts.pauseMs)) {
    throw new WatchError('请检查剧组、格式、母带和停顿设置。');
  }
  for (const key of ['inputDir', 'outputDir']) {
    if (opts[key] !== '' || opts.enabled) opts[key] = directory(opts[key], reserved);
  }
  if (opts.inputDir && opts.outputDir && (inside(opts.inputDir, opts.outputDir) || inside(opts.outputDir, opts.inputDir))) {
    throw new WatchError('输入与输出目录不能相同，也不能互为父子目录。');
  }
  return opts;
}

const sameFile = (a, b) => !!b?.isFile() && a.dev === b.dev && a.ino === b.ino &&
  a.size === b.size && a.mtimeMs === b.mtimeMs;
const stat = name => fs.lstatSync(name, { throwIfNoEntry: false });
const candidate = name => !name.startsWith('.') && !name.startsWith('~$') &&
  !/[\\/\0-\x1f:]/.test(name) && !/\.error\.txt$/i.test(name) && /\.(?:txt|md|epub|docx)$/i.test(name);

function readSafe(file, before, limit) {
  if (!before?.isFile() || before.nlink !== 1 || before.size > limit) throw new WatchError('文件过大、不可用或具有多个链接。');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!sameFile(before, fs.fstatSync(fd))) throw new WatchError('文件正在变化。');
    const data = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < data.length) {
      const n = fs.readSync(fd, data, offset, data.length - offset, offset);
      if (!n) throw new WatchError('文件写入尚未完成。');
      offset += n;
    }
    if (!sameFile(before, fs.fstatSync(fd))) throw new WatchError('文件正在变化。');
    return data;
  } finally { fs.closeSync(fd); }
}

function readSettings(file, limit) {
  return JSON.parse(readSafe(file, stat(file), limit).toString('utf8'));
}

function doWork(module, data, transferList, signal, timeoutMs) {
  signal.throwIfAborted();
  const worker = new Worker(module, { workerData: data, transferList });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('worker time limit')), timeoutMs);
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', msg => msg?.error ? reject(new Error('worker failed')) : resolve(msg));
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('worker closed')));
    worker.once('exit', () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
    });
  }).finally(() => worker.terminate());
}

// Parse only the bundled extractor; a hostile compressed document cannot block the main process.
if (!isMainThread && workerData?.watchImport) {
  const { name, document, parser } = workerData.watchImport;
  try {
    const source = require(parser);
    const bytes = Buffer.from(document);
    const text = /\.epub$/i.test(name)
      ? require('./book-splitter').splitBook({ filename: name, data: bytes, parser: source, rule: 'single' }).chapters[0]?.text
      : source.extractDocument(name, bytes).text;
    if (!text?.trim() || text.length > 100000 || text.includes('\0')) throw new Error('invalid document');
    parentPort.postMessage({ text });
  } catch { parentPort.postMessage({ error: true }); }
}

async function renderDocument(opts, { name, data, config, signal, update }) {
  const { uiDir, repoPluginsDir, dataRoot, spokenSnapshot, activeSrvPort, renderLock } = opts;
  const chapter = require(path.resolve(uiDir, 'chapter.js'));
  const audio = require(path.resolve(uiDir, 'longform.js'));
  const parser = path.resolve(repoPluginsDir, 'ai-director', 'extractor.js');
  const document = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  const { text } = await doWork(__filename, { watchImport: { name, document, parser } }, [document], signal, 20000)
    .catch(() => { throw new WatchError('文稿读取失败，请确认文件完整，正文在 10 万字以内。'); });
  const speak = spokenSnapshot();
  const project = chapter.readDocument(text, config.mode === 'dialogue' ? 'novel' : 'script');
  project.pauseMs = config.pauseMs;
  for (const line of project.segments) if (!line.speakerId) line.speakerId = chapter.narratorId;
  const url = () => 'http://127.0.0.1:' + activeSrvPort() + '/v1/';
  async function fetchEngine(endpoint, body) {
    while (true) {
      signal.throwIfAborted();
      let response;
      if (opts.ready()) {
        try {
          response = await fetch(url() + endpoint, {
            method: body ? 'POST' : 'GET', body, redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(600000)])
          });
        } catch (error) {
          signal.throwIfAborted();
          if (error.name === 'TimeoutError') throw new WatchError('引擎请求超时，请检查模型。');
        }
        if (response && ![409, 429, 502, 503, 504].includes(response.status)) return response;
        await response?.body?.cancel();
      }
      update({ waiting: true });
      await sleep(1100, undefined, { signal });
    }
  }
  const voicesResponse = await fetchEngine('voices');
  if (!voicesResponse.ok) throw new WatchError('无法读取音色库。');
  const voices = (await voicesResponse.json()).filter(v => v.saved);
  const savedIds = voices.map(v => v.id);
  if (config.castSheetName) {
    let sheet;
    try {
      const sheets = readSettings(path.join(dataRoot, 'cast-sheets.json'), 8 * 1024 * 1024);
      sheet = sheets.find(s => s.name === config.castSheetName);
    } catch { /* A missing or corrupt cast sheet must not silently change the cast. */ }
    if (!Array.isArray(sheet?.roles)) throw new WatchError('所选剧组表已失效，请重新选择。');
    chapter.applyCastSheet(project.roles, sheet.roles, savedIds, true);
  }
  chapter.fillDefaultVoices(project.roles, savedIds);
  for (const role of project.roles) {
    if (!role.voiceId && role.id !== chapter.narratorId) role.voiceId = savedIds[0] || '';
  }
  const pieces = chapter.prepare(project), clips = new Map();
  const attribution = describeSpeakers(pieces, voiceNames(dataRoot, voices));
  update({ total: pieces.length + 1, waiting: false });
  await chapter.synthesize(pieces, clips, config.pauseMs, piece => {
    const form = new FormData();
    form.append('text', speak(piece.text));
    if (piece.voiceId) form.append('voice_id', piece.voiceId);
    if (piece.instruction) form.append('instruction', piece.instruction);
    return fetchEngine('audio/speech', form);
  }, signal, () => update({ done: clips.size, waiting: false }));
  const timeline = chapter.timeline(pieces, clips, config.pauseMs, config.includeSpeakers);
  const voiceWav = await audio.wav(timeline.completed, timeline.gapSamples).arrayBuffer();
  const srtText = audio.srt(timeline.completed);
  while (renderLock.busy) await sleep(350, undefined, { signal });
  signal.throwIfAborted();
  renderLock.busy = true;
  try {
    const { bytes } = await doWork(require.resolve('./audio-export'), {
      audioExport: { voiceWav, format: config.format, zipPath: path.resolve(uiDir, 'audio.js'),
        options: { preset: config.masterPreset, deEsser: config.deEss, tone: config.tone } }
    }, [voiceWav], signal, 600000);
    return { audioBuffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), srtText,
      ...attribution, durationSec: timeline.samples / audio.sampleRate, text };
  } finally { renderLock.busy = false; }
}

function safeFolder(base, name) {
  const dir = path.join(base, name);
  if (!stat(dir)) fs.mkdirSync(dir);
  if (!stat(dir)?.isDirectory() || !same(fs.realpathSync.native(dir), dir)) throw unsafe();
  return dir;
}

function freeStem(dir, base, extensions) {
  const stem = base.slice(0, 150).replace(/[. ]+$/g, '') || 'document';
  for (let i = 0; i < 1000; i++) {
    const trial = path.join(dir, stem + (i ? '-' + i : ''));
    if (extensions.every(ext => !stat(trial + ext))) return trial;
  }
  throw new WatchError('同名文件过多，请清理后重试。');
}

// Never replace an older source or output. Use an exclusive hard link or an
// exclusive copy on a volume without links, then verify the source again.
function moveSource(source, before, name, config, failure) {
  const dir = safeFolder(config.inputDir, failure ? 'failed' : 'processed');
  const { name: stem, ext } = path.parse(name);
  const dest = freeStem(dir, stem, failure ? [ext, '.error.txt'] : [ext]);
  const target = dest + ext;
  if (!sameFile(before, stat(source))) throw new WatchError('文件正在变化。');
  try { fs.linkSync(source, target); }
  catch (e) {
    if (!['EPERM', 'ENOSYS', 'ENOTSUP', 'EXDEV'].includes(e.code)) throw e;
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  }
  try {
    if (!sameFile(before, stat(source))) throw new WatchError('文件正在变化。');
    fs.unlinkSync(source);
  } catch (error) { fs.unlinkSync(target); throw error; }
  if (failure) fs.writeFileSync(dest + '.error.txt', failure + '\n', { flag: 'wx', mode: 0o600 });
}

function publish(config, name, result, store) {
  const title = path.parse(name).name;
  const ext = '.' + config.format;
  const dest = freeStem(config.outputDir, title, [ext, '.srt']);
  const owned = [];
  try {
    for (const [suffix, data] of [[ext, result.audioBuffer], ['.srt', result.srtText]]) {
      const file = dest + suffix;
      const fd = fs.openSync(file, 'wx', 0o600);
      owned.push(file);
      try { fs.writeFileSync(fd, data); }
      finally { fs.closeSync(fd); }
    }
    store.save({ ...result, title, source: '热文件夹', format: config.format, noEviction: true });
  } catch (error) {
    for (const file of owned) fs.rmSync(file, { force: true });
    if (error?.code === 'OUTPUT_INDEX_UNSAFE') throw new WatchError(error.message);
    throw new WatchError('写入输出或归档失败，请检查可用空间和成品库容量。');
  }
}

function createWatchFolder(context) {
  const { dataRoot, installDir, ready, busy, getOutputs, log, render = renderDocument } = context;
  const reserved = [dataRoot, installDir].filter(Boolean);
  const file = dataRoot && path.join(dataRoot, 'watch-config.json');
  let config = { ...defaults }, timer, active, error = '', processed = 0, failed = 0, lastFinish;
  const history = [], queue = new Map();
  let closing = false;

  function save(raw) {
    if (!file) throw unavailable();
    const next = validateConfig(raw, reserved);
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, file);
    } catch {
      fs.rmSync(temp, { force: true });
      throw new WatchError('无法保存热文件夹规则。', 500);
    }
    activate(next);
    return snapshot();
  }
  function activate(next) {
    clearInterval(timer);
    active?.controller.abort();
    queue.clear();
    config = next;
    error = '';
    if (config.enabled && !closing) {
      timer = setInterval(scan, 650);
      timer.unref?.();
      scan();
    }
  }

  function observe(name) {
    const info = stat(path.join(config.inputDir, name));
    if (!info?.isFile() || info.nlink !== 1) return null;
    const previous = queue.get(name);
    const now = performance.now();
    if (previous && sameFile(previous.info, info)) {
      if (now - previous.since >= 600) previous.stable = true;
      return previous;
    }
    return { info, since: now, stable: false };
  }
  function scan() {
    if (!config.enabled || closing) return;
    try {
      validateConfig(config, reserved);
      const names = new Set(fs.readdirSync(config.inputDir).filter(candidate));
      for (const name of queue.keys()) if (!names.has(name)) queue.delete(name);
      for (const name of names) {
        if (queue.size >= 512 && !queue.has(name)) continue;
        const record = observe(name);
        if (record) queue.set(name, record);
        else queue.delete(name);
      }
      error = '';
      if (active || !queue.size || !ready() || busy()) return;
      for (const [name, record] of queue) {
        if (!record.stable) continue;
        const controller = new AbortController();
        active = { id: randomUUID(), name, controller, start: Date.now(), done: 0, total: 1, waiting: false };
        processOne(name, record.info, config, active)
          .catch(() => {
            // A filesystem failure while moving a completed job must not keep
            // rendering the same document in a loop.
            try { save({ ...config, enabled: false }); }
            catch { activate({ ...config, enabled: false }); }
            error = '已暂停：无法安全移动原稿。请检查目录及同名成品后再开启。';
            log?.('watch-error', { reason: 'storage' });
          })
          .finally(() => { active = null; });
        break;
      }
    } catch {
      error = '目录已不可用，请检查权限或重新选择。';
    }
  }
  async function processOne(name, before, rule, current) {
    const source = path.join(rule.inputDir, name);
    const signal = current.controller.signal;
    let result, failure = '';
    log?.('watch-start');
    try {
      if (before.size > maxBytes) throw new WatchError('文件超过 10 MiB，请拆分后再试。');
      const data = readSafe(source, before, maxBytes);
      result = await render(context, { name, config: rule, data, signal, update: patch => Object.assign(current, patch) });
    } catch (error) {
      failure = error instanceof WatchError ? error.message : '无法合成，请检查文稿格式、角色音色和模型状态。';
    }
    if (signal.aborted || closing || config !== rule) return;
    validateConfig(rule, reserved);
    const info = stat(source);
    if (!sameFile(before, info) || info.nlink !== 1) { queue.delete(name); return; }
    if (!failure) {
      // Refuse unsafe archive links before committing an otherwise successful result.
      safeFolder(rule.inputDir, 'processed');
      try { publish(rule, name, result, getOutputs()); }
      catch (error) { failure = error instanceof WatchError ? error.message : '成品写入失败。'; }
    }
    moveSource(source, before, name, rule, failure);
    queue.delete(name);
    if (failure) failed++;
    else processed++;
    lastFinish = { id: current.id, failed: !!failure, start: current.start, ended: Date.now() };
    history.unshift({ name, failed: !!failure, error: failure, time: lastFinish.ended });
    if (history.length > 12) history.pop();
    log?.(failure ? 'watch-error' : 'watch-complete', { durationMs: lastFinish.ended - current.start });
  }
  function taskStatus() {
    const task = active && !active.controller.signal.aborted
      ? { id: active.id, done: active.done, total: active.total, waiting: active.waiting, start: active.start }
      : null;
    return { task, queued: Math.max(0, queue.size - Number(!!task)), lastFinish };
  }
  function snapshot() {
    return { config, error, processed, failed, history, ...taskStatus(),
      status: !config.enabled ? 'paused' : error ? 'unavailable' : active ? (active.waiting ? 'waiting' : 'running')
        : queue.size && (!ready() || busy()) ? 'waiting' : 'watching' };
  }
  function close() {
    closing = true;
    active?.controller.abort();
    clearInterval(timer);
    queue.clear();
  }
  function start() {
    if (!file || closing) return;
    try {
      activate(stat(file) ? validateConfig(readSettings(file, 16384), reserved) : { ...defaults });
    } catch { activate({ ...defaults }); error = '规则失效，监控未启动。请重新设置本机目录。'; }
  }
  function stop() {
    try { return save({ ...config, enabled: false }); }
    catch (err) {
      if (!(err instanceof WatchError) || err.status >= 500) throw err;
      return save({ ...config, enabled: false, inputDir: '', outputDir: '' });
    }
  }
  return { start, save, close, stop, snapshot, taskStatus, isBusy: () => !!active };
}

module.exports = { directory, createWatchFolder, validateConfig, WatchError };
