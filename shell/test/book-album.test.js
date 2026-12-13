'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { createBookAlbum } = require('../book-album');
const { wavFromPcm, pcm24kWav, measureLoudness } = require('../audio-export');
const { zipEntries, readEntry } = require('../../src/ui/audio');
const { authorize, json } = require('../routes/http-utils');

const A = '00000000-0000-0000-0000-000000000001';
const B = '00000000-0000-0000-0000-000000000002';
const token = 'desktop-album-fixture';
const line = '1\n00:00:00,000 --> 00:00:00,800\n本章字幕\n';
const work = { ids: [A, B], mode: 'split', preset: 'audiobook', format: 'wav' };
const lengths = new Map([[A, 30017], [B, 25200]]);

async function fixture(t, options = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'album-test-fixture-'));
  const sources = new Map();
  for (const [id, length] of lengths) {
    const dir = path.join(folder, id);
    fs.mkdirSync(dir);
    const audio = Buffer.alloc(length * 2);
    const gain = id === A ? 0.038 : 0.3;
    for (let i = 0; i < length; i++) audio.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 600 / 24000) * gain * 32767), i * 2);
    const wav = path.join(dir, 'chapter.wav');
    const srt = path.join(dir, 'chapter.srt');
    fs.writeFileSync(wav, wavFromPcm(audio));
    fs.writeFileSync(srt, line);
    sources.set(id, {
      title: id === A ? '第一章/ 返乡' : '第二章\n见面',
      wav: { path: wav, size: fs.statSync(wav).size }, srt: { path: srt, size: fs.statSync(srt).size }
    });
  }
  const renderLock = {};
  const route = createBookAlbum({ renderLock, getChapter: async id => {
    await options.gate?.();
    return sources.get(id);
  } });
  const server = http.createServer((req, res) => {
    const denied = authorize(req, '/local/book/album', Buffer.from(token));
    if (denied) return json(res, { error: denied }, 403);
    return route(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const post = (value = work, { auth = token, type = 'application/json', signal } = {}) =>
    fetch('http://127.0.0.1:' + server.address().port + '/local/book/album', {
      method: 'POST', headers: { 'Content-Type': type, 'X-VoiceTrack-Desktop': auth },
      body: typeof value === 'string' ? value : JSON.stringify(value), signal
    });
  return { post, renderLock, sources };
}

async function unpack(response) {
  assert.equal(response.status, 200, response.ok ? undefined : await response.text());
  assert.equal(response.headers.get('content-type'), 'application/zip');
  const buf = await response.arrayBuffer();
  assert.equal(Number(response.headers.get('content-length')), buf.byteLength);
  const entries = await zipEntries(buf);
  const data = await Promise.all(entries.map(async entry => [entry.name, Buffer.from(await readEntry(buf, entry))]));
  return new Map(data);
}

function reading(wav) {
  const pcm = pcm24kWav(wav);
  return measureLoudness(Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2) / 32768));
}

test('split album keeps request order, sanitizes titles, and normalizes each chapter to the same target', async t => {
  const { post, sources } = await fixture(t);
  const original = fs.readFileSync(sources.get(A).wav.path);
  const entries = await unpack(await post({ ...work, ids: [B, A] }));
  assert.deepEqual([...entries.keys()], ['01_第二章 见面.wav', '01_第二章 见面.srt', '02_第一章_ 返乡.wav', '02_第一章_ 返乡.srt', 'chapters.txt', 'metadata.json']);
  for (const [name, data] of entries.entries()) {
    if (name.endsWith('.wav')) assert.ok(Math.abs(reading(data) + 18) < 0.15, reading(data));
    if (name.endsWith('.srt')) assert.equal(data.toString(), line);
  }
  assert.equal(entries.get('chapters.txt').toString(), '00:00 第二章 见面\n00:01 第一章/ 返乡\n');
  const metadata = JSON.parse(entries.get('metadata.json').toString());
  assert.deepEqual(metadata.chapters.map(chapter => chapter.startSample), [0, lengths.get(B)]);
  assert.ok(metadata.chapters.every(chapter => Math.abs(chapter.measuredLufs + 18) < 0.15 && chapter.truePeakDbtp < -1));
  assert.deepEqual(fs.readFileSync(sources.get(A).wav.path), original);
});

test('merged PCM album writes one continuous audio file and sample-aligned sequential subtitles', async t => {
  const { post } = await fixture(t);
  const entries = await unpack(await post({ ...work, mode: 'merged', preset: 'podcast' }));
  assert.deepEqual([...entries.keys()], ['book.wav', 'book.srt', 'timestamps.txt', 'metadata.json']);
  const pcm = pcm24kWav(entries.get('book.wav'));
  assert.equal(pcm.length, 2 * (lengths.get(A) + lengths.get(B)));
  assert.match(entries.get('book.srt').toString(),
    /^1\n00:00:00,000 --> 00:00:00,800\n本章字幕\n\n2\n00:00:01,251 --> 00:00:02,051\n本章字幕\n$/u);
  assert.equal(entries.get('timestamps.txt').toString(), '00:00 第一章/ 返乡\n00:01 第二章 见面\n');
});

test('merged MP3 is encoded gaplessly across chapter boundary, without timing from concatenated MP3 frames', async t => {
  const { post } = await fixture(t);
  const entries = await unpack(await post({ ...work, mode: 'merged', format: 'mp3' }));
  const bytes = entries.get('book.mp3');
  assert.equal(bytes.toString('ascii', 13, 17), 'Info');
  const frames = bytes.readUInt32BE(21);
  const field = bytes.readUIntBE(50, 3);
  assert.equal(frames * 576 - (field >>> 12) - (field & 4095), lengths.get(A) + lengths.get(B));
  assert.match(entries.get('book.srt').toString(), /00:00:01,251 --> 00:00:02,051/u);
});

test('album route validates bounded payload, distinct IDs, desktop auth and availability', async t => {
  const { post } = await fixture(t);
  assert.equal((await post(work, { auth: 'unknown' })).status, 403);
  assert.equal((await post(work, { type: 'text/plain' })).status, 415);
  assert.equal((await post('x'.repeat(16385))).status, 413);
  assert.equal((await post({ ...work, ids: [A, A] })).status, 400);
  assert.equal((await post({ ...work, ids: ['invalid-format'] })).status, 400);
  assert.equal((await post({ ...work, arbitrary: true })).status, 400);
  assert.equal((await post({ ...work, preset: 'raw' })).status, 400);
  assert.equal((await post({ ...work, ids: ['00000000-0000-0000-0000-000000000003'] })).status, 404);
});

test('album shares the master lock and clears it after a disconnected request', async t => {
  let release;
  const entered = new Promise(resolve => {
    release = {};
    release.entered = resolve;
  });
  const pending = new Promise(resolve => { release.next = resolve; });
  const { post, renderLock } = await fixture(t, { gate: () => { release.entered(); return pending; } });
  const controller = new AbortController();
  const first = assert.rejects(post(work, { signal: controller.signal }), { name: 'AbortError' });
  await entered;
  assert.equal(renderLock.busy, true);
  assert.equal((await post()).status, 409);
  controller.abort();
  await first;
  release.next();
  for (let n = 0; n < 30 && renderLock.busy; n++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(renderLock.busy, false);
  assert.equal((await unpack(await post())).size, 6);
});
