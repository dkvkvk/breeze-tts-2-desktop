'use strict';
/* 成品库持久化存储：自动归档所有页面与插件生成的 WAV/MP3 与 SRT，重启与升级均保留 */
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const ID_RE = /^[a-z0-9-]{8,48}$/;
const MAX_ITEMS = 500;
const MAX_BATCH = 30;
const MAX_BATCH_BYTES = 120 * 1024 * 1024;

function problem(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function atomicWrite(file, content) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

function cleanVoiceRefs(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 64).filter(ref =>
    typeof ref?.voiceId === 'string' && ref.voiceId.length <= 512 &&
    typeof ref.displayName === 'string' && ref.displayName.trim()
  ).map(ref => ({
    voiceId: ref.voiceId,
    displayName: ref.displayName.trim().slice(0, 128),
    role: typeof ref.role === 'string' ? ref.role.trim().slice(0, 80) : ''
  }));
}

function cleanFileName(name, ext) {
  const base = String(name || 'audio')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .trim()
    .slice(0, 60) || 'audio';
  return base + ext;
}

function createOutputsStore({ dataRoot }) {
  const dir = path.resolve(dataRoot, 'outputs');
  const indexFile = path.join(dir, 'index.json');
  fs.mkdirSync(dir, { recursive: true });
  const scanning = new Map();

  function asset(name) {
    if (typeof name !== 'string' || !/^[a-z0-9-]{8,48}\.(?:wav|mp3|srt)$/.test(name)) return null;
    const file = path.resolve(dir, name);
    const relative = path.relative(dir, file);
    if (!relative || path.isAbsolute(relative) || relative.startsWith('..')) return null;
    try {
      if (fs.lstatSync(dir).isSymbolicLink() || !fs.lstatSync(file).isFile()) return null;
      return file;
    } catch (error) {
      if (['ENOENT', 'EACCES', 'EPERM', 'EBUSY'].includes(error.code)) return null;
      throw error;
    }
  }

  const indexWarning = '成品库索引缺失、异常或暂时无法读取，已暂停写入。请先备份成品目录，检查或恢复原索引后重试。';
  const indexError = () => Object.assign(problem(indexWarning, 409), { code: 'OUTPUT_INDEX_UNSAFE' });

  // Only an empty directory is a new library. A failed read of an existing
  // index must never turn into permission to create a replacement.
  function readRows() {
    let rows;
    try {
      if (fs.lstatSync(dir).isSymbolicLink()) throw indexError();
      const stat = fs.lstatSync(indexFile, { throwIfNoEntry: false });
      if (!stat && fs.readdirSync(dir).length === 0) return [];
      if (!stat?.isFile()) throw indexError();
      rows = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(indexFile)));
    } catch {
      throw indexError();
    }
    if (!Array.isArray(rows)) throw indexError();
    return rows;
  }

  function validAudioRef(item) {
    return item && typeof item.id === 'string' && ID_RE.test(item.id) &&
      item.audioFile === item.id + (item.format === 'mp3' ? '.mp3' : '.wav');
  }

  function unsafeRows(rows) {
    const seen = new Set();
    for (const row of rows) {
      if (!validAudioRef(row) || seen.has(row.id) ||
          (row.format != null && !['wav', 'mp3'].includes(row.format)) ||
          (row.srtFile != null && row.srtFile !== '' && row.srtFile !== row.id + '.srt')) return true;
      seen.add(row.id);
    }
    return false;
  }

  // Keep the full, unnormalized rows for every mutation. Only the explicitly
  // selected record may change. Missing files still reserve their slots.
  function writableRows() {
    const rows = readRows();
    if (unsafeRows(rows)) throw indexError();
    return rows;
  }

  function writableItem(rows, id) {
    const item = rows.find(row => row.id === id);
    if (!item) throw problem('找不到该成品记录', 404);
    if (!asset(item.audioFile) || (item.srtFile && !asset(item.srtFile))) {
      throw problem('这条成品的音频或字幕暂不可用，请恢复原文件后重试。', 409);
    }
    return item;
  }

  function displayItem(item) {
    return {
      ...item,
      ...(item.voiceRefs !== undefined ? { voiceRefs: cleanVoiceRefs(item.voiceRefs) } : {}),
      srtFile: item.srtFile || '',
      favorite: item.favorite === true,
      tags: Array.isArray(item.tags) ? item.tags.filter(tag => typeof tag === 'string').slice(0, 12) : []
    };
  }

  // Only validate assets for the requested IDs on playback and batch reads.
  function readIndex(selectedIds, rows = readRows()) {
    return rows.filter(item => validAudioRef(item) && (!selectedIds || selectedIds.has(item.id)) &&
      asset(item.audioFile)).map(item => {
      const view = displayItem(item);
      if (view.srtFile !== item.id + '.srt' || !asset(view.srtFile)) view.srtFile = '';
      return view;
    });
  }

  function writeIndex(list) {
    atomicWrite(indexFile, JSON.stringify(list, null, 2) + '\n');
  }

  function list() {
    const rows = readRows();
    const items = readIndex(null, rows).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const totalBytes = items.reduce((sum, x) => sum + (Number(x.bytes) || 0), 0);
    const unavailable = rows.length !== items.length ||
      rows.filter(row => row?.srtFile).length !== items.filter(item => item.srtFile).length;
    const warning = unsafeRows(rows) ? indexWarning : unavailable
      ? '部分音频或字幕暂不可用，已保留原记录。恢复原文件后请刷新。' : '';
    return { items, totalBytes, dir, maxItems: MAX_ITEMS, indexedCount: rows.length, warning };
  }

  function save({ title, source, voice, voiceRefs, text, durationSec, format = 'wav', audioBuffer, srtText = '', tags = [] }, archiveKey, projectRef) {
    if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
      throw new Error('音频数据不能为空');
    }
    const ext = format === 'mp3' ? '.mp3' : '.wav';
    const items = writableRows();
    // A response may disappear after the index has committed. Replaying the
    // same take must work even when its first attempt occupied the last slot.
    if (archiveKey !== undefined) {
      if (typeof archiveKey !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(archiveKey)) {
        throw problem('归档请求编号无效。');
      }
      const matches = items.filter(row => row.archiveKey === archiveKey);
      if (matches.length > 1) throw indexError();
      if (matches.length) {
        const existing = writableItem(items, matches[0].id);
        if (existing.audioFile !== existing.id + ext ||
            !fs.readFileSync(path.join(dir, existing.audioFile)).equals(audioBuffer)) {
          throw problem('归档编号已用于其他音频，请核对成品库。', 409);
        }
        return displayItem(existing);
      }
    }
    // The limit applies to new archives only. No caller or request metadata
    // may grant permission to delete existing work as a side effect of saving.
    if (items.length >= MAX_ITEMS) {
      throw problem('成品库已满（上限 ' + MAX_ITEMS + ' 条），本次未归档。请先导出需要保留的作品，腾出位置后再试。', 409);
    }
    const id = randomUUID().toLowerCase();
    const audioFile = id + ext;
    const audioPath = path.join(dir, audioFile);
    const srtFile = typeof srtText === 'string' && srtText.trim() ? id + '.srt' : '';

    const cleanText = String(text || '').trim().slice(0, 400);
    const fallbackTitle = cleanText
      ? cleanText.replace(/\s+/g, ' ').slice(0, 24)
      : ((source || '音频') + ' ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }));

    const item = {
      id,
      ...(archiveKey ? { archiveKey } : {}),
      ...(projectRef ? { projectRef } : {}),
      title: String(title || fallbackTitle).trim().slice(0, 80) || fallbackTitle,
      source: String(source || '核心合成').trim().slice(0, 32),
      voice: String(voice || '').trim().slice(0, 60),
      ...(Array.isArray(voiceRefs) ? { voiceRefs: cleanVoiceRefs(voiceRefs) } : {}),
      text: cleanText,
      durationSec: Math.max(0, Math.round((Number(durationSec) || 0) * 10) / 10),
      format: format === 'mp3' ? 'mp3' : 'wav',
      bytes: audioBuffer.length,
      audioFile,
      srtFile,
      favorite: false,
      tags: Array.isArray(tags) ? tags.filter(tag => typeof tag === 'string').slice(0, 12).map(tag => tag.slice(0, 24)) : [],
      createdAt: Date.now()
    };

    items.unshift(item);
    try {
      atomicWrite(audioPath, audioBuffer);
      if (srtFile) atomicWrite(path.join(dir, srtFile), srtText);
      writeIndex(items);
    } catch (error) {
      fs.rmSync(audioPath, { force: true });
      if (srtFile) fs.rmSync(path.join(dir, srtFile), { force: true });
      throw error;
    }
    return item;
  }

  function attachSrt(id, srtText, onlyIfMissing = false) {
    if (!ID_RE.test(id)) throw new Error('无效的成品编号');
    const items = writableRows();
    const item = writableItem(items, id);
    const srtFile = id + '.srt';
    const target = path.join(dir, srtFile);
    if (onlyIfMissing && item.srtFile === srtFile) {
      if (fs.readFileSync(target, 'utf8') === srtText) return displayItem(item);
      throw problem('成品已有不同的字幕，已保留现有字幕。请下载暂存的 SRT 核对。', 409);
    }
    if (item.srtFile !== srtFile && fs.existsSync(target)) {
      throw problem('已存在未关联的同名字幕，请先备份并移走该文件。', 409);
    }
    atomicWrite(target, String(srtText || ''));
    if (item.srtFile === srtFile) return displayItem(item);
    item.srtFile = srtFile;
    try {
      writeIndex(items);
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw error;
    }
    return displayItem(item);
  }

  function update(id, patch) {
    if (!ID_RE.test(id)) throw new Error('无效的成品编号');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw problem('成品更新格式无效。');
    const items = writableRows();
    const item = writableItem(items, id);
    if (Object.hasOwn(patch, 'title')) {
      const title = typeof patch.title === 'string' ? patch.title.trim().slice(0, 80) : '';
      if (!title) throw problem('标题不能为空');
      item.title = title;
    }
    if (Object.hasOwn(patch, 'favorite')) {
      if (typeof patch.favorite !== 'boolean') throw problem('星标状态无效。');
      item.favorite = patch.favorite;
    }
    if (Object.hasOwn(patch, 'tags')) {
      if (!Array.isArray(patch.tags) || patch.tags.length > 12 ||
          patch.tags.some(tag => typeof tag !== 'string' || tag.trim().length > 24)) {
        throw problem('最多保存 12 个标签，每个标签限 24 字。');
      }
      item.tags = [...new Set(patch.tags.map(tag => tag.trim()).filter(Boolean))];
    }
    writeIndex(items);
    return displayItem(item);
  }

  function deleteAssets(item) {
    for (const name of [item.audioFile, item.srtFile]) {
      const file = asset(name);
      if (file) fs.rmSync(file, { force: true });
    }
    fs.rmSync(path.join(dir, item.id + '.peaks.json'), { force: true });
  }

  function remove(id) {
    if (!ID_RE.test(id)) throw new Error('无效的成品编号');
    const items = writableRows();
    const item = writableItem(items, id);
    items.splice(items.indexOf(item), 1);
    writeIndex(items);
    deleteAssets(item);
    return { ok: true, id };
  }

  function resolveAudio(id) {
    if (!ID_RE.test(id)) return null;
    const [item] = readIndex(new Set([id]));
    if (!item) return null;
    const full = asset(item.audioFile);
    if (!full) return null;
    return {
      item,
      filePath: full,
      contentType: item.format === 'mp3' ? 'audio/mpeg' : 'audio/wav',
      downloadName: cleanFileName(item.title, item.format === 'mp3' ? '.mp3' : '.wav')
    };
  }

  function resolveSrt(id) {
    if (!ID_RE.test(id)) return null;
    const [item] = readIndex(new Set([id]));
    if (!item || !item.srtFile) return null;
    const full = asset(item.srtFile);
    if (!full) return null;
    return {
      item,
      filePath: full,
      downloadName: cleanFileName(item.title, '.srt')
    };
  }

  async function boundedRead(file, maxBytes) {
    const fd = await fs.promises.open(file, 'r');
    try {
      const { size } = await fd.stat();
      if (size > maxBytes) throw problem('成品文件超过可精修大小。', 413);
      const buffer = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await fd.read(buffer, offset, size - offset, offset);
        if (!bytesRead) throw problem('成品文件读取不完整。');
        offset += bytesRead;
      }
      return buffer;
    } finally {
      await fd.close();
    }
  }

  async function editingSource(id) {
    const found = resolveAudio(id);
    if (!found) throw problem('找不到该成品。', 404);
    if (found.item.format === 'mp3') throw problem('请选择 PCM WAV 成品进行精修。', 415);
    const captions = resolveSrt(id);
    const [audioBuffer, subtitle] = await Promise.all([
      boundedRead(found.filePath, MAX_BATCH_BYTES),
      captions ? boundedRead(captions.filePath, 5 * 1024 * 1024) : null
    ]);
    return { item: found.item, audioBuffer, srtText: subtitle?.toString('utf8') || '' };
  }

  function saveDerived(item, label, result) {
    if (result.audioBuffer.length > MAX_BATCH_BYTES || Buffer.byteLength(result.srtText || '') > 5 * 1024 * 1024) {
      throw problem('精修成品超过归档大小限制。', 413);
    }
    return save({ ...item, ...result, format: 'wav', title: item.title.slice(0, 80 - label.length - 3) + ' · ' + label,
      tags: item.tags });
  }

  async function peaks(id) {
    const file = asset(id + '.wav');
    if (!file || !ID_RE.test(id)) return null;
    const signature = stat => [stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    const key = signature(await fs.promises.stat(file));
    const cache = path.join(dir, id + '.peaks.json');
    try {
      const saved = JSON.parse(await fs.promises.readFile(cache, 'utf8'));
      if (saved.version === 1 && saved.key === key && saved.result?.peaks.length <= 360) {
        return { ...saved.result, cache: 'hit' };
      }
    } catch { /* A missing or malformed cache can be regenerated. */ }
    const scanKey = file + ':' + key;
    if (scanning.has(scanKey)) return scanning.get(scanKey);
    const work = (async () => {
      const result = await waveform(file, 360);
      if (result && signature(await fs.promises.stat(file)) === key) {
        try { atomicWrite(cache, JSON.stringify({ version: 1, key, result })); } catch { /* A cache write is optional. */ }
      }
      return result && { ...result, cache: 'miss' };
    })();
    scanning.set(scanKey, work);
    try { return await work; } finally { scanning.delete(scanKey); }
  }

  function batchFiles(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BATCH ||
        ids.some(id => typeof id !== 'string' || !ID_RE.test(id))) {
      throw problem('请选择 1–30 条成品。');
    }
    const selected = new Set(ids);
    const items = new Map(readIndex(selected).map(item => [item.id, item]));
    const files = [];
    let bytes = 0;
    for (const [index, id] of [...selected].entries()) {
      const item = items.get(id);
      if (!item) throw problem('选中的成品已不存在。', 404);
      const base = String(index + 1).padStart(2, '0') + '-' + cleanFileName(item.title, '');
      for (const name of [item.audioFile, item.srtFile]) {
        const file = asset(name);
        if (!file) continue;
        const size = fs.statSync(file).size;
        bytes += size;
        if (bytes > MAX_BATCH_BYTES) throw problem('批量导出上限为 120 MiB，请分批下载。', 413);
        files.push({ name: base + path.extname(file), file, size });
      }
    }
    return files;
  }

  return { dir, list, save, attachSrt, rename: (id, title) => update(id, { title }), update, remove, resolveAudio, resolveSrt, editingSource, saveDerived, peaks, batchFiles };
}

