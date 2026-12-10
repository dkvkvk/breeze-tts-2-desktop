'use strict';
/* 本地 UI 服务：静态资源 + /api 反代 + /local/* 控制面。纯 Node，无 Electron 依赖。 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { randomUUID, timingSafeEqual } = require('crypto');
const { Worker } = require('node:worker_threads');
const { alignSrt } = require('./audio-export');
const { createAgentApi } = require('./agent-api');
const { createPluginManager } = require('./plugins');
const { createOutputsStore, waveform } = require('./outputs');
const { createLexicon, applyLexicon, MAX_TEXT } = require('./lexicon');
const updater = require('./updater');

const MAX_LOCAL_BODY = 1024 * 1024;

function equalToken(expected, received) {
  const bytes = Buffer.from(received);
  return bytes.length === expected.length && timingSafeEqual(expected, bytes);
}

function isAllowedLoopback(req) {
  const host = req.headers.host;
  const localPort = req.socket?.localPort;
  const allowed = ['127.0.0.1:' + localPort, 'localhost:' + localPort];
  if (!allowed.includes(host)) return false;
  if (req.headers.origin && !allowed.some(entry => req.headers.origin === 'http://' + entry)) {
    return false;
  }
  return true;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml'
};

function json(res, body, code) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(code || 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}

function readBody(req, maxBytes = MAX_LOCAL_BODY) {
  return new Promise((ok, bad) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', c => {
      if (failed) return;
      size += c.length;
      if (size > maxBytes) {
        failed = true;
        req.resume();
        const err = new Error('请求超过体积限制');
        err.status = 413;
        bad(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!failed) ok(Buffer.concat(chunks)); });
    req.on('error', err => { if (!failed) { failed = true; bad(err); } });
  });
}

function readDesignPresets(file) {
  try {
    const presets = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(presets) || !presets.every(preset =>
      preset && typeof preset.name === 'string' && typeof preset.instruction === 'string')) {
      throw new Error('预设文件格式无效');
    }
    return presets;
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

function writeDesignPresets(file, presets) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(presets, null, 2) + '\n', 'utf8');
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function readCastSheets(file) {
  try {
    const sheets = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(sheets)) throw new Error('剧组表格式无效');
    return sheets.filter(s => s && typeof s.name === 'string' && Array.isArray(s.roles));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

/* /api/xxx -> 后端 /v1/xxx 的显式映射（其余按 /api/ -> /v1/ 替换） */
function upstreamPath(p) {
  if (p === '/api/health') return '/health';
  if (p === '/api/speech') return '/v1/audio/speech';
  if (p === '/api/convert') return '/v1/audio/convert';
  if (p.startsWith('/api/voices')) return '/v1/voices' + p.slice('/api/voices'.length);
  return p.replace('/api/', '/v1/');
}

function proxy(req, res, url, srvPort, rewritten) {
  const up = upstreamPath(url.pathname);
  const opts = {
    host: '127.0.0.1', port: srvPort, path: up + (url.search || ''), method: req.method,
    headers: { ...req.headers, host: '127.0.0.1:' + srvPort }
  };
  delete opts.headers['accept-encoding'];
  delete opts.headers['connection'];
  delete opts.headers['x-voicetrack-desktop'];
  delete opts.headers['x-voicetrack-spoken'];
  if (rewritten) {
    opts.headers['content-type'] = rewritten.type;
    opts.headers['content-length'] = rewritten.body.length;
    delete opts.headers['transfer-encoding'];
  }

  const upReq = http.request(opts, upRes => {
    const headers = { ...upRes.headers, 'Cache-Control': 'no-store' };
    delete headers['x-voicetrack-spoken'];
    if (rewritten?.spokenHeader) headers['x-voicetrack-spoken'] = rewritten.spokenHeader;
    delete headers['transfer-encoding'];
    delete headers['connection'];
    res.writeHead(upRes.statusCode || 502, headers);
    upRes.on('error', error => res.destroy(error));
    upRes.pipe(res);
  });
  res.once('close', () => {
    if (!res.writableEnded) upReq.destroy();
  });
  upReq.setTimeout(600000, () => upReq.destroy(new Error('upstream timeout')));
  upReq.on('error', e => {
    if (res.destroyed) return;
    if (res.headersSent) { res.destroy(); return; }
    json(res, { error: '后端未就绪: ' + e.message }, 502);
  });
  if (rewritten) upReq.end(rewritten.body);
  else req.pipe(upReq);
}

