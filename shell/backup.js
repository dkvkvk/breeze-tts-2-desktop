'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { crc32 } = require('node:zlib');
const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const { validate: validateLexicon } = require('./lexicon');
const { validDesignOptions } = require('./routes/presets');

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 512;
const DEFAULTS = Object.freeze({ archive: MAX_BYTES, expanded: MAX_BYTES, entries: MAX_ENTRIES });
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const projectBase = 'plugin-data/ai-director/projects';
const topFiles = new Map([
  ['lexicon.json', 512 * 1024], ['cast-sheets.json', 8 * 1024 * 1024],
  ['design-presets.json', 8 * 1024 * 1024], ['voices-meta.json', 8 * 1024 * 1024],
  ['runtime-settings.json', 8192]
]);
const projectFile = /^plugin-data\/ai-director\/projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/project\.json$/u;
const riskyProperty = /^(?:__proto__|prototype|constructor|apikey|encryptedkey|accesskey|accesstoken|token|secret|clientsecret|authorization|password|credentials|privatekey)$/iu;
const secretPattern = /(?:\bBearer[ \t]+[A-Za-z0-9._~+/-]{16,}|\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9_]{20,}|\bxox[baprs]-[A-Za-z0-9-]{16,}|\b(?:api[ _-]?key|encrypted[ _-]?key|access[ _-]?token|client[ _-]?secret)["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/-]{12,}|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----)/iu;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const encoded = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');

const err = (status, message) => Object.assign(new Error(message), { status });
const invalid = () => err(400, '备份条目、元数据格式或路径无效。');
const big = () => err(413, '备份超过 16 MiB、条目或单项资料上限。');
const unsafe = () => err(409, '工作室目录或备份资料文件不是安全的普通路径。');
const stale = () => err(409, '备份文件或工作室资料已变化，请重新预览后确认。');

function limitsFor(limits = DEFAULTS) {
  const bounded = (value, fallback) => Number.isInteger(value) && value > 0 && value <= fallback ? value : fallback;
  return { archive: bounded(limits.archive, MAX_BYTES), expanded: bounded(limits.expanded, MAX_BYTES), entries: bounded(limits.entries, MAX_ENTRIES) };
}

function allowedFile(name) {
  if (topFiles.has(name)) return { category: name, maxBytes: topFiles.get(name) };
  const id = projectFile.exec(name)?.[1];
  if (id) return { category: 'director-projects', id, maxBytes: 8 * 1024 * 1024 };
  throw invalid();
}

function plain(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function shape(value, keys) {
  if (!plain(value) || Object.keys(value).some(key => !keys.includes(key))) throw invalid();
}

function text(value, max, min = 0) {
  if (typeof value !== 'string' || value.length > max || value.trim().length < min ||
      /[\u0000\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) throw invalid();
  return value;
}

function checkPortable(value) {
  const pending = [[value, 0]];
  let count = 0;
  while (pending.length) {
    const [entry, depth] = pending.pop();
    if (++count > 250000 || depth > 24) throw big();
    if (typeof entry === 'string' && secretPattern.test(entry)) throw err(400, '备份资料含疑似凭据，不会导出或导入。');
    if (!entry || typeof entry !== 'object') continue;
    for (const [key, child] of Object.entries(entry)) {
      if (riskyProperty.test(key) || riskyProperty.test(key.replace(/[-_\s]/gu, ''))) {
        throw err(400, '备份资料含不允许的字段，不会导出或导入。');
      }
      pending.push([child, depth + 1]);
    }
  }
}

function unique(items, key, maximum) {
  if (!Array.isArray(items) || items.length > maximum) throw invalid();
  if (new Set(items.map(key)).size !== items.length) throw invalid();
  return items;
}

function validated(name, data, fromArchive = false) {
  const spec = allowedFile(name);
  if (data.length > spec.maxBytes) throw big();
  let value;
  try { value = JSON.parse(utf8.decode(data)); } catch { throw invalid(); }
  if (spec.id) {
    if (!plain(value) || (value.media !== undefined && !plain(value.media))) throw invalid();
    const media = Object.keys(value.media || {});
    if (fromArchive && media.length) throw invalid();
    const { media: unused, ...metadata } = value;
    checkPortable(metadata);
    const clean = require('./backup-project').validateProject(value, spec.id);
    checkPortable(clean);
    return { value: clean, hasMedia: media.length > 0 };
  }
  checkPortable(value);
  if (name === 'lexicon.json') {
    if (!Array.isArray(value) || value.length > 200) throw invalid();
    return { value: unique(value.map(entry => {
      shape(entry, ['id', 'pattern', 'replacement', 'scope', 'isRegex', 'wholeWord', 'enabled', 'note']);
      if (typeof entry.id !== 'string') throw invalid();
      return validateLexicon(entry);
    }), entry => entry.id, 200) };
  }
  if (name === 'cast-sheets.json') {
    if (!Array.isArray(value) || value.length > 1000) throw invalid();
    return { value: unique(value.map(sheet => {
      shape(sheet, ['name', 'roles']);
      const name = text(sheet.name, 60, 1).trim();
      if (!Array.isArray(sheet.roles) || !sheet.roles.length || sheet.roles.length > 64) throw invalid();
      const roles = unique(sheet.roles.map(role => {
        shape(role, ['name', 'voiceId', 'instruction']);
        return { name: text(role.name, 32, 1).trim(), voiceId: text(role.voiceId, 512).trim(),
          instruction: text(role.instruction, 8192).trim() };
      }), role => role.name, 64);
      return { name, roles };
    }), entry => entry.name, 1000) };
  }
  if (name === 'design-presets.json') {
    if (!Array.isArray(value) || value.length > 2000) throw invalid();
    return { value: unique(value.map(entry => {
      shape(entry, ['name', 'instruction', 'cfgScale', 'temperature', 'seed']);
      if (!validDesignOptions(entry)) throw invalid();
      const { cfgScale, temperature, seed } = entry;
      return { name: text(entry.name, 60, 1).trim(), instruction: text(entry.instruction, 8192, 1).trim(),
        cfgScale, temperature, seed };
    }), entry => entry.name, 2000) };
  }
  if (name === 'voices-meta.json') {
    if (!plain(value) || Object.keys(value).length > 4000) throw invalid();
    const entries = Object.entries(value).map(([id, entry]) => {
      if (!/^[A-Za-z0-9._-]{1,128}$/u.test(id) || id === '.' || id === '..') throw invalid();
      shape(entry, ['displayName', 'favorite', 'tags', 'note']);
      const clean = {};
      if (entry.displayName !== undefined) clean.displayName = text(entry.displayName, 80).trim().normalize('NFC');
      if (entry.note !== undefined) clean.note = text(entry.note, 500).trim().normalize('NFC');
      if (entry.favorite !== undefined) {
        if (typeof entry.favorite !== 'boolean') throw invalid();
        clean.favorite = entry.favorite;
      }
      if (entry.tags !== undefined) {
        if (!Array.isArray(entry.tags) || entry.tags.length > 12) throw invalid();
        clean.tags = [...new Set(entry.tags.map(tag => text(tag, 24).trim().normalize('NFC')).filter(Boolean))];
      }
      return [id, clean];
    });
    return { value: Object.fromEntries(entries) };
  }
  // A local path cannot be imported or disclosed by an archive.
  shape(value, fromArchive ? ['device'] : ['device', 'exportDir']);
  if (value.exportDir !== undefined && (typeof value.exportDir !== 'string' || value.exportDir.length > 1024)) throw invalid();
  if (!['auto', 'cpu'].includes(value.device)) throw invalid();
  return { value: { device: value.device }, localFolder: value.exportDir };
}

function storedArchive(entries, limit = DEFAULTS) {
  const bounds = limitsFor(limit);
  if (entries.length > bounds.entries) throw big();
  const names = new Set();
  const payload = [], central = [];
  let offset = 0;
  let expanded = 0;
  let directoryLength = 0;
  for (const [name, data] of entries) {
    const spec = allowedFile(name);
    if (names.has(name) || !Buffer.isBuffer(data)) throw invalid();
    names.add(name);
    expanded += data.length;
    if (expanded > bounds.expanded || data.length > spec.maxBytes) throw big();
    const filename = Buffer.from(name, 'ascii');
    const entrySize = filename.length;
    const crc = crc32(data);
    const header = Buffer.alloc(30 + entrySize);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(0x0021, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(entrySize, 26);
    filename.copy(header, 30);
    const item = Buffer.alloc(46 + entrySize);
    item.writeUInt32LE(0x02014b50);
    item.writeUInt16LE(20, 4);
    item.writeUInt16LE(20, 6);
    item.writeUInt16LE(0x0800, 8);
    item.writeUInt16LE(0x0021, 14);
    item.writeUInt32LE(crc, 16);
    item.writeUInt32LE(data.length, 20);
    item.writeUInt32LE(data.length, 24);
    item.writeUInt16LE(entrySize, 28);
    item.writeUInt32LE(offset, 42);
    filename.copy(item, 46);
    payload.push(header, data);
    central.push(item);
    offset += header.length + data.length;
    directoryLength += item.length;
    if (offset + directoryLength + 22 > bounds.archive) throw big();
  }
  const last = Buffer.alloc(22);
  last.writeUInt32LE(0x06054b50);
  last.writeUInt16LE(entries.length, 8);
  last.writeUInt16LE(entries.length, 10);
  last.writeUInt32LE(directoryLength, 12);
  last.writeUInt32LE(offset, 16);
  if (offset + directoryLength + last.length > bounds.archive) throw big();
  return Buffer.concat([...payload, ...central, last], offset + directoryLength + last.length);
}

function parseArchive(buffer, limit = DEFAULTS) {
  const bounds = limitsFor(limit);
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw invalid();
  if (buffer.length > bounds.archive) throw big();
  const end = buffer.length - 22;
  if (buffer.readUInt32LE(end) !== 0x06054b50 || buffer.readUInt16LE(end + 4) ||
      buffer.readUInt16LE(end + 6) || buffer.readUInt16LE(end + 20)) throw invalid();
  const count = buffer.readUInt16LE(end + 10);
  if (count > bounds.entries) throw big();
  if (count !== buffer.readUInt16LE(end + 8)) throw invalid();
  const start = buffer.readUInt32LE(end + 16);
  if (start + buffer.readUInt32LE(end + 12) !== end) throw invalid();
  let cursor = start;
  let expanded = 0;
  const intervals = [];
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50) throw invalid();
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const size = buffer.readUInt32LE(cursor + 24);
    const length = buffer.readUInt16LE(cursor + 28);
    const extra = buffer.readUInt16LE(cursor + 30);
    const comment = buffer.readUInt16LE(cursor + 32);
    const disk = buffer.readUInt16LE(cursor + 34);
    const attributes = buffer.readUInt32LE(cursor + 38);
    const offset = buffer.readUInt32LE(cursor + 42);
    if (![0, 0x0800].includes(flags) || method !== 0 || buffer.readUInt32LE(cursor + 20) !== size ||
        extra || comment || disk || (attributes & 0x410) || ((attributes >>> 16) & 0o170000) === 0o120000 || !length || length > 128 || cursor + 46 + length > end ||
        offset + 30 + length > start || buffer.readUInt32LE(offset) !== 0x04034b50) throw invalid();
    const rawName = buffer.subarray(cursor + 46, cursor + 46 + length);
    const name = rawName.toString('latin1');
    const spec = allowedFile(name);
    if (files.has(name) || !rawName.equals(buffer.subarray(offset + 30, offset + 30 + length)) ||
        buffer.readUInt16LE(offset + 6) !== flags || buffer.readUInt16LE(offset + 8) !== method ||
        buffer.readUInt32LE(offset + 14) !== crc || buffer.readUInt32LE(offset + 18) !== size ||
        buffer.readUInt32LE(offset + 22) !== size || buffer.readUInt16LE(offset + 26) !== length ||
        buffer.readUInt16LE(offset + 28) !== 0) throw invalid();
    const from = offset + 30 + length;
    const to = from + size;
    if (to > start) throw invalid();
    expanded += size;
    if (expanded > bounds.expanded || size > spec.maxBytes) throw big();
    const raw = buffer.subarray(from, to);
    if (crc32(raw) !== crc) throw invalid();
    files.set(name, raw);
    intervals.push([offset, to]);
    cursor += 46 + length;
  }
  let next = 0;
  for (const [from, to] of intervals.sort((a, b) => a[0] - b[0])) {
    if (from !== next) throw invalid();
    next = to;
  }
  if (cursor !== end || next !== start) throw invalid();
  return files;
}

const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (plain(value)) return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined)
    .map(key => [key, canonical(value[key])]));
  return value;
};
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const projectContent = ({ revision, updatedAt, media, ...metadata }) => metadata;

