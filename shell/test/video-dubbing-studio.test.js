'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { timeStretchPcm } = require('../wsola');
const { json, readBody } = require('../routes/http-utils');
const { fitPcm } = require('../../plugins/video-dubbing-studio/timeline');
const createPlugin = require('../../plugins/video-dubbing-studio/server');
const { parseCaptions, windowLabel, plan, assemble, makeSrt, retryBusy } =
  require('../../plugins/video-dubbing-studio/assets/cues.js');
const { wave, deliver, speech } = require('../../plugins/video-dubbing-studio/assets/render.js');
const longform = require('../../src/ui/longform');

const sine = count => Int16Array.from({ length: count }, (_, i) => Math.round(16000 * Math.sin(2 * Math.PI * i * 200 / 24000)));
const cue = samples => ({ startMs: 1000, endMs: 2000, raw: sine(samples), text: '第二行', original: 'Line one' });
const options = { shrink: true, borrow: true, movieSamples: 72000 };

test('video: BOM/CRLF SRT, bilingual display and timing precision', () => {
  const [a, b] = parseCaptions('\ufeff1\r\n00:00:05,200 --> 00:00:08,400\r\n<i>Hello</i>\r\n你好\r\n\r\n2\r\n00:00:08,403 --> 00:00:09,021\r\n再见');
  assert.equal(a.original, 'Hello');
  assert.equal(a.text, '你好');
  assert.equal(windowLabel(a), '00:05.2–00:08.4 · 3.20s');
  assert.equal(b.original, '');
  assert.equal(b.startMs, 8403);
  assert.equal(b.text, '再见');
});

test('video: WebVTT headers, notes, styling, identifiers, settings and safe plain text', () => {
  const [a, b] = parseCaptions('WEBVTT\n\nNOTE skip\ntext\n\nSTYLE\n::cue {color:red}\n\nref\n00:00.003 --> 00:01.050 align:start\n<v Alex>A &amp; B</v>\n甲乙\n\n00:02.000 --> 00:02.500\n<c.green>&lt;img&gt;</c>');
  assert.deepEqual([a.startMs, a.endMs, a.original, a.text], [3, 1050, 'A & B', '甲乙']);
  assert.equal(b.text, '<img>');
});

test('video: reject invalid times, overlap, oversized subtitle blocks and projects before allocation', () => {
  for (const text of [
    '', 'WEBVTT\n\n', '00:65.000 --> 00:66.000\na', '00:01.100 --> 00:01.1\na',
    '00:01.000 --> 00:03.000\na\n\n00:02.000 --> 00:04.000\nb',
    '00:01.000 --> 40:00.001\na', '00:00.000 --> 00:01.000\n' + 'x'.repeat(1001), 'a'.repeat(1048577)
  ]) assert.throws(() => parseCaptions(text));
});

test('video: WSOLA automatically fills windows from 101% to 130%, without changing pitch', () => {
  assert.equal(plan(cue(24000), null, options).state, 'fit');
  for (const samples of [24240, 27200, 31200]) {
    const c = cue(samples);
    const pending = plan(c, null, options);
    assert.equal(pending.state, 'shrink');
    c.fitted = fitPcm(c.raw, pending.target, timeStretchPcm);
    const result = plan(c, null, options);
    assert.equal(result.state, 'shrunk');
    assert.equal(result.pcm.length, 24000);
    const crossings = result.pcm.reduce((n, x, i, pcm) => n + (x > 0 && pcm[i - 1] <= 0 ? 1 : 0), 0);
    assert.ok(Math.abs(crossings - 200) < 5, crossings + ' Hz');
    assert.ok(result.pcm.every(x => Math.abs(x) <= 16000));
  }
});

test('video: short speech is not cut; WSOLA off, above 130% and gap boundaries are explicit', () => {
  const raw = cue(31201);
  assert.equal(plan(raw, { startMs: 2300 }, options).state, 'over');
  assert.equal(plan(raw, { startMs: 2301 }, options).state, 'borrow');
  assert.equal(plan(raw, null, { ...options, borrow: false }).state, 'over');
  assert.equal(plan(raw, null, { ...options, movieSamples: 0 }).state, 'over');
  assert.equal(plan(raw, null, { ...options, movieSamples: 55200 }).state, 'over');
  assert.equal(plan(cue(28800), null, { ...options, shrink: false }).state, 'borrow');
  assert.equal(plan({ ...cue(2600), endMs: 1100 }, null, options).state, 'borrow');
  assert.throws(() => fitPcm(raw.raw, 24000, timeStretchPcm), RangeError);
  assert.throws(() => fitPcm(sine(2500), 2400, timeStretchPcm), RangeError);
});

test('video: WAV is sample-accurate at both starts; leading, internal and trailing gaps stay digital zero', async () => {
  const a = { ...cue(100), startMs: 3, endMs: 13, raw: Int16Array.of(111, -222) };
  const b = { ...cue(100), startMs: 14, endMs: 30, raw: Int16Array.of(-1000) };
  const plans = [plan(a, b, options), plan(b, null, options)];
  const wav = await wave({ longform }, plans, 1201).arrayBuffer();
  assert.equal(new DataView(wav).getUint32(24, true), 24000);
  const pcm = new Int16Array(wav, 44);
  assert.equal(pcm.length, 1201);
  assert.equal(pcm[72], 111);
  assert.equal(pcm[73], -222);
  assert.equal(pcm[336], -1000);
  assert.equal(pcm.filter(Boolean).length, 3);
  assert.equal(assemble(plans, 0).length, 720);
  assert.throws(() => assemble(plans, 710));
  assert.throws(() => assemble([plans[0], plans[0]], 1201));
  assert.throws(() => assemble([plan(cue(32000), null, {})], 72000));
});

