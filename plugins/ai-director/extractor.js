'use strict';
/* 通用文本与文档提取器（零外部依赖，支持 TXT/MD/DOCX/EPUB/HTML/SRT/VTT/ASS/LRC/JSON/CSV/RTF，自动识别 UTF-8/GBK） */
const zlib = require('node:zlib');

function decodeSmartText(buf) {
  if (!buf || !buf.length) return '';
  // UTF-8 BOM
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  // UTF-16 LE BOM
  if (buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  // UTF-16 BE BOM
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.alloc(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }
  // Strict UTF-8 check; fall back to gb18030 for legacy Chinese Windows ANSI .txt files
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try { return new TextDecoder('gb18030').decode(buf); }
    catch { return buf.toString('utf8'); }
  }
}

function readZipEntries(buf, { select = () => true, maxBytes = 16 * 1024 * 1024 } = {}) {
  const entries = new Map();
  const invalid = () => new Error('无效的压缩文档（ZIP/DOCX/EPUB）');
  let eocd = -1;
  const stop = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= stop; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0 || buf.readUInt16LE(eocd + 4) || buf.readUInt16LE(eocd + 6)) throw invalid();
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const dirStart = off;
  const dirEnd = off + buf.readUInt32LE(eocd + 12);
  if (count > 4096 || count !== buf.readUInt16LE(eocd + 8) || dirEnd > eocd) throw invalid();
  let expanded = 0;
  const names = new Set();
  for (let n = 0; n < count; n++) {
    if (off + 46 > dirEnd || buf.readUInt32LE(off) !== 0x02014b50) throw invalid();
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const size = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const cmtLen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const next = off + 46 + nameLen + extraLen + cmtLen;
    if (!nameLen || next > dirEnd || local + 30 > dirStart || buf.readUInt32LE(local) !== 0x04034b50) throw invalid();
    const rawName = buf.subarray(off + 46, off + 46 + nameLen);
    const name = rawName.toString('utf8');
    if (/^(?:\/|[a-z]:)|[\\\u0000-\u001f]|\u007f/iu.test(name) || name.split('/').includes('..') ||
        names.has(name) || flags & 1) throw invalid();
    names.add(name);
    const localName = buf.readUInt16LE(local + 26);
    const localExtra = buf.readUInt16LE(local + 28);
    const start = local + 30 + localName + localExtra;
    if (start + csize > dirStart || method !== buf.readUInt16LE(local + 8) ||
        !rawName.equals(buf.subarray(local + 30, local + 30 + localName))) throw invalid();
    off = next;
    if (name.endsWith('/') || !select(name)) continue;
    if ((method !== 0 && method !== 8) || size > maxBytes - expanded) {
      throw new Error('文档解压后超出大小限制，或使用了不支持的压缩格式。');
    }
    const slice = buf.subarray(start, start + csize);
    const bytes = method === 0 ? slice : zlib.inflateRawSync(slice, { maxOutputLength: Math.max(1, size) });
    if (bytes.length !== size) throw invalid();
    entries.set(name, bytes);
    expanded += size;
  }
  return entries;
}

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function extractHtml(html) {
  return decodeXmlEntities(
    String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<(?:\/p|\/div|\/h[1-6]|\/li|\/tr|br\s*\/?)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  ).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function extractDocx(buf) {
  const zip = readZipEntries(buf, { select: name => name === 'word/document.xml' });
  const doc = zip.get('word/document.xml');
  if (!doc) throw new Error('DOCX 文件缺少正文内容（word/document.xml）');
  const xml = doc.toString('utf8');
  return decodeXmlEntities(
    xml
      .replace(/<\/w:p>/g, '\n')
      .replace(/<w:br\b[^>]*\/>/g, '\n')
      .replace(/<w:tab\b[^>]*\/>/g, ' ')
      .replace(/<[^>]+>/g, '')
  ).replace(/\n{3,}/g, '\n\n').trim();
}

function extractEpub(buf) {
  const zip = readZipEntries(buf, { select: name => /\.(?:xhtml|html|htm)$/i.test(name) && !/(?:nav|toc)\./i.test(name) });
  const htmlKeys = [...zip.keys()].sort();
  if (!htmlKeys.length) throw new Error('EPUB 中未找到正文章节');
  const parts = [];
  for (const key of htmlKeys) {
    const txt = extractHtml(zip.get(key).toString('utf8'));
    if (txt) parts.push(txt);
    if (parts.join('\n\n').length > 120000) break;
  }
  return parts.join('\n\n').trim();
}

function extractSubtitle(text, ext) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  if (ext === '.ass' || ext === '.ssa') {
    for (const line of lines) {
      if (!/^Dialogue:/i.test(line)) continue;
      const parts = line.split(',');
      if (parts.length >= 10) {
        const body = parts.slice(9).join(',').replace(/\{[^}]*\}/g, '').replace(/\\N/g, ' ').trim();
        if (body) out.push(body);
      }
    }
    return out.join('\n');
  }
  if (ext === '.lrc') {
    for (const line of lines) {
      const clean = line.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '').trim();
      if (clean && !/^\[(?:ti|ar|al|by|offset):/i.test(clean)) out.push(clean);
    }
    return out.join('\n');
  }
  // SRT / VTT
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line === 'WEBVTT' || /^\d+$/.test(line)) continue;
    if (/^\d{2}:\d{2}[:.,]\d/.test(line) && line.includes('-->')) continue;
    out.push(line.replace(/<[^>]+>/g, ''));
  }
  return out.join('\n');
}

