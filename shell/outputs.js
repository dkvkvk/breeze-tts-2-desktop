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
  } finally {
    fs.rmSync(tmp, { force: true });
  }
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
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  // Read-only lookups can skip unrelated filesystem checks. Always re-read the
  // index and validate the selected files; list and mutations need the full set.
  function readIndex(selectedIds) {
    try {
      if (fs.lstatSync(dir).isSymbolicLink() || !fs.lstatSync(indexFile).isFile()) {
        throw new Error('成品库索引路径无效。');
      }
      const list = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      if (!Array.isArray(list)) throw new Error('成品库索引格式无效。');
      return list.filter(item => item && typeof item.id === 'string' &&
        (!selectedIds || selectedIds.has(item.id)) && ID_RE.test(item.id) &&
        item.audioFile === item.id + (item.format === 'mp3' ? '.mp3' : '.wav') && asset(item.audioFile)).map(item => ({
        ...item,
        srtFile: item.srtFile === item.id + '.srt' && asset(item.srtFile) ? item.srtFile : '',
        favorite: item.favorite === true,
        tags: Array.isArray(item.tags) ? item.tags.filter(tag => typeof tag === 'string').slice(0, 12) : []
      }));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  function writeIndex(list) {
    atomicWrite(indexFile, JSON.stringify(list, null, 2) + '\n');
  }

  function list() {
    const items = readIndex().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const totalBytes = items.reduce((sum, x) => sum + (Number(x.bytes) || 0), 0);
    return { items, totalBytes, dir };
  }

  function save({ title, source, voice, text, durationSec, format = 'wav', audioBuffer, srtText = '', tags = [], noEviction = false }) {
    if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
      throw new Error('音频数据不能为空');
    }
    const ext = format === 'mp3' ? '.mp3' : '.wav';
    const items = readIndex();
    if (noEviction && items.length >= MAX_ITEMS) throw problem('成品库已满，请先腾出一条归档位置。', 409);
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
      title: String(title || fallbackTitle).trim().slice(0, 80) || fallbackTitle,
      source: String(source || '核心合成').trim().slice(0, 32),
      voice: String(voice || '').trim().slice(0, 60),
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
    const evicted = items.splice(MAX_ITEMS);
    try {
      atomicWrite(audioPath, audioBuffer);
      if (srtFile) atomicWrite(path.join(dir, srtFile), srtText);
      writeIndex(items);
    } catch (error) {
      fs.rmSync(audioPath, { force: true });
      if (srtFile) fs.rmSync(path.join(dir, srtFile), { force: true });
      throw error;
    }
    for (const old of evicted) deleteAssets(old);
    return item;
  }

  function attachSrt(id, srtText) {
    if (!ID_RE.test(id)) throw new Error('无效的成品编号');
    const items = readIndex();
    const item = items.find(x => x.id === id);
    if (!item) throw problem('找不到该成品记录', 404);
    const srtFile = id + '.srt';
    atomicWrite(path.join(dir, srtFile), String(srtText || ''));
    item.srtFile = srtFile;
    writeIndex(items);
    return item;
  }

  function update(id, patch) {
    if (!ID_RE.test(id)) throw new Error('无效的成品编号');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw problem('成品更新格式无效。');
    const items = readIndex();
    const item = items.find(x => x.id === id);
    if (!item) throw problem('找不到该成品记录', 404);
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
    return item;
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
    const items = readIndex();
    const idx = items.findIndex(x => x.id === id);
    if (idx < 0) throw new Error('找不到该成品记录');
    const [item] = items.splice(idx, 1);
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
      tags: item.tags, noEviction: true });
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
