'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { createSplitRoute, splitBook } = require('../book-splitter');
const { authorize, json } = require('../routes/http-utils');
const { buildZip } = require('../../src/ui/audio');
const parser = require('../../plugins/ai-director/extractor');

const parse = (filename, content, settings = {}) => splitBook({
  filename, data: Buffer.isBuffer(content) ? content : Buffer.from(content),
  parser, ...settings
});
const chapter = (title, text) => ({ title, text });
async function zip(files) {
  return Buffer.from(await buildZip(Object.entries(files).map(([name, text]) => ({
    name, data: new TextEncoder().encode(text)
  }))).arrayBuffer());
}

test('UTF-8 Chinese headings and front matter are distinct, but references in prose remain intact', () => {
  assert.deepEqual(parse('雨夜.txt', '\uFEFF雨刚停。\r\n\r\n第一章：旧站\r\n第四章是主角最喜欢的故事。\n下车。\n第 12 回 — 返程\n归来。'), {
    format: 'TXT',
    chapters: [chapter('前言', '雨刚停。'), chapter('第一章：旧站', '第四章是主角最喜欢的故事。\n下车。'),
      chapter('第 12 回 — 返程', '归来。')]
  });
});

test('GB18030 fallback recognizes legacy Chinese headings and narration', () => {
  const gbk = Buffer.from('b5dad2bbd5c20ac4e3bac30ab5dab6fed5c20acaf4d3da', 'hex');
  assert.deepEqual(parse('老稿.txt', gbk).chapters, [chapter('第一章', '你好'), chapter('第二章', '属于')]);
});

test('UTF-16 manuscript recognizes BOM and English Roman/numeric headings', () => {
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Chapter I: Night\nOne voice.\nCHAPTER 2 - Day\nA second voice.', 'utf16le')]);
  assert.deepEqual(parse('book.txt', le, { rule: 'en' }).chapters,
    [chapter('Chapter I: Night', 'One voice.'), chapter('CHAPTER 2 - Day', 'A second voice.')]);
});

test('Markdown ATX headings ignore fenced snippets and keep nested sections in their chapter', () => {
  const markdown = ['---', 'title: Lab Notes', '---', '# The Book', '## C# Basics', 'A **first** line.',
    '### The Example', 'Example text.', '\x60\x60\x60md', '## Not a heading', '\x60\x60\x60',
    '## Next', '[Narration](https://example.invalid/)'].join('\n');
  const result = parse('notes.md', markdown, { rule: 'md' });
  assert.equal(result.format, 'Markdown');
  assert.equal(result.chapters.length, 2);
  assert.equal(result.chapters[0].title, 'C# Basics');
  assert.match(result.chapters[0].text, /A first line.\nThe Example\nExample text\./u);
  assert.doesNotMatch(result.chapters[0].text, /Not a heading/u);
  assert.deepEqual(result.chapters[1], chapter('Next', 'Narration'));
});

test('custom heading prefixes are literal and single mode preserves one input file as one chapter', () => {
  const manuscript = '[场景]+ 第一个\n灯亮了。\n另一句不拆。\n[场景]+ 第二个\n结束。';
  assert.deepEqual(parse('短篇.txt', manuscript, { rule: 'prefix', prefix: '[场景]+' }).chapters,
    [chapter('[场景]+ 第一个', '灯亮了。\n另一句不拆。'), chapter('[场景]+ 第二个', '结束。')]);
  assert.deepEqual(parse('短篇.txt', manuscript, { rule: 'single' }).chapters, [chapter('短篇', manuscript)]);
  assert.throws(() => parse('短篇.txt', manuscript, { rule: 'prefix', prefix: '' }), { status: 400 });
  assert.throws(() => parse('短篇.txt', manuscript, { rule: 'prefix', prefix: '章'.repeat(41) }), { status: 400 });
});

test('DOCX paragraphs are flattened without dependencies or loss of Chinese chapter markers', async () => {
  const body = ['第一章 晨光', '推窗。', '第二章 风讯', '树叶摇曳。']
    .map(line => '<w:p><w:r><w:t>' + line + '</w:t></w:r></w:p>').join('');
  const bytes = await zip({ 'word/document.xml': '<w:document xmlns:w="urn:local-fixture"><w:body>' + body + '</w:body></w:document>' });
  assert.deepEqual(parse('书页.docx', bytes), { format: 'DOCX', chapters: [chapter('第一章 晨光', '推窗。'), chapter('第二章 风讯', '树叶摇曳。')] });
});

