'use strict';

const { json, readJson } = require('./http-utils');

const kinds = new Set(['chapter', 'longform', 'director', 'watch']);
const cooldownMs = 20000;
const maxElapsed = 24 * 60 * 60 * 1000;

module.exports = function createNotificationRoutes({ hooks, now = () => performance.now() }) {
  let lastDispatch = -Infinity;
  return async (req, res) => {
    if (req.method !== 'POST') return json(res, { error: '不支持的请求方法。' }, 405);
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      return json(res, { error: '通知请求须为 JSON。' }, 415);
    }
    const body = await readJson(req, 512);
    const { kind, elapsedMs, failed } = body;
    if (!kinds.has(kind) || !Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs > maxElapsed ||
        typeof failed !== 'boolean' || Object.keys(body).length !== 3) {
      return json(res, { error: '通知参数无效。' }, 400);
    }
    const tick = now();
    if (res.destroyed) return;
    if (elapsedMs <= 10000 || tick - lastDispatch < cooldownMs) return json(res, { shown: false });
    const shown = hooks?.notifyTask?.({ kind, elapsedMs, failed }) === true;
    if (shown) lastDispatch = tick;
    return json(res, { shown });
  };
};
