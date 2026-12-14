'use strict';

const { json, readJson } = require('./http-utils');
const { WatchError } = require('../watch-folder');

// The server's /local/* gate enforces both desktopToken and loopback origin
// before this handler or the native directory picker can be reached.
module.exports = function createWatchRoutes({ watch, hooks }) {
  return async (req, res, url) => {
    const endpoint = url.pathname;
    if (url.search) return json(res, { error: '不接受 URL 参数。' }, 400);
    if (req.method === 'GET' && endpoint === '/local/watch') return json(res, watch.snapshot());
    if (!['POST', 'PUT'].includes(req.method)) return json(res, { error: '请求方法不支持。' }, 405);
    try {
      if (endpoint === '/local/watch/stop' && req.method === 'POST') return json(res, watch.stop());
      if (endpoint === '/local/watch/pick' && req.method === 'POST') {
        if (!hooks?.pickWatchFolder) return json(res, { error: '请手动填写本地绝对路径。' }, 501);
        const folder = await hooks.pickWatchFolder();
        return json(res, { folder: typeof folder === 'string' ? folder : '' });
      }
      if (endpoint !== '/local/watch' || req.method !== 'PUT') return json(res, { error: '请求方法不支持。' }, 405);
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        return json(res, { error: '请使用 JSON 保存规则。' }, 415);
      }
      const config = await readJson(req, 16384);
      if (typeof config.enabled !== 'boolean') return json(res, { error: '请明确指定是否启用。' }, 400);
      return json(res, watch.save(config));
    } catch (error) {
      return error instanceof WatchError ? json(res, { error: error.message }, error.status)
        : json(res, { error: '无法处理热文件夹请求。' }, error.status || 500);
    }
  };
};