function serveStatic(res, uiDir, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch (e) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('bad request'); return; }
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const root = path.resolve(uiDir);
  const file = path.resolve(root, rel);
  const check = path.relative(root, file);
  if (check.startsWith('..') || path.isAbsolute(check)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Cache-Control': 'no-store'
    });
    res.end(buf);
  });
}

function start(opts) {
  const { uiDir, srvPort, backend, hooks } = opts;
  const activeSrvPort = () => (backend?.getPaths?.()?.srvPort) || srvPort;
  const desktopBytes = Buffer.from(typeof opts.desktopToken === 'string' ? opts.desktopToken : '');
  const lexicon = () => {
    const root = backend?.getPaths?.()?.dataRoot;
    return root ? createLexicon(root) : null;
  };
  const spokenSnapshot = () => {
    const entries = lexicon()?.list() || [];
    return text => applyLexicon(text, entries);
  };
  let foreground = 0;
  let changingModel = false;
  let mastering = false;
  let bundlingOutputs = false;
  const agentApi = createAgentApi({
    token: opts.agentToken ?? process.env.VOICETRACK_AGENT_TOKEN,
    desktopToken: opts.desktopToken, secureStorage: opts.secureStorage, uiDir, backend, srvPort: activeSrvPort, json,
    foregroundBusy: () => foreground > 0 || changingModel, spokenSnapshot,
    archiveOutput: entry => getOutputs()?.save(entry)
  });
  let pluginManager = opts.pluginManager || null;
  function getPlugins() {
    if (!pluginManager) {
      const root = backend?.getPaths?.()?.dataRoot;
      if (!root) return null;
      const repoPluginsDir = opts.repoPluginsDir || path.resolve(__dirname, '..', 'plugins');
      pluginManager = createPluginManager({
        dataRoot: root,
        repoPluginsDir,
        registryBases: opts.pluginRegistryBases,
        fetcher: opts.pluginFetcher
      });
    }
    return pluginManager;
  }
  let outputsStore = null;
  function getOutputs() {
    if (!outputsStore) {
      const root = backend?.getPaths?.()?.dataRoot;
      if (!root) return null;
      outputsStore = createOutputsStore({ dataRoot: root });
    }
    return outputsStore;
  }
  const synthPaths = new Set(['/api/speech', '/api/audio/speech', '/api/convert', '/api/audio/convert']);
  let port = opts.port || 18080;
  let server = null;

  const handler = async (req, res) => {
    try {
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); }
      catch { return json(res, { error: '请求路径无效。' }, 400); }
      const p = url.pathname;
      if (p.startsWith('/api/v1/')) return agentApi.handle(req, res, url);
      if (!isAllowedLoopback(req)) return json(res, { error: '接口仅接受本机请求。' }, 403);
      if (p.startsWith('/local/') || p.startsWith('/plugins/')) {
        const received = req.headers['x-voicetrack-desktop'];
        if (!desktopBytes.length || typeof received !== 'string' || !equalToken(desktopBytes, received)) {
          return json(res, { error: '仅限桌面应用内部调用。' }, 403);
        }
        if (Number(req.headers['content-length']) > 160 * 1024 * 1024) {
          return json(res, { error: '请求超过体积限制。' }, 413);
        }
      }
      if (synthPaths.has(p) && req.method === 'POST') {
        if (agentApi.isBusy() || changingModel) return json(res, { error: '请等待章节任务或模型操作结束。' }, 409);
        foreground++;
        res.once('close', () => { foreground--; });
      }
      if ((p === '/api/speech' || p === '/api/audio/speech') && req.method === 'POST' &&
          /^multipart\/form-data;/i.test(req.headers['content-type'] || '')) {
        const entries = lexicon()?.list();
        if (entries?.some(entry => entry.enabled)) {
          const raw = await readBody(req, 16 * 1024 * 1024);
          let form;
          try {
            form = await new Response(raw, { headers: { 'content-type': req.headers['content-type'] } }).formData();
          } catch {
            return json(res, { error: '配音表单格式无效。' }, 400);
          }
          const original = form.get('text');
          const spoken = applyLexicon(original, entries);
          if (typeof spoken === 'string' && spoken !== original) form.set('text', spoken);
          const encoded = new Response(form);
          const body = Buffer.from(await encoded.arrayBuffer());
          if (res.destroyed) return;
          const spokenHeader = req.headers['x-voicetrack-spoken'] === '1' && typeof spoken === 'string' &&
            Buffer.byteLength(spoken) <= 2048 && spoken !== original ? Buffer.from(spoken).toString('base64') : '';
          return proxy(req, res, url, activeSrvPort(), { body, type: encoded.headers.get('content-type'), spokenHeader });
        }
      }
      if (p.startsWith('/api/')) return proxy(req, res, url, activeSrvPort());
      if (p === '/local/audio-export' && req.method === 'POST') {
        if (mastering) return json(res, { error: '正在处理另一份音频，请稍候。' }, 409);
        const type = req.headers['content-type'] || '';
        if (!/^multipart\/form-data;/i.test(type)) return json(res, { error: '需要音频导出表单。' }, 415);
        mastering = true;
        try {
          const raw = await readBody(req, 160 * 1024 * 1024);
          const form = await new Response(raw, { headers: { 'Content-Type': type } }).formData();
          const format = form.get('format');
          const optionsText = form.get('options');
          const srt = form.get('srt') ?? '';
          if (!['wav', 'srt', 'mp3', 'zip'].includes(format) || typeof optionsText !== 'string' ||
              optionsText.length > 1024 || typeof srt !== 'string' || srt.length > 1024 * 1024) {
            return json(res, { error: '音频导出参数无效。' }, 400);
          }
          const options = JSON.parse(optionsText);
          if (!options || !['raw', 'audiobook', 'podcast'].includes(options.preset)) {
            return json(res, { error: '母带预设无效。' }, 400);
          }
          if (format === 'srt') {
            const intro = Number.isFinite(options.introSec) ? Math.min(15, Math.max(0, options.introSec)) : 0;
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
            return res.end(alignSrt(srt, Math.round(intro * 24000)));
          }
          const voice = form.get('voice');
          const music = form.get('music');
          const tracks = form.get('stems');
          if (!(voice instanceof File) || voice.size > 120 * 1024 * 1024 ||
              (music !== null && (!(music instanceof File) || music.size > 29 * 1024 * 1024)) ||
              (tracks !== null && (!(tracks instanceof File) || format !== 'zip'))) {
            return json(res, { error: '音频文件无效或超过大小限制。' }, 400);
          }
          const [voiceWav, musicWav, stems] = await Promise.all([voice.arrayBuffer(), music?.arrayBuffer(), tracks?.arrayBuffer()]);
          if (res.destroyed) return;
          const transferList = [voiceWav, musicWav, stems].filter(Boolean);
          const worker = new Worker(require.resolve('./audio-export'), {
            workerData: { audioExport: { voiceWav, musicWav, stems, srt, options, format, zipPath: path.resolve(uiDir, 'audio.js') } },
            transferList
          });
          const abort = () => { if (!res.writableEnded) worker.terminate(); };
          res.once('close', abort);
          try {
            const result = await new Promise((resolve, reject) => {
              worker.once('message', resolve);
              worker.once('error', reject);
              worker.once('exit', code => reject(new Error('母带处理已中止（' + code + '）。')));
            });
            if (result.error) return json(res, { error: result.error }, 400);
            const contentType = { wav: 'audio/wav', mp3: 'audio/mpeg', zip: 'application/zip' }[format];
            res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': result.bytes.length, 'Cache-Control': 'no-store' });
            return res.end(result.bytes);
          } finally {
            res.removeListener('close', abort);
          }
        } catch (error) {
          if (!res.destroyed) return json(res, { error: error.message }, error.status || 400);
        } finally {
          mastering = false;
        }
        return;
      }
      const lexRoute = /^\/local\/lexicon(?:\/([a-zA-Z0-9_-]{1,48}))?$/.exec(p);
      if (lexRoute) {
        const dict = lexicon();
        const id = lexRoute[1];
        if (!dict) return json(res, { error: '发音词典未就绪。' }, 503);
        if (req.method === 'GET' && !id) return json(res, dict.list());
        if (req.method === 'DELETE' && id) return json(res, dict.remove(id));
        if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') {
          let body;
          const raw = await readBody(req);
          try { body = JSON.parse(raw); }
          catch { return json(res, { error: '请输入有效的 JSON。' }, 400); }
          if (req.method === 'POST' && !id) return json(res, dict.add(body), 201);
          if (req.method === 'PUT' && !id) return json(res, dict.replace(body));
          if (req.method === 'PATCH' && id) return json(res, dict.update(id, body));
          if (req.method === 'POST' && id === 'templates') return json(res, dict.addTemplates());
          if (req.method === 'POST' && id === 'preview') {
            if (typeof body?.text !== 'string' || body.text.length > MAX_TEXT) {
              return json(res, { error: '预览最多支持 65536 个字符。' }, 400);
            }
            return json(res, { original: body.text, spoken: spokenSnapshot()(body.text) });
          }
        }
        return json(res, { error: '不支持的请求方法。' }, 405);
      }
      if (p === '/local/status') return json(res, backend.status());
      if (p === '/local/restart' && req.method === 'POST') {
        if (agentApi.isBusy() || foreground || changingModel) return json(res, { ok: false, error: '请先停止合成。' }, 409);
        const result = backend.restart ? backend.restart() : (backend.stop(), backend.start(), { ok: true });
        return json(res, { ...result, status: backend.status() });
      }
      if (p === '/local/design-presets') {
        const file = path.join(backend.getPaths().dataRoot, 'design-presets.json');
        if (req.method === 'GET') return json(res, readDesignPresets(file));
        if (req.method === 'POST') {
          if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
            return json(res, { error: '预设必须使用 JSON 格式' }, 415);
          }
          const raw = await readBody(req);
          let body;
          try { body = JSON.parse(raw); }
          catch (e) { return json(res, { error: '预设格式无效' }, 400); }
          const name = typeof body?.name === 'string' ? body.name.trim() : '';
          const instruction = typeof body?.instruction === 'string' ? body.instruction.trim() : '';
          if (!name || name.length > 60) return json(res, { error: '请输入 1–60 字的预设名称' }, 400);
          if (!instruction || instruction.length > 8192) {
            return json(res, { error: '请输入 1–8192 字的音色描述' }, 400);
          }
          const presets = readDesignPresets(file);
          if (presets.some(preset => preset.name === name)) {
            return json(res, { error: '已有同名预设，请换一个名称' }, 409);
          }
          presets.push({ name, instruction });
          writeDesignPresets(file, presets);
          return json(res, presets, 201);
        }
        if (req.method === 'DELETE') {
          const name = url.searchParams.get('name');
          const presets = readDesignPresets(file);
          const remaining = presets.filter(preset => preset.name !== name);
          if (remaining.length === presets.length) return json(res, { error: '找不到该预设' }, 404);
          writeDesignPresets(file, remaining);
          return json(res, remaining);
        }
        return json(res, { error: '不支持的请求方法' }, 405);
      }
      if (p === '/local/cast-sheets') {
        const file = path.join(backend.getPaths().dataRoot, 'cast-sheets.json');
        if (req.method === 'GET') return json(res, readCastSheets(file));
        if (req.method === 'POST') {
          if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
            return json(res, { error: '剧组表必须使用 JSON 格式' }, 415);
          }
          const raw = await readBody(req);
          let body;
          try { body = JSON.parse(raw); }
          catch (e) { return json(res, { error: '剧组表格式无效' }, 400); }
          const name = typeof body?.name === 'string' ? body.name.trim() : '';
          if (!name || name.length > 60) return json(res, { error: '请输入 1–60 字的剧组表名称' }, 400);
          if (!Array.isArray(body?.roles) || !body.roles.length || body.roles.length > 64) {
            return json(res, { error: '剧组表至少需要 1 个角色，最多 64 个' }, 400);
          }
          const roles = [];
          const seen = new Set();
          for (const r of body.roles) {
            const rn = typeof r?.name === 'string' ? r.name.trim() : '';
            const vid = typeof r?.voiceId === 'string' ? r.voiceId.trim() : '';
            const inst = typeof r?.instruction === 'string' ? r.instruction.trim() : '';
            if (!rn || rn.length > 32 || vid.length > 512 || inst.length > 8192 || seen.has(rn)) {
              return json(res, { error: '剧组表中的角色条目无效或重复' }, 400);
            }
            seen.add(rn);
            roles.push({ name: rn, voiceId: vid, instruction: inst });
          }
          const sheets = readCastSheets(file);
          const existingIdx = sheets.findIndex(s => s.name === name);
          if (existingIdx >= 0) sheets[existingIdx] = { name, roles };
          else sheets.push({ name, roles });
          writeDesignPresets(file, sheets);
          return json(res, sheets, existingIdx >= 0 ? 200 : 201);
        }
        if (req.method === 'DELETE') {
          const name = url.searchParams.get('name');
          const sheets = readCastSheets(file);
          const remaining = sheets.filter(s => s.name !== name);
          if (remaining.length === sheets.length) return json(res, { error: '找不到该剧组表' }, 404);
          writeDesignPresets(file, remaining);
          return json(res, remaining);
        }
        return json(res, { error: '不支持的请求方法' }, 405);
      }
      if (p === '/local/models') return json(res, {
        models: backend.listModels(),
        catalog: backend.CATALOG,
        mirrors: backend.MIRRORS.map(m => m.name),
        active: backend.getPaths().modelPath,
        modelsDir: backend.getPaths().modelsDir,
        device: backend.getRuntimeSettings ? backend.getRuntimeSettings().device : 'auto'
      });
      if (p === '/local/runtime-settings' && req.method === 'POST') {
        if (agentApi.isBusy() || foreground || changingModel) return json(res, { ok: false, error: '请先停止合成。' }, 409);
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const result = backend.setRuntimeSettings ? backend.setRuntimeSettings(body) : { ok: false, error: '当前版本不支持此设置' };
        return json(res, result, result.ok ? 200 : 400);
      }
      if (p === '/local/model-use' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (agentApi.isBusy() || foreground || changingModel) return json(res, { ok: false, error: '请先停止合成。' }, 409);
        return json(res, backend.useModel(body.path || body.file));
      }
      if (p === '/local/download' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        return json(res, backend.startDownload(body.id || body.file,
          () => !agentApi.isBusy() && !foreground && !changingModel));
      }
      if (p === '/local/download-stop' && req.method === 'POST') return json(res, backend.stopDownload());
      if (p === '/local/quit' && req.method === 'POST') { json(res, { ok: true }); setTimeout(() => hooks && hooks.quit && hooks.quit(), 200); return; }
      if (p === '/local/pick-model' && req.method === 'POST') {
        if (agentApi.isBusy() || foreground || changingModel) return json(res, { ok: false, error: '请先停止合成。' }, 409);
        changingModel = true;
        try {
          const ok = hooks && hooks.pickModel ? await hooks.pickModel() : false;
          return json(res, { ok, status: backend.status() });
        } finally { changingModel = false; }
      }
      if (p === '/local/voices-dir' && req.method === 'POST') { hooks && hooks.openVoices && hooks.openVoices(); return json(res, { ok: true }); }
      if (p === '/local/logs-dir' && req.method === 'POST') { hooks && hooks.openLogs && hooks.openLogs(); return json(res, { ok: true }); }
      if (p === '/local/outputs-dir' && req.method === 'POST') {
        const os = getOutputs();
        if (os && hooks && hooks.openOutputs) hooks.openOutputs(os.dir);
        return json(res, { ok: true });
      }
      if (p === '/local/outputs' && req.method === 'GET') {
        const os = getOutputs();
        if (!os) return json(res, { items: [], totalBytes: 0, dir: '' });
        return json(res, os.list());
      }
      if (p === '/local/outputs' && req.method === 'POST') {
        const os = getOutputs();
        if (!os) return json(res, { ok: false, error: '成品库未就绪' }, 503);
        try {
          const metaHeader = req.headers['x-output-meta'];
          const meta = metaHeader ? JSON.parse(Buffer.from(String(metaHeader), 'base64').toString('utf8')) : {};
          const audioBuffer = await readBody(req, 120 * 1024 * 1024);
          const item = os.save({ ...meta, audioBuffer });
          return json(res, { ok: true, item }, 201);
        } catch (e) {
          return json(res, { ok: false, error: (e && e.message) || '保存成品失败' }, e.status || 400);
        }
      }
      if (p === '/local/outputs/zip' && req.method === 'POST') {
        const os = getOutputs();
        if (!os) return json(res, { error: '成品库未就绪' }, 503);
        if (bundlingOutputs) return json(res, { error: '正在打包成品，请稍候。' }, 409);
        bundlingOutputs = true;
        try {
          const { ids } = JSON.parse(await readBody(req, 4096));
          const { buildZip } = require(path.resolve(uiDir, 'audio.js'));
          const archive = await os.batchZip(ids, buildZip);
          if (res.destroyed) return;
          res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': archive.size,
            'Content-Disposition': 'attachment; filename="voicetrack-outputs.zip"', 'Cache-Control': 'no-store' });
          for await (const chunk of archive.stream()) {
            if (res.destroyed) break;
            await new Promise((resolve, reject) => res.write(chunk, error => error ? reject(error) : resolve()));
          }
          return res.end();
        } catch (error) {
          if (res.headersSent || res.destroyed) return res.destroy();
          return json(res, { error: error.message }, error.status || 400);
        } finally {
          bundlingOutputs = false;
        }
      }
      if (p.startsWith('/local/outputs/')) {
        const os = getOutputs();
        if (!os) return json(res, { error: '成品库未就绪' }, 503);
        const m = /^\/local\/outputs\/([a-z0-9-]{8,48})(?:\/(audio|srt|waveform|reveal))?$/.exec(p);
        if (!m) return json(res, { error: '无效的成品路径' }, 404);
        const [, outId, sub] = m;
        if (sub === 'reveal' && req.method === 'POST') {
          const found = os.resolveAudio(outId);
          if (!found) return json(res, { error: '找不到该成品。' }, 404);
          if (!hooks?.revealOutput) return json(res, { error: '文件定位仅在桌面端可用。' }, 501);
          hooks.revealOutput(found.filePath);
          return json(res, { ok: true });
        }
        if (sub === 'waveform' && req.method === 'GET') {
          const found = os.resolveAudio(outId);
          if (!found) return json(res, { error: '找不到该成品。' }, 404);
          const samples = await waveform(found.filePath);
          return samples ? json(res, samples) : json(res, { error: '请在播放器中解码波形。' }, 415);
        }
        if (sub === 'audio' && req.method === 'GET') {
          const found = os.resolveAudio(outId);
          if (!found) { res.writeHead(404); res.end('not found'); return; }
          const stat = fs.statSync(found.filePath);
          const headers = {
            'Content-Type': found.contentType,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store'
          };
          if (url.searchParams.get('download') === '1') {
            headers['Content-Disposition'] = 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(found.downloadName);
          }
          const range = req.headers.range;
          if (range) {
            const rm = /^bytes=(\d*)-(\d*)$/.exec(range);
            if (rm && (rm[1] || rm[2])) {
              const start = rm[1] ? Number(rm[1]) : Math.max(0, stat.size - Number(rm[2]));
              const end = rm[2] ? Math.min(stat.size - 1, Number(rm[2])) : stat.size - 1;
              const last = rm[1] ? end : stat.size - 1;
              if (Number.isSafeInteger(start) && start <= last && start < stat.size) {
                res.writeHead(206, { ...headers, 'Content-Range': 'bytes ' + start + '-' + last + '/' + stat.size, 'Content-Length': last - start + 1 });
                const stream = fs.createReadStream(found.filePath, { start, end: last });
                res.once('close', () => stream.destroy());
                stream.on('error', () => res.destroy()).pipe(res);
                return;
              }
            }
            res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + stat.size });
            return res.end();
          }
          res.writeHead(200, { ...headers, 'Content-Length': stat.size });
          const stream = fs.createReadStream(found.filePath);
          res.once('close', () => stream.destroy());
          stream.on('error', () => res.destroy()).pipe(res);
          return;
        }
        if (sub === 'srt' && req.method === 'GET') {
          const found = os.resolveSrt(outId);
          if (!found) { res.writeHead(404); res.end('not found'); return; }
          const buf = fs.readFileSync(found.filePath);
          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Length': buf.length,
            'Content-Disposition': 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(found.downloadName)
          });
          res.end(buf);
          return;
        }
        if (sub === 'srt' && req.method === 'POST') {
          try {
            const srtText = (await readBody(req, 5 * 1024 * 1024)).toString('utf8');
            return json(res, { ok: true, item: os.attachSrt(outId, srtText) });
          } catch (e) {
            return json(res, { ok: false, error: e.message }, e.status || 400);
          }
        }
        if (!sub && req.method === 'PATCH') {
          try {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            return json(res, { ok: true, item: os.update(outId, body) });
          } catch (e) {
            return json(res, { ok: false, error: e.message }, e.status || 400);
          }
        }
        if (!sub && req.method === 'DELETE') {
          try {
            return json(res, os.remove(outId));
          } catch (e) {
            return json(res, { ok: false, error: e.message }, 404);
          }
        }
        return json(res, { error: '不支持的请求方法' }, 405);
      }
      if (p === '/local/update' && req.method === 'GET') {
        const force = url.searchParams.get('force') === '1';
        const checker = opts.checkForUpdates || ((ver, opt) => updater.checkForUpdates(ver, undefined, opt));
        const currentVersion = (backend && backend.VERSION) || (backend?.status?.().version) || '0.0.0';
        try {
          return json(res, await checker(currentVersion, { force }));
        } catch (e) {
          return json(res, { ok: false, currentVersion, error: (e && e.message) || String(e) });
        }
      }
      if (p === '/local/open-release' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const target = typeof body?.url === 'string' && body.url.startsWith('https://github.com/dkvkvk/breeze-tts-2-desktop')
          ? body.url
          : updater.RELEASES_PAGE;
        hooks && hooks.openExternal && hooks.openExternal(target);
        return json(res, { ok: true, url: target });
      }
      if (p.startsWith('/local/voices/') && req.method === 'DELETE') {
        let voiceId;
        try { voiceId = decodeURIComponent(p.slice('/local/voices/'.length)); }
        catch (e) { return json(res, { ok: false, error: '无效的音色编号' }, 400); }
        if (!/^[A-Za-z0-9._-]{1,128}$/.test(voiceId) || voiceId === '.' || voiceId === '..') {
          return json(res, { ok: false, error: '无效的音色编号' }, 400);
        }
        try {
          await fetch('http://127.0.0.1:' + activeSrvPort() + '/v1/voices/' + encodeURIComponent(voiceId), {
            method: 'DELETE', signal: AbortSignal.timeout(5000)
          });
        } catch (e) { /* Backend may be offline or already removed. */ }
        const voicesDir = path.resolve(backend.getPaths().voicesDir);
        const target = path.resolve(voicesDir, voiceId + '.breeze');
        const rel = path.relative(voicesDir, target);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          return json(res, { ok: false, error: '无效的音色路径' }, 403);
        }
        let removedFile = false;
        if (fs.existsSync(target)) {
          fs.unlinkSync(target);
          removedFile = true;
        }
        return json(res, { ok: true, id: voiceId, removedFile });
      }
      if (p.startsWith('/plugins/')) {
        const pm = getPlugins();
        if (!pm) return json(res, { error: '插件服务未就绪' }, 503);
        const match = /^\/plugins\/([a-z0-9][a-z0-9-]{1,31})\/(.+)$/.exec(p);
        if (!match) return json(res, { error: '无效的插件路径' }, 404);
        const [, pluginId, rest] = match;
        if (rest.startsWith('api/')) {
          const routePath = '/' + rest.slice(4);
          const pluginCtx = {
            inferUrl: () => 'http://127.0.0.1:' + activeSrvPort(),
            dataRoot: backend.getPaths().dataRoot,
            pluginDataDir: path.join(backend.getPaths().dataRoot, 'plugin-data', pluginId),
            backend,
            secureStorage: opts.secureStorage,
            json,
            readBody
          };
          const pluginHandler = pm.getBackendHandler(pluginId, pluginCtx);
          if (!pluginHandler || typeof pluginHandler.handle !== 'function') {
            return json(res, { error: '该插件未提供后端接口' }, 404);
          }
          const handled = await pluginHandler.handle(req, res, url, routePath);
          if (handled === false && !res.writableEnded) {
            return json(res, { error: '插件接口路径不存在' }, 404);
          }
          return;
        }
        const file = pm.resolveStaticFile(pluginId, rest);
        if (!file) { res.writeHead(404); res.end('not found'); return; }
        const buf = fs.readFileSync(file);
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'Content-Length': buf.length,
          'Cache-Control': 'no-store'
        });
        res.end(buf);
        return;
      }
      if (p === '/local/plugins' && req.method === 'GET') {
        const pm = getPlugins();
        if (!pm) return json(res, { installed: [], catalog: [], modules: [], source: '' });
        const force = url.searchParams.get('refresh') === '1';
        const includeCatalog = url.searchParams.get('catalog') !== '0';
        const cat = includeCatalog ? await pm.fetchCatalog({ force }) : { plugins: [], source: '', error: '' };
        return json(res, {
          installed: pm.listInstalled().map(({ dir, ...pub }) => pub),
          catalog: cat.plugins,
          source: cat.source,
          catalogError: cat.error || '',
          modules: pm.listModules()
        });
      }
      if (p === '/local/plugins/install' && req.method === 'POST') {
        const pm = getPlugins();
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const result = await pm.install(body.id);
        return json(res, result, 201);
      }
      if (p === '/local/plugins/toggle' && req.method === 'POST') {
        const pm = getPlugins();
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (body.kind === 'module') {
          return json(res, { ok: true, modules: pm.setModuleEnabled(body.id, Boolean(body.enabled)) });
        }
        return json(res, {
          ok: true,
          installed: pm.setPluginEnabled(body.id, Boolean(body.enabled)).map(({ dir, ...pub }) => pub)
        });
      }
      if (p.startsWith('/local/plugins/') && req.method === 'DELETE') {
        const pm = getPlugins();
        const id = p.slice('/local/plugins/'.length);
        return json(res, pm.uninstall(id));
      }
      return serveStatic(res, uiDir, p);
    } catch (e) {
      try { json(res, { error: e.message }, e.status || 500); } catch (x) { }
    }
  };

  return new Promise((resolve, reject) => {
    let attempts = 0;
    const tryBind = () => {
      attempts++;
      const s = http.createServer(handler);
      s.on('error', err => {
        if (err.code === 'EADDRINUSE' && attempts < 40) { port++; tryBind(); return; }
        reject(err);
      });
      s.listen(port, '127.0.0.1', () => {
        server = s;
        resolve({
          server: s,
          port,
          isBusy: () => foreground > 0 || changingModel || agentApi.isBusy() || Boolean(backend?.status?.().downloading)
        });
      });
    };
    tryBind();
  });
}

module.exports = { start, upstreamPath };