async function waveform(file, buckets = 720) {
  const descriptor = await fs.promises.open(file, 'r');
  try {
    const { size } = await descriptor.stat();
    const header = Buffer.alloc(24);
    await descriptor.read(header, 0, 12, 0);
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') return null;
    let sampleRate = 0;
    let frameBytes = 0;
    for (let offset = 12; offset + 8 <= size && offset < 256 * 1024;) {
      const read = await descriptor.read(header, 0, Math.min(24, size - offset), offset);
      if (read.bytesRead < 8) return null;
      const tag = header.toString('ascii', 0, 4);
      const length = header.readUInt32LE(4);
      const start = offset + 8;
      if (start + length > size) return null;
      if (tag === 'fmt ') {
        if (length < 16 || read.bytesRead < 24 || sampleRate || header.readUInt16LE(8) !== 1 ||
            header.readUInt16LE(22) !== 16) return null;
        const channels = header.readUInt16LE(10);
        sampleRate = header.readUInt32LE(12);
        frameBytes = header.readUInt16LE(20);
        if ((channels !== 1 && channels !== 2) || !sampleRate || frameBytes !== channels * 2 ||
            header.readUInt32LE(16) !== sampleRate * frameBytes) return null;
      }
      if (tag === 'data' && sampleRate && length > 0 && length % frameBytes === 0) {
        const frames = length / frameBytes;
        const width = Math.min(frames, buckets);
        const peaks = Array.from({ length: width }, () => [0, 0]);
        const block = Buffer.allocUnsafe(128 * 1024);
        let position = 0;
        while (position < length) {
          const { bytesRead } = await descriptor.read(block, 0, Math.min(block.length, length - position), start + position);
          // A short read may split a sample frame. Re-read its remaining
          // bytes in the next block rather than shifting the stereo pair.
          const aligned = bytesRead - bytesRead % frameBytes;
          if (!aligned) return null;
          for (let i = 0; i < aligned; i += frameBytes) {
            const bin = peaks[Math.floor((position + i) * width / length)];
            // Preserve the signed envelope of both channels, even when
            // opposite phases would cancel out in a mono downmix.
            for (let ch = 0; ch < frameBytes; ch += 2) {
              const sample = block.readInt16LE(i + ch);
              if (sample < bin[0]) bin[0] = sample;
              if (sample > bin[1]) bin[1] = sample;
            }
          }
          position += aligned;
        }
        return { duration: frames / sampleRate, peaks };
      }
      offset = start + length + length % 2;
    }
    return null;
  } finally {
    await descriptor.close();
  }
}

module.exports = { createOutputsStore, waveform };