function stat(target) {
  return fs.lstatSync(target, { throwIfNoEntry: false });
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function regular(target, directory) {
  const info = stat(target);
  if (!info) return null;
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) ||
      !samePath(path.normalize(fs.realpathSync.native(target)), path.normalize(target))) throw unsafe();
  return info;
}

function checkNoLinks(target) {
  let cursor = path.parse(target).root;
  const rootInfo = stat(cursor);
  if (!rootInfo || rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) throw unsafe();
  for (const piece of target.slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, piece);
    const info = stat(cursor);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) throw unsafe();
  }
}

function safeRoot(dataRoot) {
  if (!dataRoot || !path.isAbsolute(dataRoot)) throw unsafe();
  const root = path.resolve(dataRoot);
  checkNoLinks(root);
  const actual = path.normalize(fs.realpathSync.native(root));
  if (!samePath(actual, path.normalize(root))) {
    // On Windows, 8.3 short path segments (e.g. RUNNER~1) expand in realpath without any symlink.
    if (process.platform !== 'win32') throw unsafe();
    checkNoLinks(actual);
    const a = stat(root);
    const b = stat(actual);
    if (!a || !b || a.dev !== b.dev || a.ino !== b.ino) throw unsafe();
  }
  return actual;
}

function descend(root, pieces, create = false, created = []) {
  if (!regular(root, true)) throw unsafe();
  let dir = root;
  for (const piece of pieces) {
    dir = path.join(dir, piece);
    if (!regular(dir, true)) {
      if (!create) return null;
      fs.mkdirSync(dir);
      created.push(dir);
      if (!regular(dir, true)) throw unsafe();
    }
  }
  return dir;
}

