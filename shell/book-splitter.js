'use strict';

const path = require('node:path');
const { json, readBody } = require('./routes/http-utils');

const MAX_BOOK_BYTES = 15 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 24 * 1024 * 1024;
const MAX_CHAPTERS = 200;
const MAX_CHAPTER_CHARS = 100000; // Match the chapter workbench's input limit.
const MAX_BOOK_CHARS = 6000000;
const FORMATS = new Map([['.txt', 'TXT'], ['.md', 'Markdown'], ['.markdown', 'Markdown'],
  ['.docx', 'DOCX'], ['.epub', 'EPUB']]);
const RULES = new Set(['auto', 'zh', 'en', 'md', 'prefix', 'single']);

class BookError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

const titleOf = value => value.replace(/\s+/gu, ' ').trim().slice(0, 100).toWellFormed();
const basename = filename => titleOf(filename.slice(0, filename.lastIndexOf('.'))) || '未命名文稿';
const normalText = text => String(text || '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n').trim();
const hanNumbers = '[〇零一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟0-9０-９]{1,18}';
const zhHeading = new RegExp('^(?:第[ \\t　]*' + hanNumbers + '[ \\t　]*[章节回卷集]|卷[ \\t　]*' +
  hanNumbers + '|序章|序言|前言|引子|楔子|终章|尾声|后记|番外)(?:$|[：:、.．—–-]|[ \\t　]+)', 'u');
const enHeading = /^(?:chapter[ \t]+(?:\d{1,6}|[IVXLCDM]{1,16}|one|two|three|four|five|six|seven|eight|nine|ten)|prologue|epilogue|preface)(?:$|[ \t:.—–-])/iu;
const markdownHeading = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/u;

function normalizeOptions(rule = 'auto', prefix) {
  if (!RULES.has(rule) || (rule !== 'prefix' && prefix !== undefined)) {
    throw new BookError('拆章规则无效。', 400);
  }
  if (rule === 'prefix' && (typeof prefix !== 'string' || !prefix.trim() ||
      prefix.trim().length > 40 || /[\u0000-\u001f\u007f]/u.test(prefix))) {
    throw new BookError('自定义标题前缀需要 1–40 个字，不能换行。', 400);
  }
  return { rule, prefix: prefix?.trim() };
}

function filenameFormat(filename) {
  if (typeof filename !== 'string' || !filename.trim() || filename.length > 255 ||
      /[<>:"/\\|?*\u0000-\u001f\u007f]/u.test(filename)) throw new BookError('文件名无效。', 400);
  const ext = path.extname(filename).toLowerCase();
  if (!FORMATS.has(ext)) throw new BookError('只支持 EPUB、DOCX、TXT 和 Markdown 文档。', 415);
  return ext;
}

function collect() {
  const chapters = [];
  let chars = 0;
  return {
    chapters,
    add(rawTitle, source) {
      const text = normalText(source);
      if (!text) return;
      const title = titleOf(rawTitle) || ('第 ' + (chapters.length + 1) + ' 章');
      if (chapters.length >= MAX_CHAPTERS) throw new BookError('整本书最多拆出 200 章，请分册导入。');
      if (text.length > MAX_CHAPTER_CHARS) throw new BookError('「' + title + '」超过单章 10 万字，请调整拆章规则。');
      chars += text.length;
      if (chars > MAX_BOOK_CHARS) throw new BookError('正文超过 600 万字，请分册导入。');
      chapters.push({ title, text });
    }
  };
}

function markdownLines(text) {
  const clean = text.replace(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/u, '');
  let fence;
  return clean.split('\n').filter(line => {
    const marker = /^ {0,3}(?:\x60{3,}|~{3,})/u.exec(line)?.[0].trim();
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length && /^ {0,3}(?:\x60{3,}|~{3,})[ \t]*$/u.test(line)) fence = null;
      return false;
    }
    if (marker) { fence = marker; return false; }
    return true;
  });
}

