'use strict';

const os = require('node:os');
const { createLogger, safeFields } = require('../logger');
const { json } = require('./http-utils');

module.exports = function createDiagnosticsRoutes({ backend, getPlugins }) {
  return (req, res) => {
    if (req.method !== 'GET') return json(res, { error: '不支持的请求方法。' }, 405);
    const status = backend?.status?.() || {};
    const directory = backend?.getPaths?.()?.logsDir;
    const plugins = (getPlugins()?.listInstalled() || []).flatMap(plugin => {
      const { pluginId: id, version } = safeFields({ pluginId: plugin.id, version: plugin.version });
      return id ? [{ id, version, enabled: Boolean(plugin.enabled) }] : [];
    });
    res.setHeader('Cache-Control', 'no-store');
    return json(res, {
      environment: { ...safeFields({ version: status.version }), os: os.platform(), release: os.release(), arch: os.arch() },
      engine: {
        ...safeFields(status), ready: Boolean(status.serverReady), starting: Boolean(status.starting),
        crashed: Boolean(status.crashed), modelInstalled: Boolean(status.modelPresent),
        ...safeFields({ reason: status.exitReason })
      },
      plugins,
      logs: directory ? createLogger(directory).recent() : []
    });
  };
};
