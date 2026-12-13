'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_ENTRIES = 200;
const MAX_TEXT = 65536;
const ID = /^[a-zA-Z0-9_-]{1,48}$/;
const scopes = new Set(['global', 'zh', 'en']);
const templates = [
  ['主角', '主绝', 'zh'], ['行长', '航掌', 'zh'], ['重逢', '虫逢', 'zh'],
  ['API', 'A P I', 'en'], ['GPU', 'G P U', 'en'], ['SQL', 'S Q L', 'en']
].map(([pattern, replacement, scope]) => ({
  pattern, replacement, scope, isRegex: false, wholeWord: scope === 'en', enabled: true, note: ''
}));

// Regex subset: character atoms, anchors, and at most one bounded repeat.
// Excluding groups, backreferences and alternation bounds backtracking per match position.
function safeRegex(pattern) {
  if (!pattern || pattern.length > 96) return null;
  const atom = /(?:\\[dDsSwWbB.*+?^$()[\]{}|\\/-]|\[(?:\\[dDsSwW\]\\-]|[^\[\\\]])+\]|[^\\[\]()*+?{}|])/uy;
  const repeat = /\{(\d{1,2})(?:,(\d{1,2}))?\}/y;
  let position = 0;
  let repeated = false;
  while (position < pattern.length) {
    atom.lastIndex = position;
    if (!atom.exec(pattern)) return null;
    position = atom.lastIndex;
    if (pattern[position] === '?' || pattern[position] === '{') {
      if (repeated) return null;
      repeated = true;
      if (pattern[position] === '?') position++;
      else {
        repeat.lastIndex = position;
        const size = repeat.exec(pattern);
        if (!size || +(size[2] ?? size[1]) > 32) return null;
        position = repeat.lastIndex;
      }
    }
  }
  try {
    const regex = new RegExp(pattern, 'gu');
    if (regex.test('')) return null;
    return regex;
  } catch {
    return null;
  }
}

function applyLexicon(text, entries) {
  if (typeof text !== 'string' || text.length > MAX_TEXT) return text;
  const rules = (entries || []).slice(0, MAX_ENTRIES).flatMap(entry => {
    if (!entry?.enabled || typeof entry.pattern !== 'string' || !entry.pattern ||
        entry.pattern.length > 96 || typeof entry.replacement !== 'string' || entry.replacement.length > 160) return [];
    const regex = entry.isRegex ? safeRegex(entry.pattern) :
      new RegExp(entry.pattern.replace(/[.*+?^$\x7b\x7d()[\]\\|]/g, '\\$&'), 'gu');
    return regex ? [{ entry, regex }] : [];
  });
  // Match the original string once. Earlier dictionary entries win overlaps.
  const hits = [];
  for (const { entry, regex } of rules) {
    regex.lastIndex = 0;
    for (const match of text.matchAll(regex)) {
      const value = match[0];
      if (!value || (entry.scope === 'zh' && !/\p{Script=Han}/u.test(value)) ||
          (entry.scope === 'en' && (!/\p{Script=Latin}/u.test(value) || /\p{Script=Han}/u.test(value)))) continue;
      const end = match.index + value.length;
      if (entry.wholeWord) {
        const word = entry.scope === 'en' ? /[\p{Script=Latin}\p{M}\p{N}_]/u : /[\p{L}\p{M}\p{N}_]/u;
        const previous = match.index > 1 && /[\uDC00-\uDFFF]/.test(text[match.index - 1])
          ? text.slice(match.index - 2, match.index) : text[match.index - 1] || '';
        const next = end < text.length ? String.fromCodePoint(text.codePointAt(end)) : '';
        if (word.test(previous) || word.test(next)) continue;
      }
      hits.push({ start: match.index, end, replacement: entry.replacement });
      if (hits.length > MAX_TEXT) return text;
    }
  }
  hits.sort((a, b) => a.start - b.start);
  const parts = [];
  let cursor = 0;
  let length = text.length;
  for (const hit of hits) {
    if (hit.start < cursor) continue;
    length += hit.replacement.length - (hit.end - hit.start);
    if (length > MAX_TEXT) return text;
    parts.push(text.slice(cursor, hit.start), hit.replacement);
    cursor = hit.end;
  }
  return parts.join('') + text.slice(cursor);
}

function invalid(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function validate(entry) {
  const { pattern, replacement, scope = 'global', isRegex = false, wholeWord = false, enabled = true, note = '' } = entry || {};
  if (typeof pattern !== 'string' || !pattern.trim() || pattern.length > 96 ||
      typeof replacement !== 'string' || !replacement.trim() || replacement.length > 160 ||
      !scopes.has(scope) || typeof isRegex !== 'boolean' || typeof wholeWord !== 'boolean' ||
      typeof enabled !== 'boolean' || typeof note !== 'string' || note.length > 240) {
    throw invalid('词条格式无效，请检查原词、朗读文本和范围。');
  }
  if (isRegex && !safeRegex(pattern)) throw invalid('正则只支持字符类、锚点和一次有界重复（上限 32）。');
  const id = entry.id === undefined ? randomUUID() : entry.id;
  if (typeof id !== 'string' || !ID.test(id)) throw invalid('词条编号无效。');
  return { id, pattern, replacement, scope, isRegex, wholeWord, enabled, note };
}

function createLexicon(dataRoot) {
  const file = path.join(dataRoot, 'lexicon.json');
  function list() {
    try {
      const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(entries)) throw new Error('发音词典格式无效');
      return entries.slice(0, MAX_ENTRIES);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  function save(entries) {
    if (entries.length > MAX_ENTRIES || new Set(entries.map(entry => entry.id)).size !== entries.length) {
      throw invalid('最多保存 200 个词条，词条编号不能重复。');
    }
    fs.mkdirSync(dataRoot, { recursive: true });
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(entries, null, 2) + '\n');
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    return entries;
  }
  return {
    list,
    add: entry => save([...list(), validate(entry)]),
    replace: entries => {
      if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) throw invalid('请输入包含最多 200 条词条的 JSON 数组。');
      return save(entries.map(validate));
    },
    addTemplates: () => {
      const current = list();
      const additions = templates.filter(template => !current.some(entry => entry.pattern === template.pattern));
      return save([...current, ...additions.map(validate)]);
    },
    update: (id, patch) => {
      const current = list();
      const index = current.findIndex(entry => entry.id === id);
      if (index < 0) throw invalid('找不到该词条。', 404);
      current[index] = validate({ ...current[index], ...patch, id });
      return save(current);
    },
    remove: id => {
      const current = list();
      const next = current.filter(entry => entry.id !== id);
      if (next.length === current.length) throw invalid('找不到该词条。', 404);
      return save(next);
    }
  };
}

module.exports = { validate, applyLexicon, createLexicon, MAX_TEXT };