function readAllowed(root, name, remaining) {
  const spec = allowedFile(name);
  const pieces = name.split('/');
  const dir = descend(root, pieces.slice(0, -1));
  if (!dir) return null;
  const target = path.join(dir, pieces.at(-1));
  const initial = regular(target, false);
  if (!initial) return null;
  if (initial.size > Math.min(spec.maxBytes, remaining)) throw big();
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1 || initial.ino !== opened.ino || initial.dev !== opened.dev ||
        initial.size !== opened.size) throw stale();
    const bytes = Buffer.alloc(initial.size);
    let read = 0;
    while (read < bytes.length) {
      const count = fs.readSync(fd, bytes, read, bytes.length - read, read);
      if (!count) throw stale();
      read += count;
    }
    const after = fs.fstatSync(fd);
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) throw stale();
    return bytes;
  } finally { fs.closeSync(fd); }
}

function exportArchive(dataRoot, limit = DEFAULTS) {
  const root = safeRoot(dataRoot);
  const bounds = limitsFor(limit);
  const names = [...topFiles.keys()];
  const projectDir = descend(root, projectBase.split('/'));
  if (projectDir) {
    let scanned = 0;
    const dir = fs.opendirSync(projectDir);
    try {
      for (let record; (record = dir.readSync()) !== null;) {
        if (++scanned > 4096) throw big();
        if (uuid.test(record.name)) {
          const project = path.join(projectDir, record.name);
          if (!regular(project, true)) continue;
          names.push(projectBase + '/' + record.name + '/project.json');
          if (names.length > bounds.entries + topFiles.size) throw big();
        }
      }
    } finally { dir.closeSync(); }
  }
  const entries = [];
  let read = 0;
  for (const name of names.sort()) {
    const bytes = readAllowed(root, name, bounds.expanded - read);
    if (!bytes) continue;
    read += bytes.length;
    entries.push([name, encoded(validated(name, bytes).value)]);
  }
  return storedArchive(entries, bounds);
}

