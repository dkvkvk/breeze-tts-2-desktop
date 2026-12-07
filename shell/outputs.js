'use strict';
/* 成品库持久化存储：自动归档所有页面与插件生成的 WAV/MP3 与 SRT，重启与升级均保留 */
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const ID_RE = /^[a-z0-9-]{8,48}$/;
const MAX_ITEMS = 500;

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
  const dir = path.join(dataRoot, 'outputs');
  const indexFile = path.join(dir, 'index.json');
  fs.mkdirSync(dir, { recursive: true });

  function readIndex() {
    try {
      const list = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      if (!Array.isArray(list)) return [];
      return list.filter(item => item && typeof item.id === 'string' && ID_RE.test(item.id) &&
        typeof item.audioFile === 'string' && fs.existsSync(path.join(dir, item.audioFile)));
    } catch {
      return [];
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

  function save({ title, source, voice, text, durationSec, format = 'wav', audioBuffer, srtText = '' }) {
    if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
      throw new Error('音频数据不能为空');
    }
    const ext = format === 'mp3' ? '.mp3' : '.wav';
    const id = randomUUID().toLowerCase();
    const audioFile = id + ext;
    const audioPath = path.join(dir, audioFile);
    atomicWrite(audioPath, audioBuffer);

    let srtFile = '';
    if (typeof srtText === 'string' && srtText.trim()) {
      srtFile = id + '.srt';
      atomicWrite(path.join(dir, srtFile), srtText);
    }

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
      createdAt: Date.now()
    };

    const items = readIndex();
    items.unshift(item);
    // Keep at most MAX_ITEMS newest outputs to avoid unbounded growth
    while (items.length > MAX_ITEMS) {
      const removed = items.pop();
      if (removed) {
        fs.rmSync(path.join(dir, removed.audioFile), { force: true });
        if (removed.srtFile) fs.rmSync(path.join(dir, removed.srtFile), { force: true });
      }
    }
    writeIndex(items);
    return item;
  }

  function attachSrt(id, srtText) {
    if (!ID_RE.test(id)) throw new Error('无效的成品编号');
    const items = readIndex();
    const item = items.find(x => x.id === id);
    if (!item) throw new Error('找不到该成品记录');
    const srtFile = id + '.srt';
    atomicWrite(path.join(dir, srtFile), String(srtText || ''));
    item.srtFile = srtFile;
    writeIndex(items);
    return item;
  }

  function rename(id, title) {
    if (!ID_RE.test(id)) throw new Error('无效的成品编号');
    const clean = String(title || '').trim().slice(0, 80);
    if (!clean) throw new Error('标题不能为空');
    const items = readIndex();
    const item = items.find(x => x.id === id);
    if (!item) throw new Error('找不到该成品记录');
    item.title = clean;
    writeIndex(items);
    return item;
  }

  function remove(id) {
    if (!ID_RE.test(id)) throw new Error('无效的成品编号');
    const items = readIndex();
    const idx = items.findIndex(x => x.id === id);
    if (idx < 0) throw new Error('找不到该成品记录');
    const [item] = items.splice(idx, 1);
    fs.rmSync(path.join(dir, item.audioFile), { force: true });
    if (item.srtFile) fs.rmSync(path.join(dir, item.srtFile), { force: true });
    writeIndex(items);
    return { ok: true, id };
  }

  function resolveAudio(id) {
    if (!ID_RE.test(id)) return null;
    const item = readIndex().find(x => x.id === id);
    if (!item) return null;
    const full = path.join(dir, item.audioFile);
    if (!fs.existsSync(full)) return null;
    return {
      item,
      filePath: full,
      contentType: item.format === 'mp3' ? 'audio/mpeg' : 'audio/wav',
      downloadName: cleanFileName(item.title, item.format === 'mp3' ? '.mp3' : '.wav')
    };
  }

  function resolveSrt(id) {
    if (!ID_RE.test(id)) return null;
    const item = readIndex().find(x => x.id === id);
    if (!item || !item.srtFile) return null;
    const full = path.join(dir, item.srtFile);
    if (!fs.existsSync(full)) return null;
    return {
      item,
      filePath: full,
      downloadName: cleanFileName(item.title, '.srt')
    };
  }

  return { dir, list, save, attachSrt, rename, remove, resolveAudio, resolveSrt };
}

module.exports = { createOutputsStore };
