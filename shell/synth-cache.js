'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const MiB = 1048576;
const maxEntry = 16 * MiB;
const fields = ['voice_id', 'text', 'instruction', 'cfg_scale', 'temperature', 'seed'];
const valid = key => /^[a-f0-9]{64}$/.test(key);
function cacheKey(modelFile, form) {
  // No reference audio, unknown controls or duplicated keys: otherwise the key would be ambiguous.
  if (!modelFile || !form.get('text') || !/^\d+$/.test(form.get('seed')) || +form.get('seed') > 2147483647) return null;
  for (const [name, value] of form) {
    if (!fields.includes(name) || typeof value !== 'string' || form.getAll(name).length !== 1) return null;
  }
  try {
    const stat = fs.statSync(modelFile, { bigint: true });
    if (!stat.isFile()) return null;
    const parts = [modelFile, stat.mtimeNs + ':' + stat.size, ...fields.map(name => form.get(name) ?? '')];
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  } catch { return null; }
}
function write(file, data) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally { try { fs.unlinkSync(tmp); } catch {} }
}
function validate(update) {
  if (!update || typeof update !== 'object' || Array.isArray(update) ||
      Object.keys(update).some(key => !['enabled', 'limitMiB'].includes(key)) ||
      ('enabled' in update && typeof update.enabled !== 'boolean') ||
      ('limitMiB' in update && (!Number.isInteger(update.limitMiB) || update.limitMiB < 1 || update.limitMiB > 4096))) {
    throw Object.assign(new Error('缓存容量应为 1 至 4096 MiB 的整数。'), { status: 400 });
  }
  return update;
}
function createSynthCache(root) {
  const config = path.join(root, 'synth-settings.json');
  const dir = path.join(root, 'cache', 'synth');
  const file = key => path.join(dir, key + '.pcm');
  let options = { enabled: true, limitMiB: 256 };
  let initialized = false, bytes = 0, generation = 0, recent;
  const items = new Map();
  try {
    const s = fs.lstatSync(config);
    if (!s.isFile() || s.size > 1024) throw Error();
    options = { ...options, ...validate(JSON.parse(fs.readFileSync(config))) };
  } catch (err) { if (err.code !== 'ENOENT') options.enabled = false; }
  function init() {
    for (const parent of [root, path.dirname(dir), dir]) {
      const info = fs.lstatSync(parent, { throwIfNoEntry: false });
      if (!info) fs.mkdirSync(parent);
      else if (!info.isDirectory()) throw new Error('缓存目录不可用。');
    }
    if (initialized) return;
    const files = [];
    for (const name of fs.readdirSync(dir)) {
      if (!/^[a-f0-9]{64}\.pcm$/.test(name)) continue;
      const stat = fs.lstatSync(path.join(dir, name));
      if (stat.isFile()) files.push({ key: name.slice(0, -4), time: stat.mtimeMs, size: stat.size });
    }
    for (const { key, size } of files.sort((a, b) => a.time - b.time)) {
      items.set(key, size);
      bytes += size;
    }
    initialized = true;
    trim();
  }
  function remove(key) {
    try { fs.unlinkSync(file(key)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    bytes -= items.get(key);
    items.delete(key);
  }
  function trim(extra = 0) {
    while (items.size && bytes + extra > options.limitMiB * MiB) remove(items.keys().next().value);
  }
  function stats() {
    init();
    return { ...options, entries: items.size, bytes };
  }
  function get(key) {
    if (!valid(key) || !options.enabled) return;
    try {
      init();
      if (!items.has(key)) return;
      const name = file(key);
      const s = fs.lstatSync(name);
      if (!s.isFile() || s.nlink !== 1 || s.size !== items.get(key) || !s.size || s.size % 2 || s.size > maxEntry) return;
      const data = fs.readFileSync(name);
      // Replaying the same clip does not change eviction order. Avoid a disk write on every replay.
      if (recent !== key) {
        const now = new Date();
        fs.utimesSync(name, now, now);
        items.delete(key);
        items.set(key, data.length);
        recent = key;
      }
      return data;
    } catch { return; } // An unavailable cache must never prevent synthesis.
  }
  function put(key, data, epoch = generation) {
    if (!valid(key) || !options.enabled || epoch !== generation || !Buffer.isBuffer(data) || !data.length ||
        data.length % 2 || data.length > Math.min(maxEntry, options.limitMiB * MiB)) return false;
    try {
      init();
      if (items.has(key)) remove(key);
      trim(data.length);
      write(file(key), data);
      bytes += data.length;
      items.set(key, data.length);
      recent = key;
      return true;
    } catch { return false; }
  }
  return {
    get, put, stats, get enabled() { return options.enabled; }, get generation() { return generation; },
    patch(update) {
      init();
      const next = { ...options, ...validate(update) };
      write(config, JSON.stringify(next));
      options = next;
      generation++;
      trim();
      return stats();
    },
    clear() {
      init();
      generation++;
      for (const key of items.keys()) remove(key);
      return stats();
    }
  };
}
module.exports = { createSynthCache, cacheKey, maxEntry };
