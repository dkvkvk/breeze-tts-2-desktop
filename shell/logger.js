'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LIMIT = 2 * 1024 * 1024;
const EVENTS = new Set([
  'app-ready', 'app-error', 'renderer-exit', 'engine-start', 'engine-ready', 'engine-stop',
  'engine-exit', 'engine-error', 'device-change', 'model-change', 'download-fallback',
  'watch-start', 'watch-complete', 'watch-error',
  'download-complete', 'download-error', 'plugin-install', 'plugin-uninstall', 'storage-error'
]);
const ENUMS = {
  device: ['auto', 'cpu'],
  backend: ['Vulkan', 'CPU'],
  mirror: ['HuggingFace', 'hf-mirror', 'hf-mirror.net'],
  signal: ['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV'],
  reason: ['missing-runtime', 'port-or-spawn', 'health-timeout', 'memory', 'vulkan',
    'process-exit', 'spawn', 'uncaught', 'startup', 'renderer', 'storage', 'transfer', 'stopped',
    'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure']
};

function safeFields(fields = {}) {
  const result = {};
  for (const name of ['durationMs', 'exitCode', 'uiPort', 'serverPort', 'fallbacks']) {
    if (Number.isSafeInteger(fields[name])) result[name] = fields[name];
  }
  for (const [name, allowed] of Object.entries(ENUMS)) {
    if (allowed.includes(fields[name])) result[name] = fields[name];
  }
  if (typeof fields.version === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(fields.version)) result.version = fields.version;
  if (typeof fields.pluginId === 'string' && /^[a-z0-9][a-z0-9-]{1,31}$/.test(fields.pluginId) &&
      !fields.pluginId.startsWith('sk-')) result.pluginId = fields.pluginId;
  return result;
}

function createLogger(directory, limit = LIMIT) {
  const file = path.join(directory, 'app.log');
  const rotated = n => file + '.' + n;
  const exists = name => fs.statSync(name, { throwIfNoEntry: false });
  return {
    record(event, fields) {
      if (!EVENTS.has(event)) return;
      const line = JSON.stringify({ time: new Date().toISOString(), event, ...safeFields(fields) }) + '\n';
      try {
        const previous = exists(file);
        if (previous?.size && previous.size + Buffer.byteLength(line) > limit) {
          fs.rmSync(rotated(2), { force: true });
          if (exists(rotated(1))) fs.renameSync(rotated(1), rotated(2));
          fs.renameSync(file, rotated(1));
        }
        fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
      } catch { /* Diagnostics never block startup or recovery. */ }
    },
    recent(count = 200) {
      count = Math.min(200, Math.max(0, count | 0));
      const result = [];
      for (const name of [file, rotated(1), rotated(2)]) {
        if (result.length >= count) break;
        let fd;
        try {
          fd = fs.openSync(name, 'r');
          const size = fs.fstatSync(fd).size;
          const buffer = Buffer.alloc(Math.min(128 * 1024, size));
          const read = fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
          const lines = buffer.toString('utf8', 0, read).trimEnd().split('\n');
          if (size > buffer.length) lines.shift();
          for (let i = lines.length - 1; i >= 0 && result.length < count; i--) {
            try {
              const { time, event, ...fields } = JSON.parse(lines[i]);
              if (EVENTS.has(event) && typeof time === 'string' &&
                  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(time)) result.push({ time, event, ...safeFields(fields) });
            } catch { /* Ignore a partial write or an invalid record. */ }
          }
        } catch { /* History is optional. */ }
        finally { if (fd !== undefined) fs.closeSync(fd); }
      }
      return result.reverse();
    }
  };
}

module.exports = { createLogger, safeFields };
