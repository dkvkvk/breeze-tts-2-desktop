'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { pcm24kWav, wavFromPcm } = require('../audio-export');
const { json, readBody, readJson, streamFile } = require('./http-utils');

const MAX_ENTRIES = 4000;
const MAX_META_BYTES = 8 * 1024 * 1024;
const MAX_PCM_BYTES = 30 * 24000 * 2;
const MAX_WAV_BYTES = MAX_PCM_BYTES + 8192;
const META_KEYS = new Set(['displayName', 'favorite', 'tags', 'note']);
const validId = id => /^[A-Za-z0-9._-]{1,128}$/.test(id) && id !== '.' && id !== '..';
const failure = (status, message) => Object.assign(new Error(message), { status });

function stat(file) {
  try { return fs.lstatSync(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function readMeta(root) {
  const file = path.join(root, 'voices-meta.json');
  const info = stat(file);
  const items = Object.create(null);
  if (!info) return items;
  if (!info.isFile() || info.size > MAX_META_BYTES) throw failure(409, '音色资料文件无法读取。');
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw failure(409, '音色资料文件格式无效。'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw failure(409, '音色资料文件格式无效。');
  }
  for (const [id, entry] of Object.entries(parsed)) {
    if (validId(id) && entry && typeof entry === 'object' && !Array.isArray(entry)) {
      items[id] = clean(entry, false);
    }
  }
  return items;
}

function clean(patch, strict = true) {
  const result = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!META_KEYS.has(key)) {
      if (strict) throw failure(400, '未知的音色资料字段。');
      continue;
    }
    if (key === 'favorite') {
      if (typeof value === 'boolean') { result.favorite = value; continue; }
    } else if (key === 'tags') {
      if (Array.isArray(value) && value.length <= 12 &&
          value.every(tag => typeof tag === 'string' && tag.length <= 24)) {
        result.tags = [...new Set(value.map(tag => tag.trim().normalize('NFC')).filter(Boolean))];
        continue;
      }
    } else if (typeof value === 'string' && value.length <= (key === 'note' ? 500 : 80)) {
      result[key] = value.trim().normalize('NFC');
      continue;
    }
    if (strict) throw failure(400, '音色资料格式或长度无效。');
  }
  return result;
}

function atomicWrite(file, bytes) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  let owned = false;
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx');
    owned = true;
    try { fs.writeFileSync(fd, bytes); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } finally {
    if (owned) fs.rmSync(tmp, { force: true });
  }
}

function saveMeta(root, items) {
  if (Object.keys(items).length > MAX_ENTRIES) throw failure(409, '音色资料超过 4000 条。');
  const data = Buffer.from(JSON.stringify(items, null, 2) + '\n');
  if (data.length > MAX_META_BYTES) throw failure(409, '音色资料已达到存储上限。');
  atomicWrite(path.join(root, 'voices-meta.json'), data);
}

function referencePath(root, id, create = false) {
  const dir = path.join(root, 'voices');
  const info = stat(dir);
  if (!info && create) fs.mkdirSync(dir, { recursive: true });
  else if (!info) return null;
  if (!stat(dir)?.isDirectory()) throw failure(409, '音色目录不是普通目录。');
  return path.join(dir, createHash('sha256').update(id).digest('hex') + '.ref.wav');
}

function resolveReference(root, id) {
  const file = referencePath(root, id);
  if (!file) return null;
  const info = stat(file);
  return info?.isFile() && info.size >= 46 && info.size <= MAX_WAV_BYTES ? file : null;
}

const summary = (root, id, item) => ({
  displayName: '', tags: [], note: '', favorite: false, ...item, hasReference: Boolean(resolveReference(root, id))
});

function createVoiceRoutes({ backend }) {
  return async (req, res, url) => {
    const root = backend.getPaths()?.dataRoot;
    if (!root) return json(res, { error: '音色库未就绪。' }, 503);
    try {
      const match = /^\/local\/voices-meta(?:\/([^/]+)(\/reference)?)?$/.exec(url.pathname);
      if (!match) throw failure(404, '无效的音色资料路径。');
      if (!match[1] && req.method === 'GET') {
        const items = readMeta(root);
        return json(res, Object.fromEntries(Object.entries(items).map(([id, item]) => [id, summary(root, id, item)])));
      }
      let id = '';
      try { id = match[1] ? decodeURIComponent(match[1]) : ''; } catch { /* Invalid path. */ }
      if (!validId(id)) throw failure(400, '无效的音色编号。');

      if (match[2] && (req.method === 'GET' || req.method === 'HEAD')) {
        const file = resolveReference(root, id);
        if (!file) throw failure(404, '没有保存此音色的参考原声。');
        return await streamFile(req, res, file, { 'Content-Type': 'audio/wav' }, true);
      }

      if (match[2] && req.method === 'PUT') {
        const raw = await readBody(req, MAX_WAV_BYTES);
        let pcm;
        try { pcm = pcm24kWav(raw); }
        catch { throw failure(400, '参考音频须为 24 kHz 单声道 16 位 PCM WAV。'); }
        if (pcm.length > MAX_PCM_BYTES) throw failure(400, '参考音频最长 30 秒。');
        const items = readMeta(root);
        if (!Object.hasOwn(items, id)) {
          items[id] = {};
          saveMeta(root, items);
        }
        const file = referencePath(root, id, true);
        if (stat(file) && !stat(file).isFile()) throw failure(409, '无法写入参考原声。');
        atomicWrite(file, wavFromPcm(pcm));
        return json(res, summary(root, id, items[id]));
      }

      if (!match[2] && req.method === 'PATCH') {
        const patch = clean(await readJson(req, 8192));
        const items = readMeta(root);
        items[id] = { ...items[id], ...patch };
        saveMeta(root, items);
        return json(res, summary(root, id, items[id]));
      }
      throw failure(405, '不支持的请求方法。');
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      return json(res, { error: error.status ? error.message : '音色资料读写失败。' }, error.status || 500);
    }
  };
}

function remove(root, id) {
  if (!validId(id)) throw failure(400, '无效的音色编号。');
  const items = readMeta(root);
  const file = referencePath(root, id);
  if (file && stat(file)?.isFile()) fs.unlinkSync(file);
  if (Object.hasOwn(items, id)) {
    delete items[id];
    saveMeta(root, items);
  }
}

module.exports = createVoiceRoutes;
module.exports.remove = remove;
module.exports.voiceNames = function voiceNames(root, voices) {
  let meta;
  try { meta = readMeta(root); }
  catch { /* Unreadable notes should not prevent speech. */ }
  return new Map(voices.map(({ id, metadata }) => {
    const name = meta?.[id]?.displayName || metadata?.display_name;
    return [id, typeof name === 'string' && name.trim() ? name.trim() : id];
  }));
};
