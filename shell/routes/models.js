'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { json, readJson } = require('./http-utils');

module.exports = function createRoutes({ backend, hooks, busy, setChangingModel, activeSrvPort }) {
  return async (req, res, url) => {
    const p = url.pathname;
    if (p === '/local/status' && req.method === 'GET') return json(res, backend.status());
    if (p === '/local/restart' && req.method === 'POST') {
      if (busy()) return json(res, { ok: false, error: '请先停止合成。' }, 409);
      const result = backend.restart ? backend.restart() : (backend.stop(), backend.start(), { ok: true });
      return json(res, { ...result, status: backend.status() });
    }
    if (p === '/local/models' && req.method === 'GET') return json(res, {
      hardware: require('../hardware').recommend(),
      models: backend.listModels(),
      catalog: backend.CATALOG,
      mirrors: backend.MIRRORS.map(m => m.name),
      active: backend.getPaths().modelPath,
      modelsDir: backend.getPaths().modelsDir,
      device: backend.getRuntimeSettings ? backend.getRuntimeSettings().device : 'auto'
    });
    if ((p === '/local/runtime-settings' || p === '/local/runtime') && req.method === 'POST') {
      if (busy()) return json(res, { ok: false, error: '请先停止合成。' }, 409);
      const body = await readJson(req);
      const result = backend.setRuntimeSettings ? backend.setRuntimeSettings(body) : { ok: false, error: '当前版本不支持此设置' };
      return json(res, result, result.ok ? 200 : 400);
    }
    if (p === '/local/model-use' && req.method === 'POST') {
      const body = await readJson(req);
      if (busy()) return json(res, { ok: false, error: '请先停止合成。' }, 409);
      return json(res, backend.useModel(body.path || body.file));
    }
    if (p === '/local/download' && req.method === 'POST') {
      const body = await readJson(req);
      return json(res, backend.startDownload(body.id || body.file,
        () => !busy()));
    }
    if (p === '/local/download-stop' && req.method === 'POST') return json(res, backend.stopDownload());
    if (p === '/local/quit' && req.method === 'POST') { json(res, { ok: true }); setTimeout(() => hooks && hooks.quit && hooks.quit(), 200); return; }
    if (p === '/local/pick-model' && req.method === 'POST') {
      if (busy()) return json(res, { ok: false, error: '请先停止合成。' }, 409);
      setChangingModel(true);
      try {
        const ok = hooks && hooks.pickModel ? await hooks.pickModel() : false;
        return json(res, { ok, status: backend.status() });
      } finally { setChangingModel(false); }
    }
    if (p === '/local/voices-dir' && req.method === 'POST') { hooks && hooks.openVoices && hooks.openVoices(); return json(res, { ok: true }); }
    if (p === '/local/logs-dir' && req.method === 'POST') { hooks && hooks.openLogs && hooks.openLogs(); return json(res, { ok: true }); }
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
      require('./voices').remove(backend.getPaths().dataRoot, voiceId);
      return json(res, { ok: true, id: voiceId, removedFile });
    }
    return json(res, { error: '接口或请求方法不受支持。' }, 404);
  };
};