function extractMarkdown(text) {
  return String(text || '')
    .replace(/^---[\s\S]*?---\r?\n/, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractRtf(text) {
  return String(text || '')
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\'[0-9a-f]{2}/gi, '')
    .replace(/\\[a-z]+-?\d* ?/gi, '')
    .replace(/[{}]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractJson(text) {
  const data = JSON.parse(text);
  // If user imports an existing AI Director storyboard JSON, return it directly!
  if (data && Array.isArray(data.shots) && data.shots.length) {
    return { storyboard: data, text: data.shots.map(s => (s.speaker ? s.speaker + '：' : '') + (s.text || '')).join('\n') };
  }
  if (Array.isArray(data)) {
    return { text: data.map(item => typeof item === 'string' ? item : (item?.text || item?.content || JSON.stringify(item))).join('\n') };
  }
  if (typeof data?.text === 'string') return { text: data.text };
  if (typeof data?.content === 'string') return { text: data.content };
  return { text: JSON.stringify(data, null, 2) };
}

function extractDocument(filename, buf) {
  const lower = String(filename || 'file.txt').toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot) : '.txt';

  if (ext === '.docx') return { format: 'DOCX', text: extractDocx(buf) };
  if (ext === '.epub') return { format: 'EPUB', text: extractEpub(buf) };

  const decoded = decodeSmartText(buf);
  if (ext === '.md' || ext === '.markdown') return { format: 'Markdown', text: extractMarkdown(decoded) };
  if (ext === '.html' || ext === '.htm' || ext === '.xml') return { format: 'HTML/XML', text: extractHtml(decoded) };
  if (ext === '.srt' || ext === '.vtt' || ext === '.ass' || ext === '.ssa' || ext === '.lrc') {
    return { format: ext.slice(1).toUpperCase(), text: extractSubtitle(decoded, ext) };
  }
  if (ext === '.rtf') return { format: 'RTF', text: extractRtf(decoded) };
  if (ext === '.json') {
    try { return { format: 'JSON', ...extractJson(decoded) }; }
    catch { return { format: 'JSON(纯文本)', text: decoded.trim() }; }
  }
  if (ext === '.csv' || ext === '.tsv') {
    const sep = ext === '.tsv' ? '\t' : ',';
    const lines = decoded.split(/\r?\n/).filter(Boolean).map(r => r.split(sep).map(c => c.replace(/^"|"$/g, '').trim()).filter(Boolean).join('：'));
    return { format: ext.slice(1).toUpperCase(), text: lines.join('\n') };
  }
  return { format: ext.slice(1).toUpperCase() || 'TXT', text: decoded.replace(/\r\n/g, '\n').trim() };
}

module.exports = { extractDocument, decodeSmartText, readZipEntries };