function statistics(summary, name) {
  let item = summary.get(name);
  if (!item) {
    item = { name, added: 0, updated: 0, unchanged: 0 };
    summary.set(name, item);
  }
  return item;
}

function mergeRows(current, incoming, key, summary) {
  const rows = new Map(current.map(row => [key(row), row]));
  for (const row of incoming) {
    const id = key(row);
    if (!rows.has(id)) summary.added++;
    else if (!same(rows.get(id), row)) summary.updated++;
    else summary.unchanged++;
    rows.set(id, row);
  }
  return [...rows.values()];
}

function cloneProjectId(project) {
  const parts = createHash('sha256').update('voicetrack-backup-project\0')
    .update(JSON.stringify(canonical(projectContent(project)))).digest('hex').slice(0, 32);
  return parts.slice(0, 8) + '-' + parts.slice(8, 12) + '-5' + parts.slice(13, 16) +
    '-a' + parts.slice(17, 20) + '-' + parts.slice(20);
}

function restoration(dataRoot, archive, limit) {
  const root = safeRoot(dataRoot);
  const bounds = limitsFor(limit);
  const incoming = parseArchive(archive, bounds);
  const states = new Map();
  const summary = new Map();
  const changes = [];
  const reserved = new Set(incoming.keys());
  let projectCopies = 0;
  let priorBytes = 0;
  let changeBytes = 0;
  function state(name) {
    if (!states.has(name)) {
      const raw = readAllowed(root, name, bounds.expanded - priorBytes);
      if (raw) priorBytes += raw.length;
      states.set(name, { raw, ...(raw ? validated(name, raw) : {}) });
    }
    return states.get(name);
  }
  function schedule(name, value, before) {
    const data = encoded(value);
    const spec = allowedFile(name);
    changeBytes += data.length;
    if (changeBytes > bounds.expanded || data.length > spec.maxBytes) throw big();
    validated(name, data, name !== 'runtime-settings.json');
    changes.push({ name, data, before });
  }
  for (const [name, data] of incoming) {
    const spec = allowedFile(name);
    const stats = statistics(summary, spec.category);
    const { value: wanted } = validated(name, data, true);
    const current = state(name);
    if (spec.id) {
      if (current.value && same(projectContent(current.value), projectContent(wanted))) { stats.unchanged++; continue; }
      if (current.hasMedia) {
        const alternateId = cloneProjectId(wanted);
        const alternatePath = projectBase + '/' + alternateId + '/project.json';
        if (reserved.has(alternatePath)) throw err(409, '备份中的工程与本机录音工程冲突，原工程保持不变。');
        const alternate = state(alternatePath);
        const copy = { ...wanted, id: alternateId, revision: 1, updatedAt: Date.now() };
        if (alternate.value) {
          if (!same(projectContent(alternate.value), projectContent(copy))) {
            throw err(409, '本机已有改过的恢复副本。请保留该工程并改用其他工作区导入。');
          }
          stats.unchanged++;
        } else {
          stats.added++;
          projectCopies++;
          schedule(alternatePath, copy, alternate.raw);
        }
        continue;
      }
      const revision = current.value ? current.value.revision + 1 : 1;
      if (!Number.isSafeInteger(revision)) throw invalid();
      stats[current.raw ? 'updated' : 'added']++;
      schedule(name, current.value ? { ...wanted, revision, updatedAt: Date.now() } : { ...wanted, revision }, current.raw);
      continue;
    }
    let next;
    if (name === 'runtime-settings.json') {
      stats[!current.raw ? 'added' : same(current.value, wanted) ? 'unchanged' : 'updated']++;
      next = current.localFolder ? { ...wanted, exportDir: current.localFolder } : wanted;
    } else if (name === 'voices-meta.json') {
      next = Object.fromEntries(mergeRows(Object.entries(current.value || {}), Object.entries(wanted), row => row[0], stats));
    } else {
      const key = name === 'lexicon.json' ? 'id' : 'name';
      next = mergeRows(current.value || [], wanted, row => row[key], stats);
    }
    if (stats.added + stats.updated > 0) schedule(name, next, current.raw);
  }
  const hash = createHash('sha256');
  hash.update('VoiceTrackStudio-backup-1\0' + archive.length + '\0').update(archive);
  for (const name of [...states.keys()].sort()) {
    const { raw } = states.get(name);
    hash.update('\0' + name + '\0' + (raw ? raw.length : -1) + '\0');
    if (raw) hash.update(raw);
  }
  return { root, bounds, changes, preview: { previewId: hash.digest('hex'), summary: [...summary.values()], projectCopies } };
}

