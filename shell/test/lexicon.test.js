'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { applyLexicon, createLexicon } = require('../lexicon');
const { start } = require('../server');

const entry = (pattern, replacement, more) => ({ pattern, replacement, enabled: true, ...more });

test('dictionary applies literal, scoped and bounded regex rules without chaining', () => {
  const entries = [
    entry('主角', '主绝', { scope: 'zh' }),
    entry('API', 'A P I', { scope: 'en', wholeWord: true }),
    entry('A P I', 'do not cascade'),
    entry('第[1-9]{1,2}集', '本集', { isRegex: true }),
    entry('.', '$&'),
    entry('末尾', '停用', { enabled: false })
  ];
  const original = '主角调用API与APIs.第12集末尾';
  assert.equal(applyLexicon(original, entries), '主绝调用A P I与APIs$&本集末尾');
  assert.equal(original, '主角调用API与APIs.第12集末尾');
});

test('unsafe or malformed regular expressions are skipped on read and rejected on write', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-lex-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dictionary = createLexicon(root);
  const text = 'a'.repeat(50000) + '!';
  for (const pattern of ['(a+)+$', 'a?a?a?a?x', 'a{1,33}', '[z-a]', '(x)\\1', 'a|aa', 'a*']) {
    const rule = entry(pattern, 'unsafe', { isRegex: true });
    assert.equal(applyLexicon(text, [rule]), text, pattern);
    assert.throws(() => dictionary.add(rule), { status: 400 });
  }
});

test('dictionary persists CRUD and imports templates only on request', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-lex-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dictionary = createLexicon(root);
  assert.deepEqual(dictionary.list(), []);
  assert.deepEqual(dictionary.addTemplates(), dictionary.addTemplates());
  const [added] = dictionary.replace([entry('行长', '航掌')]);
  dictionary.update(added.id, { enabled: false });
  assert.equal(createLexicon(root).list()[0].enabled, false);
  assert.deepEqual(dictionary.remove(added.id), []);
});

test('desktop dictionary requires auth and inference receives only the spoken text', async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-lex-http-'));
  const desktopToken = 'lexicon-test-token';
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const form = await new Response(Buffer.concat(chunks), { headers: req.headers }).formData();
    res.end(JSON.stringify({
      text: form.get('text'), refText: form.get('ref_text'), audio: await form.get('ref_audio').text()
    }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const { server, port } = await start({
    port: 32293, srvPort: upstream.address().port, desktopToken,
    backend: { getPaths: () => ({ dataRoot }) }
  });
  t.after(async () => {
    for (const instance of [server, upstream]) {
      instance.closeAllConnections();
      await new Promise(resolve => instance.close(resolve));
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + port;
  const headers = { 'X-VoiceTrack-Desktop': desktopToken, 'Content-Type': 'application/json' };
  assert.equal((await fetch(base + '/local/lexicon')).status, 403);
  const added = await fetch(base + '/local/lexicon', {
    method: 'POST', headers, body: JSON.stringify(entry('重逢', '虫逢'))
  });
  assert.equal(added.status, 201, await added.text());
  const preview = await fetch(base + '/local/lexicon/preview', {
    method: 'POST', headers, body: JSON.stringify({ text: '终于重逢' })
  });
  assert.deepEqual(await preview.json(), { original: '终于重逢', spoken: '终于虫逢' });
  const form = new FormData();
  form.set('text', '终于重逢');
  form.set('ref_text', '重逢');
  form.set('ref_audio', new Blob(['wav']), 'ref.wav');
  const speech = await fetch(base + '/api/speech', { method: 'POST', body: form });
  assert.deepEqual(await speech.json(), { text: '终于虫逢', refText: '重逢', audio: 'wav' });
});
