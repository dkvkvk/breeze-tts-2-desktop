'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { masterExport, pcm24kWav, encodeMp3FromTimeline, parseSrtCues } = require('./audio-export');
const { storedZip } = require('./zip-stream');
const { json, readJson, attachment } = require('./routes/http-utils');

const RATE = 24000;
const MAX_CHAPTERS = 200;
const MAX_AUDIO = 120 * 1024 * 1024;
const MAX_ALL_AUDIO = 512 * 1024 * 1024;
const MAX_SRT = 1024 * 1024;
const MAX_ALL_SRT = 16 * 1024 * 1024;
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const failure = (status, message) => Object.assign(new Error(message), { status });

function validate(body) {
  const { ids, mode, preset, format } = body || {};
  if (Object.keys(body || {}).length !== 4 || !Array.isArray(ids) || !ids.length || ids.length > MAX_CHAPTERS ||
      ids.some(id => typeof id !== 'string' || !idPattern.test(id)) || new Set(ids).size !== ids.length ||
      !['split', 'merged'].includes(mode) || !['audiobook', 'podcast'].includes(preset) ||
      !['wav', 'mp3'].includes(format)) throw failure(400, '请选择 1–200 个不同的已完成章节、导出方式、母带预设和音频格式。');
  return { ids, mode, preset, format };
}

function titleOf(value, n) {
  return String(value || '').toWellFormed().replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, ' ')
    .replace(/\s+/gu, ' ').trim().slice(0, 70).toWellFormed() || '第 ' + n + ' 章';
}

function asset(artifact, name, max) {
  if (!artifact || typeof artifact.path !== 'string' || !path.isAbsolute(artifact.path) ||
      path.basename(artifact.path) !== name || !Number.isSafeInteger(artifact.size) || artifact.size < 0) {
    throw failure(404, '所选章节缺少音频或字幕，请重新生成。');
  }
  if (artifact.size > max) throw failure(413, '所选章节的文件超过导出上限。');
  return { path: artifact.path, size: artifact.size };
}

function time(samples) {
  const seconds = Math.floor(samples / RATE);
  const mmss = [Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
  return seconds >= 3600 ? String(Math.floor(seconds / 3600)).padStart(2, '0') + ':' + mmss : mmss;
}

function wavHeader(bytes) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(bytes + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);
  return header;
}

function boundedRead({ path: file, size }) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.size !== size || fs.lstatSync(path.dirname(file)).isSymbolicLink()) {
    throw failure(409, '章节文件已变化，请刷新后重试。');
  }
  const fd = fs.openSync(file, 'r');
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== size) {
      throw failure(409, '章节文件已变化，请刷新后重试。');
    }
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const n = fs.readSync(fd, bytes, offset, size - offset, offset);
      if (!n) throw failure(409, '章节文件已变化，请刷新后重试。');
      offset += n;
    }
    return bytes;
  } finally { fs.closeSync(fd); }
}

