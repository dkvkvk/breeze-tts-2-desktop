'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { start } = require('../server');
const { wavFromPcm } = require('../audio-export');
const { createOutputsStore } = require('../outputs');
const { parseSrt, cueAt } = require('../../src/ui/outputs-player');
const { zipEntries, readEntry } = require('../../src/ui/audio');

test('SRT cues preserve user text and synchronize at sub-second boundaries', () => {
  const cues = parseSrt('\uFEFF1\r\n00:00:00,125 --> 00:00:01,100\r\n<原始台词>\r\n第 2 行\r\n\r\n' +
    '2\n00:00:01.250 --> 00:00:02.375\n终');
  assert.equal(cues[0].text, '<原始台词>\n第 2 行');
  assert.equal(cueAt(cues, 0.125), 0);
  assert.equal(cueAt(cues, 1.1), -1);
  assert.equal(cueAt(cues, 2.37), 1);
  assert.equal(cueAt(cues, 2.375), -1);
});

test('playback and batch reads only inspect the selected assets, without narrowing later writes', t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-out-selection-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const store = createOutputsStore({ dataRoot });
  const audioBuffer = wavFromPcm(Buffer.alloc(48));
  const first = store.save({ title: '第一', audioBuffer, srtText: '第一句' });
  const second = store.save({ title: '第二', audioBuffer });
  const other = store.save({ title: '其余', audioBuffer, srtText: '其余字幕' });
  const stat = t.mock.method(fs, 'lstatSync');
  const checked = name => stat.mock.calls.some(call => call.arguments[0] === path.join(store.dir, name));

  assert.equal(store.resolveAudio(first.id).item.title, '第一');
  assert.equal(store.resolveSrt(first.id).item.title, '第一');
  assert.equal(checked(first.audioFile), true);
  assert.equal(checked(first.srtFile), true);
  assert.equal(checked(second.audioFile), false);
  assert.deepEqual(store.batchFiles([second.id, first.id, second.id]).map(entry => entry.name),
    ['01-第二.wav', '02-第一.wav', '02-第一.srt']);
  assert.equal(checked(other.audioFile), false);
  assert.equal(checked(other.srtFile), false);
  stat.mock.restore();

  store.rename(second.id, '新标题');
  assert.equal(store.resolveAudio(second.id).item.title, '新标题');
  assert.equal(store.list().items.length, 3);
});

test('selected lookups revalidate index membership, filenames and missing assets on every request', t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-out-refresh-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const store = createOutputsStore({ dataRoot });
  const item = store.save({ title: '原始', audioBuffer: wavFromPcm(Buffer.alloc(48)), srtText: '字幕' });
  const index = path.join(store.dir, 'index.json');
  assert.equal(store.resolveAudio(item.id).item.title, '原始');
  assert.ok(store.resolveSrt(item.id));
  fs.writeFileSync(index, '[]');
  assert.equal(store.resolveAudio(item.id), null);
  assert.equal(store.resolveSrt(item.id), null);
  assert.throws(() => store.batchFiles([item.id]), { status: 404 });

  fs.writeFileSync(path.join(store.dir, 'another-file.wav'), wavFromPcm(Buffer.alloc(48)));
  fs.writeFileSync(path.join(store.dir, 'another-file.srt'), '不同字幕');
  fs.writeFileSync(index, JSON.stringify([{ ...item, audioFile: 'another-file.wav' }]));
  assert.equal(store.resolveAudio(item.id), null);
  assert.equal(store.resolveSrt(item.id), null);
  fs.writeFileSync(index, JSON.stringify([{ ...item, srtFile: 'another-file.srt' }]));
  assert.equal(store.resolveSrt(item.id), null);
  assert.deepEqual(store.batchFiles([item.id]).map(entry => entry.name), ['01-原始.wav']);
  fs.writeFileSync(index, JSON.stringify([item]));
  fs.unlinkSync(path.join(store.dir, item.srtFile));
  assert.equal(store.resolveSrt(item.id), null);
  assert.equal(store.resolveAudio(item.id).item.srtFile, '');
  fs.unlinkSync(path.join(store.dir, item.audioFile));
  assert.equal(store.resolveAudio(item.id), null);
  assert.throws(() => store.batchFiles([item.id]), { status: 404 });
});