test('video: borrowing extends only the affected SRT end, mono omits reference, bilingual round trips', () => {
  const a = cue(31201), b = { ...cue(1000), startMs: 2320, endMs: 2900 };
  const plans = [plan(a, b, options), plan(b, null, options)];
  const bilingual = makeSrt([a, b], plans, true);
  assert.match(bilingual, /00:00:02,301\nLine one\n第二行/);
  assert.equal(parseCaptions(bilingual)[1].startMs, 2320);
  assert.doesNotMatch(makeSrt([a, b], plans, false), /Line one/);
  assert.equal(assemble(plans, 72000)[2320 * 24 + 1], b.raw[1]);
});

test('video: retry only 409, bounded attempts, pause interrupts backoff', async () => {
  let calls = 0;
  const busy = () => { calls++; throw Object.assign(new Error('busy'), { status: 409 }); };
  const control = new AbortController();
  await assert.rejects(retryBusy(busy, control.signal, () => {}, 1), /busy/);
  assert.equal(calls, 6);
  await assert.rejects(retryBusy(() => { calls++; throw new Error('other'); }, control.signal, () => {}), /other/);
  assert.equal(calls, 7);
  const job = retryBusy(busy, control.signal, () => {}, 1000);
  control.abort();
  await assert.rejects(job, { name: 'AbortError' });
  assert.equal(calls, 8);
});

test('video: standard dictionary speech path gets only translated text, per-cue voice and direction', async () => {
  const signal = new AbortController().signal;
  const api = {
    longform,
    speechUrl: '/api/speech',
    getVoices: () => [{ id: 'actor' }],
    buildSpeechForm: (...args) => args,
    core: { api(url, init) {
      assert.equal(url, '/api/speech');
      assert.equal(init.signal, signal);
      assert.equal(init.headers['X-VoiceTrack-Spoken'], '1');
      assert.deepEqual(init.body, ['第二行', '轻声', 'actor', null, '']);
      return new Response(Int16Array.of(123, -456), { headers: { 'Content-Type': 'audio/pcm' } });
    } }
  };
  const c = { ...cue(10), voiceId: 'actor', instruction: '轻声' };
  assert.deepEqual(await speech(api, c, signal), Int16Array.of(123, -456));
  await assert.rejects(speech(api, { ...c, voiceId: 'missing' }, signal), /音色已移除/);
});

test('video: deliver both files, archive exact SRT, and flag failed attachment', async () => {
  const c = cue(24000);
  const plans = [plan(c, null, options)];
  const track = wave({ longform }, plans, 72000);
  const downloads = [];
  let saved;
  const api = {
    core: { api: async () => new Response(saved.srtText) },
    saveOutput: async value => { saved = value; return { id: 'saved123' }; },
    downloadBlob: (blob, name) => downloads.push({ name, blob })
  };
  const args = { track, plans, format: 'wav', preset: 'raw', bilingual: true, cues: [c], signal: new AbortController().signal };
  assert.equal(await deliver(api, args), 'saved123');
  assert.equal(saved.audioBlob, track);
  assert.equal(saved.durationSec, 3);
  assert.deepEqual(downloads.map(d => d.name), ['video-dubbing.wav', 'video-dubbing.srt']);
  assert.equal(await downloads[1].blob.text(), saved.srtText);
  api.core.api = async () => new Response('missing');
  await assert.rejects(deliver(api, args), /字幕未能核验/);
  for (const save of [async () => null, async () => { throw Error('offline'); },
    async () => ({ id: 'saved123', srtFailed: true })]) {
    downloads.length = 0;
    api.saveOutput = save;
    await assert.rejects(deliver(api, args), /归档失败|字幕未保存/);
    assert.equal(downloads.length, 2);
    assert.equal(downloads[0].blob, track);
    assert.equal(await downloads[1].blob.text(), saved.srtText);
  }
});

test('video: worker endpoint invokes real WSOLA; rejects non-PCM, extra keys and oversized input', async t => {
  const plugin = createPlugin({ json, readBody, wsolaPath: require.resolve('../wsola') });
  const server = http.createServer((req, res) => plugin.handle(req, res, new URL(req.url, 'http://localhost'), '/fit'));
  server.listen(0, '127.0.0.1');
  t.after(() => { plugin.dispose(); server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const post = (body, target = '24000', type = 'application/octet-stream') =>
    fetch('http://127.0.0.1:' + server.address().port + '/fit?target=' + target,
      { method: 'POST', headers: { 'Content-Type': type }, body });
  assert.equal((await post(sine(25000), '24000&__proto__=1')).status, 400);
  assert.equal((await post(sine(25000), '24000', 'video/mp4')).status, 400);
  assert.equal((await post(sine(31201))).status, 400);
  assert.equal((await post(new Uint8Array(60 * 48000 + 1))).status, 413);
  const pcm = sine(28440);
  const response = await post(pcm);
  assert.equal(response.status, 200);
  assert.deepEqual(new Int16Array(await response.arrayBuffer()), fitPcm(pcm, 24000, timeStretchPcm));
});