function combinedCues(srt, offset, samples, firstIndex) {
  if (!srt.trim()) return [];
  let cues;
  try { cues = parseSrtCues(srt); }
  catch { throw failure(422, '有章节字幕格式无效，请重新生成该章节。'); }
  const shift = Math.round(offset * 1000 / RATE);
  const next = Math.round((offset + samples) * 1000 / RATE);
  const clock = ms => [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
    .map(n => String(n).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0');
  const lines = [];
  for (const cue of cues) {
    const start = Math.min(shift + cue.start, next);
    const end = Math.min(shift + cue.end, next);
    if (end <= start) continue;
    lines.push((firstIndex + lines.length + 1) + '\n' + clock(start) + ' --> ' + clock(end) + cue.settings + '\n' + cue.text + '\n');
  }
  return lines;
}

async function renderAlbum({ chapters, mode, preset, format, dir }) {
  const files = [];
  const makeFile = (name, filename, bytes) => {
    const file = path.join(dir, filename);
    fs.writeFileSync(file, bytes, { flag: 'wx' });
    files.push({ name, file, size: Buffer.byteLength(bytes) });
  };
  const stamps = [];
  const chapterMetrics = [];
  const cues = [];
  const cached = [];
  const mergedPath = path.join(dir, 'book.wav');
  const mergedFd = mode === 'merged' && format === 'wav' ? fs.openSync(mergedPath, 'wx') : null;
  let samples = 0;
  try {
    if (mergedFd !== null) fs.writeFileSync(mergedFd, wavHeader(0));
    for (const [i, chapter] of chapters.entries()) {
      const wav = boundedRead(chapter.wav);
      const srt = boundedRead(chapter.srt).toString('utf8');
      let length;
      try { length = pcm24kWav(wav).byteLength / 2; }
      catch { throw failure(422, '某一章节不含有效的 24 kHz 单声道 PCM WAV。'); }
      const split = mode === 'split';
      const audio = await masterExport({ voiceWav: wav, format: split ? format : 'wav', options: { preset },
        onMetrics: metrics => chapterMetrics.push({ number: i + 1, title: chapter.title, startSample: samples, sampleCount: length, ...metrics }) });
      stamps.push(time(samples) + ' ' + chapter.title);
      if (split) {
        const number = String(i + 1).padStart(2, '0');
        const slug = chapter.title.replace(/[<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '') || '章节';
        const name = number + '_' + slug;
        makeFile(name + '.' + format, i + '.' + format, audio);
        makeFile(name + '.srt', i + '.srt', srt);
      } else {
        cues.push(...combinedCues(srt, samples, length, cues.length));
        const pcm = pcm24kWav(audio);
        if (mergedFd !== null) fs.writeFileSync(mergedFd, pcm);
        else {
          const file = path.join(dir, i + '.pcm');
          fs.writeFileSync(file, pcm, { flag: 'wx' });
          // The encoder reads this getter once per chapter. Keep only one PCM
          // chapter resident, but use one MP3 encoder for the entire book.
          cached.push({ samples: length, get chunks() { return [fs.readFileSync(file)]; } });
        }
      }
      samples += length;
    }
    if (mode === 'merged') {
      if (format === 'wav') {
        const header = wavHeader(samples * 2);
        fs.writeSync(mergedFd, header, 0, header.length, 0);
        files.push({ name: 'book.wav', file: mergedPath, size: header.length + samples * 2 });
      } else {
        makeFile('book.mp3', 'book.mp3', await encodeMp3FromTimeline(cached, 0, RATE));
      }
      makeFile('book.srt', 'book.srt', cues.join('\n'));
    }
    const marker = mode === 'merged' ? 'timestamps.txt' : 'chapters.txt';
    makeFile(marker, marker, stamps.join('\n') + '\n');
    // Per-chapter measurements describe the PCM mastering signal, including
    // each chapter's actual offset in the merged version, rather than MP3 padding.
    makeFile('metadata.json', 'metadata.json', JSON.stringify({ sampleRate: RATE, preset, mode, format,
      measurement: 'pre-encoding-pcm', chapters: chapterMetrics }, null, 2) + '\n');
    return files;
  } finally {
    if (mergedFd !== null) fs.closeSync(mergedFd);
  }
}

function createBookAlbum({ getChapter, renderLock, WorkerType = Worker }) {
  return async (req, res) => {
    if (req.method !== 'POST') return json(res, { error: '不支持的请求方法。' }, 405);
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      return json(res, { error: '请选择 JSON 导出参数。' }, 415);
    }
    let dir;
    let worker;
    let exit;
    let terminated;
    let rendering = false;
    const controller = new AbortController();
    const abort = () => {
      if (res.writableEnded) return;
      controller.abort();
      if (worker) terminated ||= worker.terminate();
    };
    res.once('close', abort);
    try {
      const { ids, ...options } = validate(await readJson(req, 16 * 1024));
      if (renderLock.busy) throw failure(409, '正在处理另一份音频，请稍候。');
      if (res.destroyed) return;
      renderLock.busy = rendering = true;
      const chapters = [];
      let audioBytes = 0, srtBytes = 0;
      for (const [i, id] of ids.entries()) {
        controller.signal.throwIfAborted();
        const found = await getChapter(id);
        const wav = asset(found?.wav, 'chapter.wav', MAX_AUDIO);
        const srt = asset(found?.srt, 'chapter.srt', MAX_SRT);
        if (path.dirname(wav.path) !== path.dirname(srt.path)) throw failure(409, '章节文件路径无效。');
        audioBytes += wav.size;
        srtBytes += srt.size;
        if (audioBytes > MAX_ALL_AUDIO || srtBytes > MAX_ALL_SRT) throw failure(413, '专辑音频超过 512 MiB 或字幕超过 16 MiB，请分组导出。');
        chapters.push({ title: titleOf(found.title, i + 1), wav, srt });
      }
      const temp = path.resolve(os.tmpdir());
      dir = await fsp.mkdtemp(path.join(temp, 'voicetrack-album-'));
      if (path.dirname(dir) !== temp) { dir = null; throw new Error('Unexpected album scratch location.'); }
      controller.signal.throwIfAborted();
      worker = new WorkerType(__filename, { workerData: { bookAlbum: { dir, chapters, ...options } } });
      exit = new Promise(resolve => worker.once('exit', resolve));
      const result = await new Promise((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', () => reject(new Error('Album worker exited.')));
      });
      await exit;
      worker = null;
      if (res.destroyed) return;
      if (result.error) throw failure(result.status, result.error);
      const archive = storedZip(result.files, controller.signal);
      res.writeHead(200, {
        'Content-Type': 'application/zip', 'Content-Length': archive.size,
        'Content-Disposition': attachment('VoiceTrackStudio-album.zip'), 'Cache-Control': 'no-store'
      });
      await pipeline(archive.stream(), res, { signal: controller.signal });
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      return json(res, { error: error.status ? error.message : '无法导出多章专辑，请检查章节文件。' }, error.status || 500);
    } finally {
      res.removeListener('close', abort);
      if (worker) {
        terminated ||= worker.terminate();
        await terminated.catch(() => {});
        await exit;
      }
      if (dir) await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 }).catch(() => {});
      if (rendering) renderLock.busy = false;
    }
  };
}

if (!isMainThread && workerData?.bookAlbum) {
  renderAlbum(workerData.bookAlbum).then(files => {
    parentPort.postMessage({ files });
  }).catch(error => {
    parentPort.postMessage({ status: error.status || 500, error: error.status ? error.message : '专辑的音频或字幕无法处理。' });
  });
}

module.exports = { createBookAlbum };
