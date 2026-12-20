'use strict';

const path = require('node:path');
const updater = require('../updater');
const { MIME, json, readBody, readJson, streamFile, openDesktop } = require('./http-utils');

module.exports = function createRoutes({ opts, backend, hooks, getPlugins, activeSrvPort, getOutputs, renderLock }) {
  const updates = opts.updateManager || updater;
  const checker = opts.checkForUpdates || ((ver, opt) => updater.checkForUpdates(ver, undefined, opt));
  const currentVersion = backend?.VERSION || backend?.status?.().version || '0.0.0';
  let lastCheck;
  return async (req, res, url) => {
    const p = url.pathname;
    if (p === '/local/update' && req.method === 'GET') {
      const force = url.searchParams.get('force') === '1';
      try {
        lastCheck = await checker(currentVersion, { force });
        return json(res, lastCheck);
      } catch (e) {
        lastCheck = null;
        return json(res, { ok: false, currentVersion, error: (e && e.message) || String(e) });
      }
    }
    if (p === '/local/update/status' && req.method === 'GET') return json(res, updates.getStatus());
    if (p === '/local/update/download' && req.method === 'POST') {
      // Never take a URL, checksum or executable path from the renderer.
      const status = updates.getStatus();
      if (status.state !== 'idle' && status.state !== 'error') return json(res, status);
      const info = lastCheck || status.info || await checker(currentVersion, { force: false });
      if (!info?.hasUpdate) return json(res, { error: info?.error || '当前没有可用更新' }, 409);
      updates.startDownload(info);
      return json(res, updates.getStatus(), 202);
    }
    if (p === '/local/update/cancel' && req.method === 'POST') {
      return json(res, await updates.cancelDownload());
    }
    if (p === '/local/update/install' && req.method === 'POST') {
      return json(res, await updates.installUpdate(hooks?.installUpdate));
    }
    if (p === '/local/open-release' && req.method === 'POST') {
      const body = await readJson(req);
      const target = typeof body.url === 'string' &&
        /^https:\/\/github\.com\/dkvkvk\/breeze-tts-2-desktop\/releases(?:[/?#]|$)/.test(body.url)
        ? body.url
        : updater.RELEASES_PAGE;
      return openDesktop(res, hooks?.openExternal && (() => hooks.openExternal(target)), '版本发布页', { url: target });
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
        // Installed plugins live outside app.asar. Only the official audio tools
        // need these trusted module paths and the shared local render slot.
        if (pluginId === 'soundscape-mixer' || pluginId === 'video-dubbing-studio') {
          if (pluginId === 'video-dubbing-studio') pluginCtx.wsolaPath = require.resolve('../wsola');
          Object.assign(pluginCtx, { audioExportPath: require.resolve('../audio-export'), getOutputs, renderLock });
        }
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
      if (!['GET', 'HEAD'].includes(req.method)) return json(res, { error: '不支持的请求方法。' }, 405);
      return streamFile(req, res, file, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    }
    if (p === '/local/plugins' && req.method === 'GET') {
      const pm = getPlugins();
      if (!pm) return json(res, { installed: [], catalog: [], modules: [], source: '' });
      const force = url.searchParams.get('refresh') === '1';
      const includeCatalog = url.searchParams.get('catalog') !== '0';
      const cat = includeCatalog ? await pm.fetchCatalog({ force, preferLocal: url.searchParams.get('catalog') === 'local' })
        : { plugins: [], source: '', error: '' };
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
      const body = await readJson(req);
      if (!pm) return json(res, { error: '插件服务未就绪' }, 503);
      if (typeof body.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,31}$/.test(body.id)) return json(res, { error: '无效的插件 ID' }, 400);
      const result = await pm.install(body.id);
      if (result.ok) backend?.recordDiagnostic?.('plugin-install', { pluginId: result.plugin?.id, version: result.plugin?.version });
      return json(res, result, 201);
    }
    if (p === '/local/plugins/toggle' && req.method === 'POST') {
      const pm = getPlugins();
      const body = await readJson(req);
      if (!pm) return json(res, { error: '插件服务未就绪' }, 503);
      if (typeof body.id !== 'string' || typeof body.enabled !== 'boolean') return json(res, { error: '无效的插件设置' }, 400);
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
      if (!pm) return json(res, { error: '插件服务未就绪' }, 503);
      if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(id)) return json(res, { error: '无效的插件 ID' }, 400);
      if (!pm.listInstalled().some(plugin => plugin.id === id)) return json(res, { error: '插件未安装' }, 404);
      const result = pm.uninstall(id);
      if (result.ok) backend?.recordDiagnostic?.('plugin-uninstall', { pluginId: result.id });
      return json(res, result);
    }
    return json(res, { error: '接口或请求方法不受支持。' }, 404);
  };
};
