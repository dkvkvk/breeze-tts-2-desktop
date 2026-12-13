'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once, EventEmitter } = require('node:events');
const { createOutputsStore } = require('../outputs');
const { pcm24kWav, wavFromPcm, trimWav } = require('../audio-export');
const createMaster = require('../routes/master');
const createOutputs = require('../routes/outputs');
const { authorize, json } = require('../routes/http-utils');

const token = 'fixture-authorized-desktop';
const audio = wavFromPcm(Buffer.from(Int16Array.from({length: 24000}, () => 12000).buffer));
const srt = '1\n00:00:00,100 --> 00:00:00,300\n门开了。\n\n2\n00:00:00,400 --> 00:00:00,900\n再见！';
const uiDir = path.resolve(__dirname, '../../src/ui');

async function setup(t, WorkerType) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-output-edit-fixture-'));
  const store = createOutputsStore({ dataRoot: root });
  const source = store.save({ title: '离线样片', source: '特定渠道', voice: '样例音色', audioBuffer: audio, srtText: srt });
  const renderLock = {};
  const routes = { measure: createMaster.createMeasure({ renderLock }), outputs: createOutputs({ getOutputs: () => store }),
    master: createMaster({ getOutputs: () => store, uiDir, WorkerType, renderLock }) };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const denied = authorize(req, url.pathname, Buffer.from(token));
    if (denied) return json(res, { error: denied }, 403);
    if (url.pathname === '/local/master/measure') return routes.measure(req, res);
    return (url.pathname === '/local/master' ? routes.master : routes.outputs)(req, res, url);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const request = (route, method = 'GET', body, auth = token) => fetch('http://127.0.0.1:' + server.address().port + route,
    { method, body, headers: { 'X-VoiceTrack-Desktop': auth } });
  const output = '/local/outputs/' + source.id;
  return { request, store, source, output };
}

test('trim clamps and shifts overlapping subtitles, drops out-of-range cues and fades 15 ms boundaries', () => {
  const result = trimWav(audio, 0.2, 0.6, srt + '\n\n3\n00:00:00,700 --> 00:00:00,800\n不在区间内');
  const pcm = pcm24kWav(result.audioBuffer);
  assert.equal(result.durationSec, 0.4);
  assert.equal(pcm.length, 9600 * 2);
  assert.equal(pcm.readInt16LE(0), 0);
  assert.equal(pcm.readInt16LE(360 * 2), 12000);
  assert.ok(pcm.readInt16LE(358 * 2) < 12000);
  assert.equal(pcm.readInt16LE(pcm.length - 2), 0);
  assert.match(result.srtText, /^1\n00:00:00,000 --> 00:00:00,100\n门开了。\n\n2\n00:00:00,200 --> 00:00:00,400\n再见！/);
  assert.throws(() => trimWav(audio, -1, 0.2));
  assert.throws(() => trimWav(audio, 0, 1.1));
  assert.throws(() => trimWav(audio, 0.9, 0.2));
  assert.throws(() => trimWav(audio, NaN, 0.2));
});

test('trim keeps original audio and subtitle files; PUT edits subtitle text only, with validation', async t => {
  const { request, store, source, output } = await setup(t);
  assert.equal((await request(output + '/trim', 'POST', '{"start":0.2,"end":0.6}', 'wrong')).status, 403);
  assert.equal((await request(output + '/trim', 'POST', '{"start":0.2,"end":0.6,"extra":true}')).status, 400);
  const edited = await request(output + '/trim', 'POST', '{"start":0.2,"end":0.6}');
  assert.equal(edited.status, 201);
  const { item } = await edited.json();
  assert.notEqual(item.id, source.id);
  assert.equal(store.list().items.length, 2);
  assert.deepEqual(Buffer.from(await (await request(output + '/audio')).arrayBuffer()), audio);
  assert.equal(await (await request(output + '/srt')).text(), srt);
  assert.equal((await request(output + '/srt', 'PUT', 'bad payload')).status, 400);
  const revised = srt.replace('门开了。', '门已经开了。');
  assert.equal((await request(output + '/srt', 'PUT', revised)).status, 200);
  assert.equal(await (await request(output + '/srt')).text(), revised);
  assert.match(await (await request('/local/outputs/' + item.id + '/srt')).text(), /门开了/);
});

