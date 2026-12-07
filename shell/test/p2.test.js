'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const chapter = require('../../src/ui/chapter');
const audioTool = require('../../src/ui/audio');
const { extractJsonObject } = require('../chapter-ai');
const { start: startServer } = require('../server');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('dialogue parser recognizes extended speech verbs and foreign middle-dot names', () => {
  const source = [
    '安娜·卡列尼娜叹道：“风雪太大了。”',
    '“别担心。”陈墨冷笑道。',
    '林夏追问道：“你确定？”',
    '“确定。”她笑着说。'
  ].join('\n');
  const result = chapter.readDocument(source, 'novel');
  const byId = new Map(result.roles.map(r => [r.id, r.name]));
  const quotes = result.segments.filter(s => s.speakerId !== 'narrator')
    .map(s => [s.text, byId.get(s.speakerId) || null]);
  assert.deepEqual(quotes, [
    ['风雪太大了。', '安娜·卡列尼娜'],
    ['别担心。', '陈墨'],
    ['你确定？', '林夏'],
    ['确定。', null]
  ]);
});

test('per-segment delivery instructions combine cleanly with role baseline instructions', () => {
  const spec = {
    pauseMs: 500,
    roles: [
      { id: 'narrator', name: '旁白', voiceId: '', instruction: '' },
      { id: 'hero', name: '林夏', voiceId: 'v-hero', instruction: '清亮女声' }
    ],
    segments: [
      { speakerId: 'narrator', text: '雨停了。', instruction: '放慢语速' },
      { speakerId: 'hero', text: '快走！', instruction: '压低声音，焦急' },
      { speakerId: 'hero', text: '安全了。' }
    ]
  };
  const pieces = chapter.prepare(spec);
  assert.equal(pieces[0].instruction, '放慢语速');
  assert.equal(pieces[1].instruction, '清亮女声；压低声音，焦急');
  assert.equal(pieces[2].instruction, '清亮女声');
});

test('extractJsonObject handles <think> blocks, prose wrappers, and markdown fences', () => {
  const raw = '<think>\n分析上下文，第1句是林夏说的。\n</think>\n这是结果：\n```json\n{"roles":[],"marks":[{"index":1,"speakerId":"role-1","instruction":"轻声"}]}\n```\n希望有帮助。';
  assert.deepEqual(extractJsonObject(raw), {
    roles: [],
    marks: [{ index: 1, speakerId: 'role-1', instruction: '轻声' }]
  });
});