test('EPUB follows rootfile, manifest hrefs, and spine order instead of ZIP path order', async () => {
  const files = {
    'META-INF/container.xml': '<container xmlns="urn:local-fixture"><rootfiles><rootfile full-path="OPS/pack/content.opf"/></rootfiles></container>',
    'OPS/pack/content.opf': '<p:package xmlns:p="urn:local-fixture"><p:manifest>' +
      "<p:item id='a' href='../Text/chapter A.xhtml' media-type='application/xhtml+xml'/>" +
      "<p:item id='b' href='../Text/chapter%20B.xhtml#entry' media-type='application/xhtml+xml'/>" +
      "<p:item id='decor' href='../Text/decor.xhtml' media-type='application/xhtml+xml'/>" +
      "</p:manifest><p:spine><p:itemref idref='b'/><p:itemref idref='decor' linear='no'/><p:itemref idref='a'/></p:spine></p:package>",
    'OPS/Text/chapter A.xhtml': '<html><head><title>书名</title></head><body><h1>尾章</h1><p>归来。</p></body></html>',
    'OPS/Text/chapter B.xhtml': '<html><head><title>书名</title></head><body><h2>开章 &amp; 序</h2><p>离开。</p></body></html>',
    'OPS/Text/decor.xhtml': '<html><body><p>附页。</p></body></html>'
  };
  assert.deepEqual(parse('reordered.epub', await zip(files)), {
    format: 'EPUB', chapters: [chapter('开章 & 序', '离开。'), chapter('尾章', '归来。')]
  });
});

test('EPUB without OPF falls back to numeric file order and omits the navigation page', async () => {
  const bytes = await zip({
    'ch10.xhtml': '<h1>后篇</h1><p>十。</p>', 'ch2.xhtml': '<h1>前篇</h1><p>二。</p>', 'toc.xhtml': '<p>目录</p>'
  });
  assert.deepEqual(parse('recovered.epub', bytes).chapters,
    [chapter('前篇', '二。'), chapter('后篇', '十。')]);
});

test('book split rejects empty and oversized files, chapters and chapter counts without truncating', () => {
  assert.throws(() => parse('空.txt', '  \n '), { status: 422 });
  assert.throws(() => parse('空.txt', Buffer.alloc(0)), { status: 400 });
  assert.throws(() => parse('章节长.txt', '第1章：大章\n' + '字'.repeat(100001)), /10 万/u);
  assert.throws(() => parse('超量.txt', Buffer.alloc(15 * 1024 * 1024 + 1)), { status: 413 });
  const source = Array.from({ length: 201 }, (_, i) => 'Chapter ' + (i + 1) + '\nSample.\n').join('\n');
  assert.equal(parse('正常.txt', source.split('Chapter 201')[0]).chapters.length, 200);
  assert.throws(() => parse('章节多.txt', source), /200 章/u);
});

test('book HTTP contract validates method, content type and rule and requires desktop authentication', async t => {
  const split = createSplitRoute({ repoPluginsDir: path.resolve(__dirname, '../../plugins') });
  const token = 'book-suite-desktop-fixture';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const denied = authorize(req, url.pathname, Buffer.from(token));
    if (denied) return json(res, { error: denied }, 403);
    return split(req, res, url);
  });
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/local/book/split?filename=fixture.txt';
  const body = 'Chapter 3\nSynthetic prose.';
  const headers = { 'Content-Type': 'application/octet-stream', 'X-VoiceTrack-Desktop': token };
  assert.equal((await fetch(endpoint, { method: 'POST', body })).status, 403);
  assert.equal((await fetch(endpoint, { headers })).status, 405);
  assert.equal((await fetch(endpoint + '&rule=wat', { method: 'POST', headers, body })).status, 400);
  assert.equal((await fetch(endpoint + '&rule=en&rule=zh', { method: 'POST', headers, body })).status, 400);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' }, body })).status, 415);
  const response = await fetch(endpoint + '&rule=en', { method: 'POST', headers, body });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { format: 'TXT', chapters: [chapter('Chapter 3', 'Synthetic prose.')] });
});