function remaster(outputId) {
  const body = new FormData();
  body.set('outputId', outputId);
  body.set('format', 'wav');
  body.set('options', JSON.stringify({ preset: 'audiobook', introSec: 0.1, musicDb: -20 }));
  body.set('music', new Blob([wavFromPcm(Buffer.from(Int16Array.from({length: 4800}, (_, i) => 1800 * Math.sin(i / 3)).buffer))]), 'bgm.wav');
  return body;
}

test('remaster reads an existing WAV in the actual worker and archives aligned music intro', async t => {
  const { request, source, output } = await setup(t);
  assert.equal((await request('/local/master', 'POST', remaster(source.id), 'wrong')).status, 403);
  assert.equal((await request('/local/master', 'POST', remaster('../../outside.wav'))).status, 400);
  const response = await request('/local/master', 'POST', remaster(source.id));
  assert.equal(response.status, 201);
  const { item, measuredLufs, truePeakDbtp } = await response.json();
  assert.ok(Number.isFinite(measuredLufs) && Number.isFinite(truePeakDbtp));
  const target = '/local/outputs/' + item.id;
  assert.notEqual(item.id, source.id);
  assert.equal(pcm24kWav(Buffer.from(await (await request(target + '/audio')).arrayBuffer())).length, 26400 * 2);
  assert.match(await (await request(target + '/srt')).text(), /00:00:00,200 --> 00:00:00,400/);
  assert.equal(await (await request(output + '/srt')).text(), srt);
});

test('concurrent remaster rejects a second request while the first owns the output worker', async t => {
  const worker = new EventEmitter();
  const ready = new EventEmitter();
  class TestWorker {
    constructor() { ready.emit('ready'); return worker; }
  }
  const { request, store, source } = await setup(t, TestWorker);
  const created = once(ready, 'ready');
  const first = request('/local/master', 'POST', remaster(source.id));
  await created;
  assert.equal((await request('/local/master', 'POST', remaster(source.id))).status, 409);
  worker.emit('message', { bytes: audio });
  assert.equal((await first).status, 201);
  assert.equal(store.list().items.length, 2);
});

const tone = new Blob([wavFromPcm(Buffer.from(Int16Array.from({ length: 24000 },
  (_, i) => Math.round(3276.7 * Math.sin(i * Math.PI / 12))).buffer))], { type: 'audio/wav' });

test('authenticated measurement sends WAV through an isolated worker and rejects non-audio', async t => {
  const { request } = await setup(t);
  const route = '/local/master/measure';
  assert.equal((await request(route, 'POST', tone, 'wrong')).status, 403);
  assert.equal((await request(route, 'POST', '文本')).status, 415);
  const response = await request(route, 'POST', tone);
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  const { measuredLufs, truePeakDbtp } = data;
  assert.ok(Math.abs(measuredLufs + 23) < 0.05, JSON.stringify(data));
  assert.ok(Math.abs(truePeakDbtp + 20) < 0.02);
});

test('binary master returns measured headers; undocumented tone and de-esser options are rejected', async t => {
  const { request } = await setup(t);
  const form = new FormData();
  form.set('format', 'wav');
  form.set('voice', tone, 'tone.wav');
  for (const opts of [{ tone: 'wide' }, { deEsser: 1 }, { unknown: true }]) {
    form.set('options', JSON.stringify({ preset: 'raw', ...opts }));
    assert.equal((await request('/local/master', 'POST', form)).status, 400);
  }
  form.set('options', JSON.stringify({ preset: 'audiobook', tone: 'warm', deEsser: true }));
  const result = await request('/local/master', 'POST', form);
  assert.equal(result.status, 200);
  assert.ok(Math.abs(Number(result.headers.get('X-VoiceTrack-Measured-Lufs')) + 18) < 0.02);
  assert.ok(Number(result.headers.get('X-VoiceTrack-True-Peak-Dbtp')) < -1);
  assert.equal((await result.blob()).size, tone.size);
});
