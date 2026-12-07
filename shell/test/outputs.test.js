'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { start } = require('../server');

test('outputs library archives WAV + SRT, supports Range playback, rename, delete, and desktopToken auth', { timeout: 10000 }, async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-out-test-'));
  const desktopToken = 'outputs-desktop-token-123456';

  const { port, server } = await start({
    port: 32299,
    srvPort: 19999,
    desktopToken,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    backend: {
      getPaths: () => ({ dataRoot, voicesDir: path.join(dataRoot, 'voices') }),
      status: () => ({ modelPresent: true, serverReady: false })
    }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + port;
  const auth = { 'X-VoiceTrack-Desktop': desktopToken, Connection: 'close' };

  // Unauthenticated access rejected
  assert.equal((await fetch(base + '/local/outputs', { headers: { Connection: 'close' } })).status, 403);

  // Initially empty
  const empty = await (await fetch(base + '/local/outputs', { headers: auth })).json();
  assert.equal(empty.items.length, 0);

  // Save a WAV output
  const fakeWav = Buffer.from('RIFF0000WAVEfmt data' + 'A'.repeat(200));
  const metaB64 = Buffer.from(JSON.stringify({
    title: '雨夜书店成品',
    source: 'AI 导演',
    voice: '旁白 / 林默',
    text: '暴雨后的旧书店安静得只剩挂钟滴答作响。',
    durationSec: 12.4,
    format: 'wav'
  }), 'utf8').toString('base64');

  const saveRes = await fetch(base + '/local/outputs', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/octet-stream', 'X-Output-Meta': metaB64 },
    body: fakeWav
  });
  assert.equal(saveRes.status, 201);
  const { item } = await saveRes.json();
  assert.equal(item.title, '雨夜书店成品');
  assert.equal(item.source, 'AI 导演');
  assert.equal(item.bytes, fakeWav.length);

  // Attach SRT
  const srtBody = '1\r\n00:00:00,000 --> 00:00:03,000\r\n暴雨后的旧书店。\r\n';
  const srtPost = await fetch(base + '/local/outputs/' + item.id + '/srt', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'text/plain; charset=utf-8' }, body: srtBody
  });
  assert.equal(srtPost.status, 200);

  // Full audio fetch + HTTP 206 Range fetch + SRT download
  const fullRes = await fetch(base + '/local/outputs/' + item.id + '/audio', { headers: auth });
  assert.equal(fullRes.status, 200);
  assert.equal((await fullRes.arrayBuffer()).byteLength, fakeWav.length);

  const rangeRes = await fetch(base + '/local/outputs/' + item.id + '/audio', {
    headers: { ...auth, Range: 'bytes=0-19' }
  });
  assert.equal(rangeRes.status, 206);
  assert.equal((await rangeRes.arrayBuffer()).byteLength, 20);

  const srtGet = await fetch(base + '/local/outputs/' + item.id + '/srt', { headers: auth });
  assert.equal(srtGet.status, 200);
  assert.match(await srtGet.text(), /暴雨后的旧书店/);

  // Rename
  const renRes = await fetch(base + '/local/outputs/' + item.id, {
    method: 'PATCH',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '最终混音版' })
  });
  assert.equal(renRes.status, 200);
  const listed = await (await fetch(base + '/local/outputs', { headers: auth })).json();
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].title, '最终混音版');
  assert.equal(listed.totalBytes, fakeWav.length);

  // Delete removes both disk files
  const delRes = await fetch(base + '/local/outputs/' + item.id, { method: 'DELETE', headers: auth });
  assert.equal(delRes.status, 200);
  assert.equal(fs.existsSync(path.join(dataRoot, 'outputs', item.audioFile)), false);
  assert.equal(fs.existsSync(path.join(dataRoot, 'outputs', item.id + '.srt')), false);
});