test('AI suggest tolerates <think> output, skips invalid marks, and preserves per-line instructions', { timeout: 10000 }, async t => {
  const dataRoot = makeTempDir('voicetrack-p2-ai-');
  const desktopToken = 'desktop-p2-ai-token-0000000000';
  const upstream = http.createServer(async (req, res) => {
    if (req.url === '/v1/voices') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([{ id: 'voicetrack-young-woman', saved: true }]));
    }
    req.resume();
    const content = '<think>thinking...</think>\n```json\n' + JSON.stringify({
      roles: [
        { id: 'ai-1', name: '林岚', voiceId: 'voicetrack-young-woman' },
        { id: 'bad-id!', name: '非法角色', voiceId: 'nonexistent-voice' }
      ],
      marks: [
        { index: 0, speakerId: 'ai-1' }, // already confirmed narrator -> should be skipped in lenient mode
        { index: 1, speakerId: 'ai-1', instruction: '焦急，压低声音' }
      ]
    }) + '\n```';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({
      id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'r1',
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }]
    }) + '\n\n');
    res.write('data: ' + JSON.stringify({
      id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'r1',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
    }) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));

  const { server, port } = await startServer({
    port: 32510,
    srvPort: upstream.address().port,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    desktopToken,
    backend: { getPaths: () => ({ dataRoot, srvPort: upstream.address().port }) },
    secureStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() }
  });
  t.after(async () => {
    for (const s of [server, upstream]) {
      s.closeAllConnections();
      if (s.listening) await new Promise(resolve => s.close(resolve));
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const headers = { 'X-VoiceTrack-Desktop': desktopToken, 'Content-Type': 'application/json' };
  const base = 'http://127.0.0.1:' + port + '/api/v1/chapter-ai';
  await fetch(base + '/settings', {
    method: 'PUT', headers,
    body: JSON.stringify({ baseURL: 'http://127.0.0.1:' + upstream.address().port + '/v1', model: 'r1', apiKey: '' })
  });

  const suggestRes = await fetch(base + '/suggest', {
    method: 'POST', headers,
    body: JSON.stringify({
      title: '测试', pauseMs: 500,
      roles: [{ id: 'narrator', name: '旁白', voiceId: '', instruction: '' }],
      segments: [
        { text: '门开了。', speakerId: 'narrator' },
        { text: '快进来！', speakerId: null }
      ]
    })
  });
  assert.equal(suggestRes.status, 200);
  const plan = await suggestRes.json();
  assert.equal(plan.roles.length, 1);
  assert.equal(plan.roles[0].name, '林岚');
  assert.deepEqual(plan.marks, [{ index: 1, speakerId: 'ai-1', instruction: '焦急，压低声音' }]);
  assert.equal(plan.skipped, 2);
});

test('desktop can delete chapter projects and permanently delete voice files safely', { timeout: 5000 }, async t => {
  const dataRoot = makeTempDir('voicetrack-p2-del-');
  const voicesDir = path.join(dataRoot, 'voices');
  fs.mkdirSync(voicesDir, { recursive: true });
  const voiceFile = path.join(voicesDir, 'custom_voice.breeze');
  fs.writeFileSync(voiceFile, 'breeze-data');

  let deletedUpstream = '';
  const upstream = http.createServer((req, res) => {
    if (req.method === 'DELETE' && req.url.startsWith('/v1/voices/')) {
      deletedUpstream = req.url;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));

  const desktopToken = 'desktop-p2-del-token-0000000000';
  const { server, port } = await startServer({
    port: 32540,
    srvPort: upstream.address().port,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    desktopToken,
    backend: {
      getPaths: () => ({ dataRoot, voicesDir, srvPort: upstream.address().port, modelPath: 'demo.gguf' }),
      status: () => ({ modelPresent: true, serverReady: true, downloading: false })
    }
  });
  t.after(async () => {
    for (const s of [server, upstream]) {
      s.closeAllConnections();
      if (s.listening) await new Promise(resolve => s.close(resolve));
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const headers = { 'X-VoiceTrack-Desktop': desktopToken, 'Content-Type': 'application/json' };
  const base = 'http://127.0.0.1:' + port;

  // Create and delete a draft chapter project
  const created = await (await fetch(base + '/api/v1/jobs', {
    method: 'POST', headers,
    body: JSON.stringify({
      title: '待删草稿', draft: true, pauseMs: 500,
      roles: [{ id: 'narrator', name: '旁白', voiceId: '', instruction: '' }],
      segments: [{ speakerId: 'narrator', text: '测试内容。' }]
    })
  })).json();
  assert.ok(fs.existsSync(path.join(dataRoot, 'chapter-jobs', created.id)));

  const delJob = await fetch(base + '/api/v1/jobs/' + created.id, { method: 'DELETE', headers });
  assert.equal(delJob.status, 200);
  assert.equal(fs.existsSync(path.join(dataRoot, 'chapter-jobs', created.id)), false);
  assert.equal((await fetch(base + '/api/v1/jobs/' + created.id, { headers })).status, 404);

  // Reject traversal voice IDs
  const badVoice = await fetch(base + '/local/voices/..%2Fsecret', { method: 'DELETE', headers });
  assert.equal(badVoice.status, 400);

  // Permanently delete a valid voice
  const delVoice = await fetch(base + '/local/voices/custom_voice', { method: 'DELETE', headers });
  assert.equal(delVoice.status, 200);
  const delBody = await delVoice.json();
  assert.equal(delBody.ok, true);
  assert.equal(delBody.removedFile, true);
  assert.equal(deletedUpstream, '/v1/voices/custom_voice');
  assert.equal(fs.existsSync(voiceFile), false);
});

test('BreezeAudio.buildZip round-trips .btv voice packs with zipEntries and readEntry', async () => {
  const meta = JSON.stringify({ name: '旁白音色', ref_text: '这是一段中文参考文本。', audio: 'ref.wav' });
  const wavBytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4, 5, 6, 7, 8]);
  const blob = audioTool.buildZip([
    { name: 'voice.json', data: new TextEncoder().encode(meta) },
    { name: 'ref.wav', data: wavBytes }
  ]);
  const ab = await blob.arrayBuffer();
  const entries = await audioTool.zipEntries(ab);
  assert.deepEqual(entries.map(e => e.name), ['voice.json', 'ref.wav']);
  const decodedMeta = new TextDecoder().decode(await audioTool.readEntry(ab, entries[0]));
  assert.deepEqual(JSON.parse(decodedMeta), JSON.parse(meta));
  const decodedWav = await audioTool.readEntry(ab, entries[1]);
  assert.deepEqual(decodedWav, wavBytes);
});