test('legacy output metadata loads and corrupt filenames cannot escape the library', t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-out-paths-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const output = createOutputsStore({ dataRoot });
  const item = output.save({ title: '旧成品', audioBuffer: Buffer.from('archive') });
  delete item.tags;
  delete item.favorite;
  fs.writeFileSync(path.join(dataRoot, 'outside.wav'), 'private');
  const malicious = { id: 'bogus-entry', audioFile: '../outside.wav', format: 'wav', srtFile: '../outside.wav' };
  fs.writeFileSync(path.join(output.dir, 'index.json'), JSON.stringify([item, malicious]));
  assert.deepEqual(output.list().items.map(entry => [entry.id, entry.favorite, entry.tags]), [[item.id, false, []]]);
  assert.equal(output.resolveAudio(malicious.id), null);
  assert.throws(() => output.remove(malicious.id));
  assert.equal(fs.readFileSync(path.join(dataRoot, 'outside.wav'), 'utf8'), 'private');
});

test('outputs metadata, ZIP, reveal and waveform validate IDs and authorize filesystem access', async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-out-batch-'));
  const store = createOutputsStore({ dataRoot });
  const pcm = Buffer.alloc(2400 * 2);
  pcm.writeInt16LE(-16000, 0);
  pcm.writeInt16LE(24000, 2);
  const wav = wavFromPcm(pcm);
  const first = store.save({ title: '同名称', audioBuffer: wav, srtText: '字幕原样' });
  const second = store.save({ title: '同名称', audioBuffer: wav });
  const reveals = [];
  const token = 'test-library-authorization';
  const { server, port } = await start({
    port: 32295, desktopToken: token, uiDir: path.resolve(__dirname, '../../src/ui'),
    backend: { getPaths: () => ({ dataRoot }) }, hooks: { revealOutput: file => reveals.push(file) }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + port + '/local/outputs';
  const headers = { 'X-VoiceTrack-Desktop': token, 'Content-Type': 'application/json' };
  const call = (route, method = 'GET', body) =>
    fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const revealPath = '/' + first.id + '/reveal';
  assert.equal((await fetch(base + revealPath, { method: 'POST' })).status, 403);
  assert.equal((await call('/bogus-id/reveal', 'POST')).status, 404);
  assert.equal((await call('/%2e%2e%2foutside/reveal', 'POST')).status, 404);
  assert.equal((await call(revealPath, 'POST')).status, 200);
  assert.deepEqual(reveals, [path.join(store.dir, first.audioFile)]);

  const patch = await call('/' + first.id, 'PATCH', { favorite: true, tags: [' 小说 ', '交付', '小说'] });
  assert.equal(patch.status, 200);
  const stored = createOutputsStore({ dataRoot }).list().items.find(item => item.id === first.id);
  assert.equal(stored.favorite, true);
  assert.deepEqual(stored.tags, ['小说', '交付']);
  assert.equal((await call('/' + first.id, 'PATCH', { favorite: 'true' })).status, 400);

  const peaks = await (await call('/' + first.id + '/waveform')).json();
  assert.equal(peaks.duration, 0.1);
  assert.deepEqual(peaks.peaks[0], [-16000, 24000]);
  assert.equal((await fetch(base + '/zip', { method: 'POST' })).status, 403);
  assert.equal((await call('/zip', 'POST', { ids: ['../outside'] })).status, 400);
  const download = await call('/zip', 'POST', { ids: [first.id, second.id] });
  assert.equal(download.status, 200);
  const archive = await download.arrayBuffer();
  const entries = await zipEntries(archive);
  assert.deepEqual(entries.map(entry => entry.name), ['01-同名称.wav', '01-同名称.srt', '02-同名称.wav']);
  assert.equal(Buffer.from(await readEntry(archive, entries[1])).toString('utf8'), '字幕原样');
  const suffix = await fetch(base + '/' + first.id + '/audio', { headers: { ...headers, Range: 'bytes=-4' } });
  assert.equal(suffix.headers.get('content-range'), 'bytes ' + (wav.length - 4) + '-' + (wav.length - 1) + '/' + wav.length);
});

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
