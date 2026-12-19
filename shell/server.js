'use strict';

const http = require('node:http');
const path = require('node:path');
const { createAgentApi } = require('./agent-api');
const { createPluginManager } = require('./plugins');
const { createOutputsStore } = require('./outputs');
const { createLexicon, applyLexicon } = require('./lexicon');
const { json, readBody, authorize, securityHeaders, respondError } = require('./routes/http-utils');
const { upstreamPath, proxy, serveStatic } = require('./routes/inference');
const createModelRoutes = require('./routes/models');
const createPresetRoutes = require('./routes/presets');
const createMasterRoutes = require('./routes/master');
const createLexiconRoutes = require('./routes/lexicon');
const createOutputRoutes = require('./routes/outputs');
const createPluginRoutes = require('./routes/plugins');
const createDiagnosticsRoutes = require('./routes/diagnostics');

function start(opts) {
  const { uiDir, srvPort, backend, hooks } = opts;
  const activeSrvPort = () => (backend?.getPaths?.()?.srvPort) || srvPort;
  const desktopBytes = Buffer.from(typeof opts.desktopToken === 'string' ? opts.desktopToken : '');
  const cacheRoot = backend?.getPaths?.()?.dataRoot;
  const synthCache = cacheRoot && require('./synth-cache').createSynthCache(cacheRoot);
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
  const renderLock = { busy: false };
  let watch;
  const agentApi = createAgentApi({
    getOutputs, lexicon, renderLock,
    token: opts.agentToken ?? process.env.VOICETRACK_AGENT_TOKEN,
    desktopToken: opts.desktopToken, secureStorage: opts.secureStorage, uiDir, backend, srvPort: activeSrvPort, json,
    foregroundBusy: () => foreground > 0 || changingModel || watch?.isBusy(), spokenSnapshot,
    archiveOutput: (entry, projectRef) => getOutputs()?.save(entry, undefined, projectRef)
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
  const otherBusy = () => foreground > 0 || changingModel || agentApi.isBusy();
  watch = require('./watch-folder').createWatchFolder({
    dataRoot: backend?.getPaths?.()?.dataRoot, installDir: opts.installDir || path.resolve(__dirname, '..'),
    uiDir, repoPluginsDir: opts.repoPluginsDir || path.resolve(__dirname, '..', 'plugins'),
    spokenSnapshot, activeSrvPort, getOutputs, renderLock, busy: otherBusy,
    ready: () => Boolean(backend?.status?.()?.serverReady),
    log: (event, fields) => backend?.recordDiagnostic?.(event, fields)
  });
  const busy = () => otherBusy() || watch.isBusy();
  let masterStage = 0;
  const routes = [
    [/^\/local\/export(?:\/save)?$/, require('./routes/quick-export').createQuickExport({
      backend, hooks, installDir: opts.installDir || path.resolve(__dirname, '..')
    })],
    [/^\/local\/subtitles$/, async (req, res, url) => {
      if (req.method !== 'POST') return json(res, { error: '请使用 POST。' }, 405);
      const srt = (await readBody(req, 1024 * 1024)).toString('utf8');
      try {
        const body = require('./audio/subtitles').subtitleText(srt, url.searchParams.get('format'), Number(url.searchParams.get('fps') || 25));
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(body);
      } catch (err) { json(res, { error: err.message }, 400); }
    }],
    [/^\/local\/video-shorten$/, require('./routes/video-shorten').createShorten({ backend, secureStorage: opts.secureStorage })],
    [/^\/local\/cache\/synth$/, async (req, res) => {
      if (!synthCache) return json(res, { error: '未初始化缓存。' }, 503);
      if (req.method === 'GET') return json(res, synthCache.stats());
      if (req.method === 'DELETE') return json(res, synthCache.clear());
      if (req.method === 'PATCH') return json(res, synthCache.patch(await require('./routes/http-utils').readJson(req, 1024)));
      return json(res, { error: '仅支持 GET、PATCH 或 DELETE。' }, 405);
    }],
    [/^\/local\/watch(?:\/(?:pick|stop))?$/, require('./routes/watch')({ watch, hooks })],
    [/^\/local\/backup\/(?:export|preview|import)$/, require('./routes/backup')({
      backend, busy: () => busy() || renderLock.busy
    })],
    [/^\/local\/book\/split$/, require('./book-splitter').createSplitRoute({
      repoPluginsDir: opts.repoPluginsDir || path.resolve(__dirname, '..', 'plugins')
    })],
    [/^\/local\/book\/album$/, require('./book-album').createBookAlbum({ getChapter: agentApi.getChapter, renderLock })],
    [/^\/local\/document-import$/, require('./routes/documents')({
      repoPluginsDir: opts.repoPluginsDir || path.resolve(__dirname, '..', 'plugins')
    })],
    [/^\/local\/task-notification$/, require('./routes/notifications')({ hooks })],
    [/^\/local\/tasks$/, (req, res) => req.method === 'GET'
      ? json(res, { jobs: agentApi.taskStatus(), watch: watch.taskStatus(), download: backend?.status?.()?.download, masterStage })
      : json(res, { error: '请使用 GET。' }, 405)],
    [/^\/local\/voices-meta(?:\/|$)/, require('./routes/voices')({ backend })],
    [/^\/local\/diagnostics$/, createDiagnosticsRoutes({ backend, getPlugins })],
    [/^\/local\/(?:models|status|restart|runtime(?:-settings)?|model-use|download(?:-stop)?|quit|pick-model|voices-dir|logs-dir|voices\/[^/]+)$/, createModelRoutes({
      backend, hooks, busy, setChangingModel: value => { changingModel = value; }, activeSrvPort
    })],
    [/^\/local\/(?:design-presets|cast-sheets)$/, createPresetRoutes({ backend })],
    [/^\/local\/master\/measure$/, createMasterRoutes.createMeasure({ renderLock })],
    [/^\/local\/(?:master|audio-export)$/, createMasterRoutes({ uiDir, getOutputs, renderLock, report: stage => { masterStage = stage; } })],
    [/^\/local\/lexicon(?:\/|$)/, createLexiconRoutes({ lexicon, spokenSnapshot })],
    [/^\/local\/outputs(?:$|[-\/])/, createOutputRoutes({ getOutputs, hooks })],
    [/^\/(?:plugins\/|local\/(?:plugins(?:\/|$)|update(?:\/|$)|open-release$))/, createPluginRoutes({ opts, backend, hooks, getPlugins, activeSrvPort, getOutputs, renderLock })]
  ];
  const synthPaths = new Set(['/api/speech', '/api/audio/speech', '/api/convert', '/api/audio/convert']);
  let port = opts.port ?? 18080;

  const handler = async (req, res) => {
    securityHeaders(res);
    try {
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); }
      catch { return json(res, { error: '请求路径无效。' }, 400); }
      const p = url.pathname;
      if (p.startsWith('/api/v1/')) return agentApi.handle(req, res, url);
      const denied = authorize(req, p, desktopBytes);
      if (denied) return json(res, { error: denied }, 403);
      if (/^\/(?:local|plugins)\//.test(p) && Number(req.headers['content-length']) > 160 * 1024 * 1024) {
        return json(res, { error: '请求超过体积限制。' }, 413);
      }
      if (synthPaths.has(p) && req.method === 'POST') {
        if (agentApi.isBusy() || changingModel || watch.isBusy()) return json(res, { error: '请等待章节、热文件夹或模型操作结束。' }, 409);
        foreground++;
        res.once('close', () => { foreground--; });
      }
      if ((p === '/api/speech' || p === '/api/audio/speech') && req.method === 'POST' &&
          /^multipart\/form-data;/i.test(req.headers['content-type'] || '')) {
        const entries = lexicon()?.list();
        const model = backend?.getPaths?.()?.modelPath;
        const cache = synthCache?.enabled && model && !url.search ? synthCache : null;
        if (cache || entries?.some(entry => entry.enabled)) {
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
          const encoded = spoken !== original ? new Response(form) : null;
          const body = encoded ? Buffer.from(await encoded.arrayBuffer()) : raw;
          if (res.destroyed) return;
          const spokenHeader = req.headers['x-voicetrack-spoken'] === '1' && typeof spoken === 'string' &&
            Buffer.byteLength(spoken) <= 2048 && spoken !== original ? Buffer.from(spoken).toString('base64') : '';
          return proxy(req, res, url, activeSrvPort(), {
            body, type: encoded?.headers.get('content-type') || req.headers['content-type'], spokenHeader,
            cache, key: cache && require('./synth-cache').cacheKey(model, form)
          });
        }
      }
      if (p.startsWith('/api/')) return proxy(req, res, url, activeSrvPort());
      for (const [matches, route] of routes) {
        if (matches.test(p)) return await route(req, res, url);
      }
      return serveStatic(res, uiDir, p);
    } catch (error) {
      respondError(res, error);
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
        s.once('close', watch.close);
        if (desktopBytes.length) watch.start();
        resolve({
          server: s,
          port: s.address().port,
          isBusy: () => busy() || Boolean(backend?.status?.().downloading)
        });
      });
    };
    tryBind();
  });
}

module.exports = { start, upstreamPath };