function splitText(source, name, { rule, prefix }, add, markdown, extractDocument) {
  const text = normalText(source);
  if (!text) return;
  if (text.length > MAX_BOOK_CHARS) throw new BookError('正文超过 600 万字，请分册导入。');
  const cleanBody = body => markdown ? extractDocument('chapter.md', Buffer.from(body)).text : body;
  if (rule === 'single') { add(name, cleanBody(text)); return; }
  const lines = markdown ? markdownLines(text) : text.split('\n');
  // Prefer H2 for chapter sections; fall back to H1 or H3 for books without H2.
  const levels = new Set(lines.map(line => markdownHeading.exec(line)?.[1].length).filter(Boolean));
  const level = levels.has(2) ? 2 : Math.min(...levels);
  if (markdown && level > 1 && (rule === 'auto' || rule === 'md')) {
    const first = lines.findIndex(line => line.trim());
    if (first >= 0 && markdownHeading.exec(lines[first])?.[1] === '#') lines.splice(first, 1);
  }
  function heading(line) {
    const trimmed = line.trim();
    if (trimmed.length > 160 || !trimmed) return '';
    if (rule === 'prefix') return trimmed.startsWith(prefix) ? trimmed : '';
    const md = markdownHeading.exec(line);
    if ((rule === 'md' || rule === 'auto') && md && md[1].length === level) return md[2].trim();
    const plain = md?.[2].trim() || trimmed;
    if ((rule === 'zh' || rule === 'auto') && zhHeading.test(plain)) return plain;
    if ((rule === 'en' || rule === 'auto') && enHeading.test(plain)) return plain;
    return '';
  }
  let current = '';
  let body = [];
  let hasText = false;
  for (const line of lines) {
    const next = heading(line);
    if (!next) {
      body.push(line);
      if (line.trim()) hasText = true;
      continue;
    }
    if (hasText) add(current || '前言', cleanBody(body.join('\n')));
    current = !hasText && current ? titleOf(current + ' · ' + next) : next;
    hasText = false;
    body = [];
  }
  if (hasText) add(current || name, cleanBody(body.join('\n')));
}

