'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { timingSafeEqual } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { voiceNames } = require('./routes/voices');
const { createChapterJobs, JobError } = require('./chapter-jobs');
const { createChapterAI } = require('./chapter-ai');

const { MAX_TEXT } = require('./lexicon');
const { streamFile, attachment, meterHeaders } = require('./routes/http-utils');
const { Worker } = require('node:worker_threads');
const formats = { wav: 'chapter.wav', mp3: 'chapter.mp3', stems: 'chapter-stems.zip' };
const presetNames = ['raw', 'audiobook', 'podcast'];

function fileVersion(file) {
  if (!file) return '';
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat?.isFile() ? stat.size + ':' + stat.mtimeNs : '';
}

function requireValid(value) {
  if (!value) throw new JobError(400, 'invalid_parameter', '参数名称、类型或范围无效。');
}
function keys(object, allowed) {
  requireValid(object && typeof object === 'object' && !Array.isArray(object) &&
    Object.keys(object).every(key => allowed.includes(key)));
}
function query(url, allowed) {
  const values = Object.fromEntries(url.searchParams);
  keys(values, allowed);
  requireValid(Object.keys(values).length === url.searchParams.size);
  return values;
}
function exportSettings(body, defaults = {}) {
  const { format = defaults.format || 'wav', masterPreset = defaults.masterPreset || 'raw' } = body;
  requireValid(typeof format === 'string' && Object.hasOwn(formats, format) && presetNames.includes(masterPreset));
  return { format, masterPreset };
}
function validateAgentJob(body) {
  const common = ['title', 'pauseMs', 'includeSpeakers', 'format', 'masterPreset'];
  const single = typeof body?.text === 'string';
  keys(body, common.concat(single ? ['text', 'instruction', 'voiceId'] : ['roles', 'segments', 'source', 'mode', 'ranges', 'workspace']));
  requireValid((body.includeSpeakers === undefined || typeof body.includeSpeakers === 'boolean') &&
    (body.title === undefined || (typeof body.title === 'string' && body.title.length <= 100)) &&
    (body.pauseMs === undefined || [0, 250, 500, 1000].includes(body.pauseMs)));
  if (single) {
    requireValid(body.text.length > 0 && body.text.length <= 100000 &&
      (body.voiceId === undefined || typeof body.voiceId === 'string') &&
      (body.instruction === undefined || typeof body.instruction === 'string'));
  } else {
    requireValid(Array.isArray(body.roles) && Array.isArray(body.segments) && body.roles.length <= 64 && body.segments.length <= 1000);
    for (const role of body.roles) keys(role, ['id', 'name', 'voiceId', 'instruction']);
    for (const segment of body.segments) keys(segment, ['speakerId', 'text', 'slot', 'instruction', 'cfgScale', 'seed']);
    requireValid((body.source === undefined || typeof body.source === 'string') &&
      (body.mode === undefined || ['novel', 'script'].includes(body.mode)) &&
      (body.workspace === undefined || ['chapter', 'longform'].includes(body.workspace)));
  }
}

function filterOutputs(url, store, base) {
  const { keyword = '', source = '', favorite, limit = '50', offset = '0' } =
    query(url, ['keyword', 'source', 'favorite', 'limit', 'offset']);
  requireValid(keyword.length <= 100 && source.length <= 64 && [undefined, 'true', 'false'].includes(favorite) &&
    /^[1-9]\d{0,2}$/.test(limit) && +limit <= 100 && /^(?:0|[1-9]\d{0,4})$/.test(offset) && +offset <= 10000);
  const words = keyword.trim().toLowerCase().split(/\s+/);
  const items = store.list().items.filter(item => {
    if (source && item.source !== source) return false;
    if (favorite !== undefined && item.favorite !== (favorite === 'true')) return false;
    const haystack = [item.title, item.voice, item.text, item.source, ...item.tags,
      ...(item.voiceRefs || []).flatMap(ref => [ref.role, ref.displayName, ref.voiceId])].join(' ').toLowerCase();
    return words.every(word => haystack.includes(word));
  });
  return {
    total: items.length,
    items: items.slice(+offset, +offset + +limit).map(({ id, title, voice, voiceRefs, source, favorite, format, bytes, createdAt, durationSec, tags, srtFile }) => ({
      id, title, voice, voiceRefs, source, favorite, format, bytes, createdAt, durationSec, tags,
      audioUrl: base + id + '/audio', srtUrl: srtFile ? base + id + '/srt' : null
    }))
  };
}

const maxBody = 1024 * 1024;

