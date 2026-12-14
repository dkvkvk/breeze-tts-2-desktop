'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { classifyFiles } = require('../../src/ui/dropzone');
const createRoutes = require('../routes/documents');
const { authorize, json } = require('../routes/http-utils');
const { buildZip, encodeWav } = require('../../src/ui/audio');

test('window drop classification preserves supported typed batches and rejects oversized or empty files', () => {
  const mib = 1024 * 1024;
  const doc = { name: '稿件.docx', size: 32 };
  const wav = { name: '试听.WAV', size: 12 * mib };
  const btv = { name: '样本.btv', size: 800 };
  assert.deepEqual(classifyFiles([doc, wav, btv, { name: '空.txt', size: 0 }, { name: '大.btv', size: 11 * mib }]),
    { documents: [doc], audio: [wav, btv], video: [], rejected: 2 });
});

test('large local videos never enter the document upload budget or bypass the batch cap', () => {
  const videos = ['MP4', 'mov', 'WebM'].map(ext => ({ name: '原片.' + ext, size: 4 * 1024 ** 3 }));
  const subtitle = { name: '原片.srt', size: 900 };
  const bad = [{ name: '伪装.mov.exe', size: 5 }, { name: '空.webm', size: 0 }];
  assert.deepEqual(classifyFiles([...videos, subtitle, ...bad]),
    { documents: [subtitle], video: videos, audio: [], rejected: 2 });
  const batch = classifyFiles([subtitle, ...Array(20).fill(videos[0])]);
  assert.equal(batch.video.length, 19);
  assert.equal(batch.rejected, 1);
});

async function serve(t) {
  const route = createRoutes({ repoPluginsDir: path.resolve(__dirname, '../../plugins') });
  const secret = 'synthetic-test-token';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const denied = authorize(req, url.pathname, Buffer.from(secret));
    if (denied) return json(res, { error: denied }, 403);
    return route(req, res, url);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return (name, body, authenticated = true) => fetch('http://127.0.0.1:' + server.address().port +
    '/local/document-import?filename=' + encodeURIComponent(name), {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream',
      ...(authenticated ? { 'X-VoiceTrack-Desktop': secret } : {}) }, body
  });
}

test('desktop-authenticated DOCX and HTML import only exposed readable text', async t => {
  const post = await serve(t);
  const words = new TextEncoder().encode('<w:document><w:p><w:r><w:t>草稿</w:t></w:r></w:p></w:document>');
  const doc = buildZip([{ name: 'word/document.xml', data: words }]);
  assert.equal((await post('稿件.docx', doc, false)).status, 403);
  assert.deepEqual(await (await post('稿件.docx', doc)).json(), { text: '草稿', format: 'DOCX' });
  assert.deepEqual(await (await post('稿件.html', '<p>示例</p><style>ignored{}</style>')).json(),
    { text: '示例', format: 'HTML/XML' });
  assert.equal((await post('不是文稿.wav', 'example')).status, 415);
  assert.equal((await post('正文.txt', Buffer.alloc(10 * 1024 * 1024 + 1))).status, 413);
});

test('voice pack import returns reference audio and text without installing a voice', async t => {
  const post = await serve(t);
  const audio = new Uint8Array(await encodeWav(new Float32Array(240)).arrayBuffer());
  const meta = new TextEncoder().encode(JSON.stringify({ ref_text: '这是一段录音。' }));
  const btv = buildZip([{ name: 'ref.wav', data: audio }, { name: 'voice.json', data: meta }]);
  const response = await post('声音.btv', btv);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-voicetrack-audio-extension'), '.wav');
  assert.equal(Buffer.from(response.headers.get('x-voicetrack-transcript'), 'base64').toString('utf8'), '这是一段录音。');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), audio);
});