function stage(target, bytes, temporary) {
  const file = path.join(path.dirname(target), '.vtbak-' + randomUUID() + '.tmp');
  const fd = fs.openSync(file, 'wx', 0o600);
  temporary.add(file);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  return file;
}

function requireSame(expected, actual) {
  if ((actual === null) !== (expected === null) || (expected && !expected.equals(actual))) throw stale();
}

function transaction(plan, beforeReplace) {
  const created = [];
  const temporary = new Set();
  const records = [];
  const committed = [];
  const keep = new Set();
  let success = false;
  let rollbackFailed = false;
  try {
    for (const change of plan.changes) {
      const info = change.name.split('/');
      // A path component is checked before staging and before replacement.
      const dir = descend(plan.root, info.slice(0, -1), true, created);
      const target = path.join(dir, info.at(-1));
      requireSame(change.before, readAllowed(plan.root, change.name, plan.bounds.expanded));
      const after = stage(target, change.data, temporary);
      const rollback = change.before ? stage(target, change.before, temporary) : null;
      records.push({ ...change, target, after, rollback });
    }
    for (const [index, record] of records.entries()) {
      beforeReplace?.(index);
      requireSame(record.before, readAllowed(plan.root, record.name, plan.bounds.expanded));
      if (!regular(record.after, false)) throw unsafe();
      fs.renameSync(record.after, record.target);
      temporary.delete(record.after);
      committed.push(record);
    }
    success = true;
  } catch (cause) {
    for (const record of committed.reverse()) {
      try {
        requireSame(record.data, readAllowed(plan.root, record.name, plan.bounds.expanded));
        if (record.rollback) {
          if (!regular(record.rollback, false)) throw unsafe();
          fs.renameSync(record.rollback, record.target);
          temporary.delete(record.rollback);
        } else fs.unlinkSync(record.target);
      } catch {
        rollbackFailed = true;
        if (record.rollback) keep.add(record.rollback);
      }
    }
    if (rollbackFailed) throw err(500, '恢复中断，部分原资料被保留为临时恢复文件，请先不要重试。');
    if (cause.status) throw cause;
    throw err(500, '恢复失败，已回滚本次改动。');
  } finally {
    for (const file of temporary) {
      if (keep.has(file)) continue;
      try { if (regular(file, false)) fs.unlinkSync(file); } catch { /* Only clean owned files. */ }
    }
    if (!success) for (const dir of created.reverse()) {
      try { if (regular(dir, true)) fs.rmdirSync(dir); } catch { /* Never remove populated folders. */ }
    }
  }
}

function previewArchive(root, archive, { limits } = {}) {
  return restoration(root, archive, limits).preview;
}

function importArchive(root, archive, previewId, { limits, beforeReplace } = {}) {
  if (typeof previewId !== 'string' || !/^[a-f0-9]{64}$/u.test(previewId)) throw stale();
  const plan = restoration(root, archive, limits);
  if (!timingSafeEqual(Buffer.from(previewId, 'hex'), Buffer.from(plan.preview.previewId, 'hex'))) throw stale();
  transaction(plan, beforeReplace);
  return plan.preview;
}

module.exports = { MAX_BYTES, parseArchive, storedArchive, exportArchive, previewArchive, importArchive };