function equalToken(expected, received) {
  const bytes = Buffer.from(received);
  return bytes.length === expected.length && timingSafeEqual(expected, bytes);
}

async function jsonBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    throw new JobError(415, 'invalid_content_type', '请以 JSON 提交任务。');
  }
  const chunks = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.byteLength;
    if (size > maxBody) {
      req.resume();
      throw new JobError(413, 'payload_too_large', '请求超过体积限制。');
    }
    chunks.push(part);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch (error) { throw new JobError(400, 'invalid_json', '请求 JSON 无效。'); }
}

function createAgentApi({ token, desktopToken, uiDir, backend, srvPort, json, foregroundBusy, secureStorage,
  spokenSnapshot = () => text => text, archiveOutput, lexicon, getOutputs, renderLock = {} }) {
  const enabled = typeof token === 'string' && token.length >= 24;
  const tokenBytes = Buffer.from(enabled ? token : '');
  const desktopBytes = Buffer.from(desktopToken || '');
  const inferUrl = () => 'http://127.0.0.1:' + (typeof srvPort === 'function' ? srvPort() : srvPort);
  let jobs;
  let chapter;
  let audio;
  let chapterAI;

  function init() {
    if (jobs) return;
    chapter = require(path.resolve(uiDir, 'chapter.js'));
    audio = require(path.resolve(uiDir, 'longform.js'));
    jobs = createChapterJobs({
      root: path.join(backend.getPaths().dataRoot, 'chapter-jobs'),
      chapter, audio,
      modelPath: () => backend.getPaths().modelPath || '',
      archiveOutput,
      resolveVoices: async () => {
        // Older backends can accept voice_id without providing a list.
        const voices = await listVoices(true).catch(() => null);
        return voices && voiceNames(backend.getPaths().dataRoot, voices);
      },
      spokenSnapshot,
      materialVersion: voiceId => {
        const { modelPath, voicesDir, dataRoot } = backend.getPaths();
        const file = /^[A-Za-z0-9._-]{1,128}$/.test(voiceId)
          ? path.join(voicesDir || path.join(dataRoot, 'voices'), voiceId + '.breeze') : '';
        return [fileVersion(modelPath), fileVersion(file)];
      },
      createRequest: speak => {
        return async (piece, signal) => {
          const form = new FormData();
          form.append('text', speak(piece.text));
          if (piece.voiceId) form.append('voice_id', piece.voiceId);
          if (piece.instruction) form.append('instruction', piece.instruction);
          if (piece.cfgScale && piece.cfgScale !== 1) form.append('cfg_scale', String(piece.cfgScale));
          if (Number.isInteger(piece.seed)) form.append('seed', String(piece.seed));
          const upstreamSignal = AbortSignal.any([signal, AbortSignal.timeout(600000)]);
          // An aborted HTTP request can leave the engine finishing that turn in the background.
          while (true) {
            const response = await fetch(inferUrl() + '/v1/audio/speech', { method: 'POST', body: form, signal: upstreamSignal });
            if (response.status !== 409) return response;
            await response.body?.cancel();
            await sleep(500, undefined, { signal: upstreamSignal });
          }
        };
      }
    });
  }

  async function listVoices(includeCached = false) {
    try {
      const upstream = await fetch(inferUrl() + '/v1/voices', { signal: AbortSignal.timeout(5000) });
      if (!upstream.ok) throw new Error('Voice list unavailable');
      const voices = await upstream.json();
      if (!Array.isArray(voices)) throw new Error('Invalid voice list');
      return includeCached ? voices : voices.filter(voice => voice.saved);
    } catch {
      throw new JobError(503, 'engine_unavailable', '请先加载配音模型，读取可用音色。');
    }
  }

  async function namedVoices() {
    const voices = await listVoices();
    const names = voiceNames(backend.getPaths().dataRoot, voices);
    return voices.map(({ id }) => ({
      id, name: names.get(id).replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 120) || id
    }));
  }

  function initAI() {
    chapterAI ??= createChapterAI({
      root: backend.getPaths().dataRoot,
      chapter: require(path.resolve(uiDir, 'chapter.js')),
      secureStorage,
      listVoices: namedVoices
    });
    return chapterAI;
  }

  function checkOrigin(req) {
    const host = req.headers.host;
    const allowed = ['127.0.0.1:' + req.socket.localPort, 'localhost:' + req.socket.localPort];
    if (!allowed.includes(host) || (req.headers.origin && !allowed.some(entry => req.headers.origin === 'http://' + entry))) {
      throw new JobError(403, 'invalid_origin', '接口仅接受本机请求。');
    }
  }

  function check(req) {
    const desktop = req.headers['x-voicetrack-desktop'];
    if (desktopBytes.length && typeof desktop === 'string' && equalToken(desktopBytes, desktop)) return 'desktop';
    if (!enabled) throw new JobError(404, 'agent_disabled', '本机 Agent 接口尚未启用。');
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ') || !equalToken(tokenBytes, auth.slice(7))) {
      throw new JobError(401, 'invalid_token', '请提供有效的访问令牌。');
    }
    return 'agent';
  }

  function normalize(body) {
    if (typeof body?.text !== 'string') return body;
    return {
      title: body.title, masterPreset: body.masterPreset, format: body.format,
      includeSpeakers: body.includeSpeakers,
      pauseMs: body.pauseMs ?? 500,
      roles: [{ id: chapter.narratorId, name: '旁白', voiceId: body.voiceId ?? '', instruction: body.instruction ?? '' }],
      segments: [{ speakerId: chapter.narratorId, text: body.text }]
    };
  }

  function checkAvailable() {
    if (!backend.status().serverReady) throw new JobError(503, 'engine_unavailable', '请先在应用中加载模型。');
    if (foregroundBusy?.()) throw new JobError(409, 'foreground_active', '请等当前语音合成结束后再提交章节。');
  }

  async function renderArtifact(res, id, name, masterPreset) {
    if (renderLock.busy) throw new JobError(409, 'master_busy', '正在处理另一份音频，请稍候。');
    renderLock.busy = true;
    let worker;
    let terminated;
    const abort = () => { if (worker && !res.writableEnded) terminated ||= worker.terminate(); };
    res.once('close', abort);
    try {
      const format = name === formats.stems ? 'zip' : name === formats.mp3 ? 'mp3' : 'wav';
      const zipPath = path.resolve(uiDir, 'audio.js');
      const voiceWav = Uint8Array.from(await jobs.artifact(id, formats.wav)).buffer;
      const srt = format === 'zip' ? (await jobs.artifact(id, 'chapter.srt')).toString('utf8') : '';
      const stems = format === 'zip' ? Uint8Array.from(await jobs.stems(id, { buildZip: require(zipPath).buildZip })).buffer : undefined;
      if (res.destroyed) return;
      worker = new Worker(require.resolve('./audio-export'), {
        workerData: { audioExport: { voiceWav, format, srt, stems, zipPath, options: { preset: masterPreset } } },
        transferList: [voiceWav, stems].filter(Boolean)
      });
      const result = await new Promise((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', () => reject(new Error('Worker stopped.')));
      });
      if (res.destroyed) return;
      if (result.error) throw new JobError(400, 'render_error', '无法渲染所选格式，请检查音频时长和分轨数。');
      res.writeHead(200, {
        ...meterHeaders(result),
        'Content-Type': { zip: 'application/zip', mp3: 'audio/mpeg', wav: 'audio/wav' }[format],
        'Content-Disposition': attachment(name), 'Content-Length': result.bytes.length, 'Cache-Control': 'no-store'
      });
      res.end(result.bytes);
    } catch (error) {
      if (error.status === 413) throw new JobError(413, 'export_too_large', '分轨超过上限，请分章导出。');
      throw error;
    } finally {
      res.removeListener('close', abort);
      await terminated?.catch(() => {});
      renderLock.busy = false;
    }
  }

  async function sendArtifact(res, id, name, options) {
    const file = await jobs.artifactFile?.(id, name, options);
    if (file && name === 'chapter.wav') {
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Disposition': 'attachment; filename="' + name + '"',
        'Content-Length': file.size,
        'Cache-Control': 'no-store'
      });
      const stream = fs.createReadStream(file.path);
      res.once('close', () => { if (!res.writableEnded) stream.destroy(); });
      stream.on('error', () => { if (!res.destroyed) res.destroy(); });
      stream.pipe(res);
      return;
    }
    const bytes = await jobs.artifact(id, name, options);
    const contentType = name === 'chapter.wav' ? 'audio/wav'
      : name === 'chapter.mp3' ? 'audio/mpeg'
      : 'text/plain; charset=utf-8';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Disposition': 'attachment; filename="' + name + '"',
      'Content-Length': bytes.byteLength,
      'Cache-Control': 'no-store'
    });
    return res.end(bytes);
  }

  async function handle(req, res, url) {
    try {
      const pathname = url.pathname;
      const method = req.method;
      checkOrigin(req);
      if (pathname === '/api/v1/chapter-review' && ['GET', 'POST'].includes(method)) {
        const bearer = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || '')?.[1];
        if (!bearer) throw new JobError(401, 'invalid_token', '请提供单章授权令牌。');
        const ai = initAI();
        if (method === 'GET') return json(res, ai.read(bearer));
        return json(res, ai.submit(bearer, await jsonBody(req)));
      }
      const origin = check(req);
      if (pathname === '/api/v1/lexicon' && method === 'GET') {
        query(url, []);
        return json(res, (lexicon()?.list() || []).filter(entry => entry.enabled));
      }
      if (pathname === '/api/v1/lexicon/preview' && method === 'POST') {
        query(url, []);
        const body = await jsonBody(req);
        keys(body, ['text']);
        requireValid(typeof body.text === 'string' && body.text.length > 0 && body.text.length <= MAX_TEXT);
        return json(res, { original: body.text, spoken: spokenSnapshot()(body.text) });
      }
      if (pathname === '/api/v1/outputs' && method === 'GET') {
        const base = 'http://127.0.0.1:' + req.socket.localPort + '/api/v1/outputs/';
        return json(res, filterOutputs(url, getOutputs(), base));
      }
      const asset = /^\/api\/v1\/outputs\/([a-z0-9-]{8,48})\/(audio|srt)$/.exec(pathname);
      if (asset && ['GET', 'HEAD'].includes(method)) {
        query(url, []);
        const [, id, type] = asset;
        const store = getOutputs();
        const found = type === 'srt' ? store.resolveSrt(id) : store.resolveAudio(id);
        if (!found) throw new JobError(404, 'output_not_found', '找不到成品。');
        return await streamFile(req, res, found.filePath, {
          'Content-Type': found.contentType || 'text/plain; charset=utf-8',
          'Content-Disposition': attachment(found.downloadName)
        }, type === 'audio');
      }
      if (pathname.startsWith('/api/v1/chapter-ai/') && origin === 'desktop') {
        const ai = initAI();
        const action = pathname.slice('/api/v1/chapter-ai/'.length);
        if (action === 'settings' && method === 'GET') return json(res, ai.settings());
        if (action === 'settings' && method === 'PUT') return json(res, ai.saveSettings(await jsonBody(req)));
        if (action === 'suggest' && method === 'POST') {
          const body = await jsonBody(req);
          const controller = new AbortController();
          res.once('close', () => controller.abort());
          return json(res, await ai.suggest(body, controller.signal));
        }
        if (action === 'share' && method === 'POST') return json(res, await ai.share(await jsonBody(req)), 201);
        if (action === 'share' && method === 'GET') return json(res, ai.review(req.headers['x-voicetrack-review']));
        if (action === 'share' && method === 'DELETE') return json(res, { revoked: ai.revoke(req.headers['x-voicetrack-review']) });
      }
      if (pathname === '/api/v1/health' && method === 'GET') {
        const status = backend.status();
        return json(res, { apiVersion: 1, modelPresent: status.modelPresent, serverReady: status.serverReady });
      }
      if (pathname === '/api/v1/voices' && method === 'GET') {
        if (url.searchParams.get('names') === '1') return json(res, await namedVoices());
        return json(res, (await listVoices()).map(({ id }) => ({ id })));
      }
      if (pathname === '/api/v1/jobs' && method === 'POST') {
        init();
        const raw = await jsonBody(req);
        if (origin === 'agent') validateAgentJob(raw);
        requireValid(raw && typeof raw === 'object' && !Array.isArray(raw));
        const body = { ...normalize(raw), ...exportSettings(raw) };
        const draft = origin === 'desktop' && body?.draft === true;
        if (!draft) checkAvailable();
        const id = req.headers['idempotency-key'];
        return json(res, jobs.create(body, id, { origin, draft }), draft ? 201 : 202);
      }
      if (pathname === '/api/v1/jobs' && method === 'GET' && origin === 'desktop') {
        init();
        return json(res, jobs.list());
      }
      const route = pathname.match(/^\/api\/v1\/jobs\/([^/]+)(?:\/(cancel|resume|plan|retake|artifacts|project|partial|preview|stems)(?:\/([^/]+))?)?$/);
      if (route) {
        init();
        const [, id, action, filename] = route;
        if (action === 'retake' && !filename && method === 'POST' && origin === 'desktop') {
          checkAvailable();
          return json(res, jobs.retake(id, await jsonBody(req)), 202);
        }
        if (action === 'plan' && !filename && method === 'POST' && origin === 'desktop') {
          return json(res, jobs.planLongform(id, await jsonBody(req)));
        }
        if (!action && method === 'GET') return json(res, jobs.status(id));
        if (!action && method === 'PATCH' && origin === 'desktop') {
          const body = await jsonBody(req);
          const draft = body?.draft === true;
          if (!draft) checkAvailable();
          return json(res, jobs.revise(id, body, draft), draft ? 200 : 202);
        }
        if (!action && method === 'DELETE' && origin === 'desktop') {
          return json(res, jobs.remove(id));
        }
        if (origin === 'desktop' && method === 'GET') {
          if (action === 'project' && !filename) return json(res, jobs.project(id, url.searchParams));
          if (action === 'preview' && /^(0|[1-9]\d{0,2})$/.test(filename || '')) {
            return await sendArtifact(res, id, 'chapter.wav', { segment: Number(filename) });
          }
          if (action === 'partial' && filename) {
            const rawMax = Number(url.searchParams.get('maxChars') || 0);
            const maxLineChars = Number.isInteger(rawMax) && rawMax >= 6 && rawMax <= 100 ? rawMax : 0;
            return await sendArtifact(res, id, filename, {
              partial: true,
              speakers: url.searchParams.get('speakers') === '1',
              polish: url.searchParams.get('polish') === '1',
              maxLineChars
            });
          }
          if (action === 'stems' && !filename) {
            const rawMax = Number(url.searchParams.get('maxChars') || 0);
            const maxLineChars = Number.isInteger(rawMax) && rawMax >= 6 && rawMax <= 100 ? rawMax : 0;
            const audioTool = require(path.resolve(uiDir, 'audio.js'));
            const zipBytes = await jobs.stems(id, {
              speakers: url.searchParams.get('speakers') === '1',
              polish: url.searchParams.get('polish') === '1',
              maxLineChars,
              buildZip: audioTool.buildZip
            });
            res.writeHead(200, {
              'Content-Type': 'application/zip',
              'Content-Disposition': 'attachment; filename="chapter-stems.zip"',
              'Content-Length': zipBytes.byteLength,
              'Cache-Control': 'no-store'
            });
            return res.end(zipBytes);
          }
        }
        if (action === 'cancel' && method === 'POST' && !filename) return json(res, jobs.cancel(id));
        if (action === 'resume' && method === 'POST' && !filename) {
          checkAvailable();
          return json(res, jobs.resume(id));
        }
        if (action === 'artifacts' && method === 'GET') {
          const job = jobs.status(id);
          const args = query(url, ['format', 'masterPreset']);
          const { format, masterPreset } = exportSettings(args, job);
          if (!filename) {
            if (job.state !== 'complete') return json(res, []);
            const presetArg = masterPreset === 'raw' && (!job.masterPreset || job.masterPreset === 'raw')
              ? '' : '?masterPreset=' + masterPreset;
            const prefix = '/api/v1/jobs/' + id + '/artifacts/';
            return json(res, [
              { name: formats[format], path: prefix + formats[format] + presetArg },
              { name: 'chapter.srt', path: prefix + 'chapter.srt' }
            ]);
          }
          if (job.state !== 'complete' || ![...Object.values(formats), 'chapter.srt'].includes(filename)) {
            throw new JobError(404, 'artifact_not_found', '产物不存在或尚未生成。');
          }
          if (args.format && filename !== 'chapter.srt') requireValid(filename === formats[format]);
          if (filename === 'chapter.srt' || (filename === formats.wav && masterPreset === 'raw')) {
            return await sendArtifact(res, id, filename);
          }
          return await renderArtifact(res, id, filename, masterPreset);
        }
      }
      throw new JobError(404, 'route_not_found', 'API 路径不存在。');
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof JobError) return json(res, { code: error.code, error: error.message }, error.status);
      return json(res, { code: 'request_failed', error: '本机服务无法处理请求。' }, 500);
    }
  }
  async function getChapter(id) {
    init();
    const job = jobs.status(id);
    if (job.state !== 'complete') throw new JobError(409, 'not_ready', '请仅选择已完成的章节。');
    const [wav, srt] = await Promise.all([jobs.artifactFile(id, 'chapter.wav'), jobs.artifactFile(id, 'chapter.srt')]);
    return { title: job.title, wav, srt };
  }

  return { handle, getChapter, taskStatus: () => jobs?.taskStatus() || [], isBusy: () => jobs?.isBusy() ?? false };
}

module.exports = { createAgentApi };