function xmlText(value) {
  const entities = new Map([['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['amp', '&']]);
  return value.replace(/&(#(?:x[0-9a-f]+|\d+)|lt|gt|quot|apos|amp);/giu, (match, name) => {
    if (name[0] !== '#') return entities.get(name.toLowerCase()) ?? match;
    const hexadecimal = name[1]?.toLowerCase() === 'x';
    const code = Number.parseInt(name.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    return code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match;
  });
}

function xmlTags(text, tag) {
  const clean = text.replace(/<!--[\s\S]*?-->/gu, '');
  const matcher = new RegExp('<(?:[\\w.-]+:)?' + tag + '(?=[\\s/>])((?:[^\\x22\\x27>]|"[^"]*"|\\x27[^\\x27]*\\x27)*)>', 'giu');
  return [...clean.matchAll(matcher)].map(([, attributes]) => {
    const values = new Map();
    for (const [, name, quoted, single] of attributes.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
      values.set(name, xmlText(quoted ?? single));
    }
    return values;
  });
}

function resolveEntry(from, href) {
  if (typeof href !== 'string') return null;
  const clean = href.split(/[?#]/u, 1)[0];
  if (!clean) return null;
  let decoded;
  try { decoded = decodeURIComponent(clean); } catch { return null; }
  if (/^\/|[\\:\u0000-\u001f\u007f]/u.test(decoded)) return null;
  const target = path.posix.normalize((from ? path.posix.dirname(from) + '/' : '') + decoded);
  return target === '.' || target === '..' || target.startsWith('../') ? null : target;
}

const isEpubPage = name => /\.(?:xhtml|html?|xml)$/iu.test(name);
const natural = new Intl.Collator('en', { numeric: true });
function epubItems(data, parser) {
  const meta = parser.readZipEntries(data, {
    select: name => name === 'META-INF/container.xml' || /\.opf$/iu.test(name), maxBytes: 2 * 1024 * 1024
  });
  const container = meta.get('META-INF/container.xml');
  const roots = container ? xmlTags(parser.decodeSmartText(container), 'rootfile') : [];
  const rootPaths = roots.map(root => resolveEntry('', root.get('full-path'))).filter(name => name && meta.has(name));
  const opfPath = rootPaths[0] || [...meta.keys()].find(name => /\.opf$/iu.test(name));
  const byManifestId = new Map();
  if (opfPath) {
    const opf = parser.decodeSmartText(meta.get(opfPath));
    for (const item of xmlTags(opf, 'item')) {
      const href = resolveEntry(opfPath, item.get('href'));
      const id = item.get('id');
      const props = (item.get('properties') || '').split(/\s+/u);
      if (id && href && isEpubPage(href) && !props.includes('nav')) byManifestId.set(id, href);
    }
    const ordered = [...new Set(xmlTags(opf, 'itemref').filter(item => item.get('linear') !== 'no')
      .map(item => byManifestId.get(item.get('idref'))).filter(Boolean))];
    if (ordered.length) {
      const selected = new Set(ordered);
      const entries = parser.readZipEntries(data, { select: name => selected.has(name), maxBytes: MAX_EXPANDED_BYTES });
      if (ordered.some(name => !entries.has(name))) throw new BookError('EPUB 缺少书目中标记的正文章节。');
      return ordered.map(name => [name, entries.get(name)]);
    }
  }
  const entries = parser.readZipEntries(data, {
    select: name => /\.(?:xhtml|html?)$/iu.test(name) && !/(?:^|\/)(?:nav|toc)\./iu.test(name),
    maxBytes: MAX_EXPANDED_BYTES
  });
  return [...entries].sort(([a], [b]) => natural.compare(a, b));
}

function epubSection(page, parser) {
  const source = parser.decodeSmartText(page);
  const head = source.match(/<(?:[\w.-]+:)?title\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?title\s*>/iu)?.[1];
  const markup = source.replace(/<(?:[\w.-]+:)?head\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?head\s*>/giu, '');
  const heading = markup.match(/<(?:[\w.-]+:)?h([1-6])\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?h\1\s*>/iu)?.[2];
  const cleanMarkup = text => {
    // The shared reader knows HTML documents, including text entities and whitespace.
    const normal = text.replace(/(<\/?)[\w.-]+:/g, '$1');
    return parser.extractDocument('section.html', Buffer.from(normal)).text;
  };
  const title = titleOf(heading ? cleanMarkup(heading) : head ? cleanMarkup(head) : '');
  const text = cleanMarkup(markup);
  const lines = text.split('\n');
  // Strip only a real opening chapter heading, never "title" inside body text.
  if (heading && title && titleOf(lines[0]) === title) lines.shift();
  return { title, text: lines.join('\n').trim() };
}

function splitBook({ filename, data, rule = 'auto', prefix, parser }) {
  const ext = filenameFormat(filename);
  const options = normalizeOptions(rule, prefix);
  if (!Buffer.isBuffer(data) || !data.length) throw new BookError('文件内容为空。', 400);
  if (data.length > MAX_BOOK_BYTES) throw new BookError('单本文档不能超过 15 MiB。', 413);
  const { add, chapters } = collect();
  if (ext === '.epub') {
    const entries = epubItems(data, parser);
    const parts = entries.map(([, bytes]) => epubSection(bytes, parser));
    if (options.rule === 'single') {
      add(basename(filename), parts.map(({ title, text }) => [title, text].filter(Boolean).join('\n')).join('\n\n'));
    } else if (options.rule !== 'auto') {
      const all = parts.map(({ title, text }) => [title, text].filter(Boolean).join('\n')).join('\n\n');
      splitText(all, basename(filename), options, add, false, parser.extractDocument);
    } else {
      for (const [index, section] of parts.entries()) add(section.title || '第 ' + (index + 1) + ' 章', section.text);
    }
  } else {
    const markdown = ext === '.md' || ext === '.markdown';
    const text = ext === '.docx' ? parser.extractDocument(filename, data).text : parser.decodeSmartText(data);
    splitText(text, basename(filename), options, add, markdown, parser.extractDocument);
  }
  if (!chapters.length) throw new BookError('没有找到可配音的章节正文。');
  return { chapters, format: FORMATS.get(ext) };
}

function createSplitRoute({ repoPluginsDir }) {
  let parsing = false;
  return async (req, res, url) => {
    if (req.method !== 'POST') return json(res, { error: '请使用 POST 上传文档。' }, 405);
    if (parsing) return json(res, { error: '正在拆分另一本文档，请稍候。' }, 409);
    try {
      const query = url.searchParams;
      const keys = [...query.keys()];
      if (new Set(keys).size !== keys.length || keys.some(key => !['filename', 'rule', 'prefix'].includes(key))) {
        throw new BookError('拆章参数无效。', 400);
      }
      const filename = query.get('filename');
      const rule = query.get('rule') ?? 'auto';
      const prefix = query.get('prefix') ?? undefined;
      filenameFormat(filename);
      normalizeOptions(rule, prefix);
      if (req.headers['content-type']?.toLowerCase() !== 'application/octet-stream') {
        throw new BookError('请上传文档原始数据。', 415);
      }
      if (Number(req.headers['content-length']) > MAX_BOOK_BYTES) throw new BookError('单本文档不能超过 15 MiB。', 413);
      parsing = true;
      try {
        const data = await readBody(req, MAX_BOOK_BYTES);
        if (res.destroyed) return;
        const parser = require(path.resolve(repoPluginsDir, 'ai-director', 'extractor.js'));
        return json(res, splitBook({ filename, data, rule, prefix, parser }));
      } finally { parsing = false; }
    } catch (error) {
      if (res.destroyed) return;
      const message = error instanceof BookError ? error.message :
        error.status === 413 ? '单本文档不能超过 15 MiB。' : '无法解析文档，请检查格式和解压后的体积。';
      return json(res, { error: message }, error.status || 400);
    }
  };
}

module.exports = { createSplitRoute, splitBook };
