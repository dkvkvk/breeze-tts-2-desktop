'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { buildZip } = require('../../src/ui/audio');
const { parseStems, voiceFile, arrange } = require('../../plugins/soundscape-mixer/panel');
const { ambienceLoop, RATE, synthEffect } = require('../../plugins/soundscape-mixer/synth-ambience');
const { blocks, validateOptions, readForm, render } = require('../../plugins/soundscape-mixer/mix');
const createMixer = require('../../plugins/soundscape-mixer/server');
const { json, readBody } = require('../routes/http-utils');
const { createOutputsStore } = require('../outputs');
const audio = require('../audio-export');

const srt = '1\n00:00:00,000 --> 00:00:00,500\n窗外，下起了小雨。\n';
function options(extra = {}) {
  return {
    tracks: [{ pan: 0, gain: 0 }], markers: [], ambience: 'none', level: -22, duck: 4,
    fadeIn: 0, fadeOut: 0, seed: 42, format: 'wav', preset: 'raw', deEsser: false,
    preview: false, title: '雨夜', ...extra
  };
}
const wave = (frames, amp = 8000) => audio.wavFromPcm(Buffer.from(Int16Array.from(
  { length: frames }, (_, i) => Math.round(Math.sin(i * 2 * Math.PI * 330 / RATE) * amp)).buffer));
function form(extra = {}, wav = wave(RATE)) {
  const body = new FormData();
  body.set('options', JSON.stringify(options(extra)));
  body.set('srt', srt);
  body.set('track0', new Blob([wav]), 'voice.wav');
  return body;
}
function rms(pcm) {
  return Math.sqrt(pcm.reduce((a, v) => a + v * v, 0) / pcm.length);
}

for (const type of ['rain', 'fireplace', 'night-wind', 'warm-room']) {
  test('soundscape: ' + type + ' deterministic, decorrelated, finite stereo loop without clipped samples', () => {
    const [left, right] = ambienceLoop(type, 320, RATE);
    assert.equal(left.length, RATE);
    assert.deepEqual([left, right], ambienceLoop(type, 320, RATE));
    assert.notDeepEqual(left, ambienceLoop(type, 321, RATE)[0]);
    assert.notDeepEqual(left, right);
    for (const side of [left, right]) {
      assert.ok(side.every(x => Number.isFinite(x) && Math.abs(x) < 1));
      assert.ok(rms(side) > 0.002);
    }
  });
}

test('soundscape: deterministic doorbell, knock and rolling thunder end in silence', () => {
  for (const type of ['bell', 'knock', 'thunder']) {
    const a = synthEffect(type, 23);
    assert.deepEqual(a, synthEffect(type, 23));
    assert.equal(Math.abs(a.at(-1)), 0);
    assert.ok(a.every(n => Number.isFinite(n) && Math.abs(n) < 1));
    assert.ok(rms(a) > 0.005);
  }
  assert.throws(() => synthEffect('constructor'));
  assert.throws(() => ambienceLoop('__proto__'));
});

test('soundscape: dialogue and narrator presets preserve gains and equal-power L/R ratios', async () => {
  const tracks = [{ name: '甲', gain: -1 }, { name: '旁白', gain: 0 }, { name: '乙', gain: 1 }];
  arrange(tracks, 'duo');
  assert.deepEqual(tracks.map(t => t.pan), [-0.35, 0.35, 0]);
  arrange(tracks, 'stage');
  assert.deepEqual(tracks.map(t => t.pan), [-0.3, 0, 0.3]);
  assert.deepEqual(tracks.map(t => t.gain), [-1, 0, 1]);
  for (const pan of [-1, -0.35, 0, 0.35, 1]) {
    const scene = await readForm(form({ tracks: [{ pan, gain: 0 }] }), audio);
    const [{ left, right }] = blocks(scene);
    const ref = rms(scene.tracks[0].pcm) / 32768;
    const a = rms(left) / ref, b = rms(right) / ref;
    assert.ok(Math.abs(a - Math.cos((pan + 1) * Math.PI / 4)) < 1e-6);
    assert.ok(Math.abs(b - Math.sin((pan + 1) * Math.PI / 4)) < 1e-6);
    assert.ok(Math.abs(a * a + b * b - 1) < 1e-6);
  }
});

test('soundscape: voice ducking attenuates only the ambience, with fades and a smooth release', () => {
  const pcm = new Float32Array(3 * RATE);
  pcm.fill(0.2, 0, RATE);
  const tracks = [{ pcm, l: 1, r: 0, start: 0 }];
  function bed(duck) {
    return [...blocks({ o: options({ ambience: 'rain', fadeIn: 0.1, fadeOut: 0.1, duck }), frames: pcm.length,
      tracks, markers: [] })].map(b => b.right);
  }
  const ducked = bed(6), dry = bed(0);
  assert.equal(Math.abs(ducked[0][0]), 0);
  assert.equal(Math.abs(ducked[2].at(-1)), 0);
  const ratio = (i, j) => rms(ducked[i].subarray(j, j + 2000)) / rms(dry[i].subarray(j, j + 2000));
  assert.ok(Math.abs(ratio(0, 18000) - 10 ** (-6 / 20)) < 1e-4);
  assert.ok(ratio(1, 0) < 0.65);
  assert.ok(ratio(2, 10000) > 0.98);
});

test('soundscape: an uploaded SFX crosses a block boundary at the exact subtitle time and extends the tail', async () => {
  const sound = audio.wavFromPcm(Buffer.from(new Int16Array([16384, -8192, 4096]).buffer));
  const body = form({ markers: [{ type: 'file', gain: 0, pan: 1, time: 1 }] }, wave(RATE, 0));
  body.set('sound0', new Blob([sound]), 'hit.wav');
  const scene = await readForm(body, audio);
  assert.equal(scene.frames, RATE + 3);
  const [a, b] = blocks(scene);
  assert.ok(a.right.every(n => n === 0));
  assert.deepEqual(Array.from(b.right), [0.5, -0.25, 0.125]);
  assert.ok(rms(b.left) < 1e-12);
  const result = await render(scene, audio);
  assert.equal(result.bytes.length, 44 + 4 * (RATE + 3));
  assert.equal(result.bytes.readInt16LE(46 + 4 * RATE), 16384);
  assert.equal(result.bytes.readInt16LE(44 + 4 * RATE), 0);
});

test('soundscape: procedural marker placement is sample-exact at a fractional cue', async () => {
  const m = { type: 'bell', gain: -6, pan: -1, time: 0.345 };
  const scene = await readForm(form({ markers: [m] }, wave(RATE, 0)), audio);
  const [{ left, right }] = blocks(scene);
  const i = Math.round(RATE * m.time);
  assert.ok(left.subarray(0, i).every(x => x === 0));
  assert.ok(Math.abs(left[i + 10] - synthEffect('bell')[10] * 10 ** (-6 / 20)) < 1e-7);
  assert.ok(right.every(x => x === 0));
});

test('soundscape: flat ZIP from the real stems exporter imports aligned PCM losslessly with SRT', async () => {
  const raw = Buffer.from(new Int16Array([128, 256]).buffer);
  const zip = await audio.buildStemsZip([
    { speakerId: 'A', speakerName: '甲', start: 0, chunks: [raw] },
    { speakerId: 'B', speakerName: '乙', start: 13, chunks: [raw] }
  ], RATE, srt, bytes => audio.wavFromPcm(Buffer.alloc(bytes)).subarray(0, 44), buildZip);
  const files = parseStems(Uint8Array.from(zip).buffer);
  assert.deepEqual(files.map(f => f.name), ['01-甲.wav', '02-乙.wav', 'chapter.srt']);
  const prepared = await voiceFile(files[1], 1200);
  assert.equal(prepared.blob, files[1]);
  assert.equal(prepared.seconds, 1);
  assert.equal(Buffer.from(await files[1].arrayBuffer()).readInt16LE(44 + 26), 128);
  assert.equal(await files[2].text(), srt);
});

test('soundscape: master and music are not duplicated; ZIP traversal, truncation, CRC, bombs and unsupported compression fail closed', async () => {
  const names = ['00-master.wav', '01-乙.wav', 'music.wav', 'chapter.srt'];
  const archive = await buildZip(names.map(name => ({ name, data: wave(20) }))).arrayBuffer();
  assert.deepEqual(parseStems(archive).map(f => f.name), ['01-乙.wav', 'chapter.srt']);
  for (const name of ['01-../甲.wav', '01-..\\甲.wav', 'D:\\evil.wav', 'script.js']) {
    const outside = await buildZip([{ name, data: wave(20) }]).arrayBuffer();
    assert.throws(() => parseStems(outside));
  }
  for (const offset of [8, 18, 22, 76, archive.byteLength - 12]) {
    const data = archive.slice(0);
    new Uint8Array(data)[offset] ^= 255;
    assert.throws(() => parseStems(data));
  }
  assert.throws(() => parseStems(archive.slice(0, -1)));
});

test('soundscape: rejects invalid parameters, prototype keys, duplicate blob fields and misaligned captions', async () => {
  for (const patch of [
    { tracks: [] }, { markers: Array(65).fill(null) }, { ambience: 'constructor' }, { seed: -1 },
    { tracks: [{ pan: 2, gain: 0 }] }, { markers: [{ type: 'knock', pan: 0, gain: 0, time: -1 }] },
    { tracks: [{ pan: NaN, gain: 1 }] }, { duck: 2 }, { preset: 'custom' }, { deEsser: 'yes' },
    JSON.parse('{"__proto__":{"title":"x"}}'), { tracks: [{ pan: 0, gain: 0, constructor: {} }] }
  ]) assert.throws(() => validateOptions(options(patch)));
  const duplicate = form();
  duplicate.append('track0', 'unexpected');
  await assert.rejects(readForm(duplicate, audio), /重复/);
  const bad = form();
  bad.set('srt', srt.replace('00:00:00,500', '00:00:03,500'));
  await assert.rejects(readForm(bad, audio), /字幕超出/);
  assert.equal(Object.prototype.title, undefined);
});

test('soundscape: enforces 15-second SFX and full scene limits on both sides', async () => {
  const file = new File([wave(15 * RATE + 1)], 'long.wav');
  await assert.rejects(voiceFile(file, 15), /15/);
  const body = form({ markers: [{ type: 'file', time: 0, gain: 0, pan: 0 }] });
  body.set('sound0', file);
  await assert.rejects(readForm(body, audio), /15/);
  const over = form({ markers: [{ type: 'thunder', time: 1199, gain: 0, pan: 0 }] });
  await assert.rejects(readForm(over, audio), /20 分钟/);
});

async function host(t) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-soundscape-'));
  const store = createOutputsStore({ dataRoot }), renderLock = {};
  const mixer = createMixer({ json, readBody, audioExportPath: require.resolve('../audio-export'),
    getOutputs: () => store, renderLock });
  const server = http.createServer((req, res) => mixer.handle(req, res, null, req.url));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    mixer.dispose();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  const send = body => fetch('http://127.0.0.1:' + server.address().port + '/mix',
    { method: 'POST', body, signal: AbortSignal.timeout(12000) });
  async function idle() {
    for (let i = 0; i < 150 && renderLock.busy; i++) await delay(20);
    assert.ok(!renderLock.busy);
  }
  return { store, send, renderLock, idle };
}

test('soundscape: real worker streams 24 kHz stereo monitor bytes; does not archive preview', async t => {
  const { send, store, idle } = await host(t);
  const response = await send(form({ preview: true, tracks: [{ pan: -1, gain: 0 }] }, wave(2 * RATE + 37)));
  assert.equal(response.status, 200);
  const wav = Buffer.from(await response.arrayBuffer());
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), RATE);
  assert.equal(wav.length, 44 + 4 * (2 * RATE + 37));
  assert.ok(wav.readInt16LE(44 + 4 * 15) > 1000);
  assert.equal(wav.readInt16LE(46 + 4 * 15), 0);
  await idle();
  assert.equal(store.list().items.length, 0);
});

for (const format of ['wav', 'mp3']) {
  test('soundscape: real ' + format + ' worker archives stereo audio, measured loudness and synchronized captions', async t => {
    const { send, store, idle } = await host(t);
    const response = await send(form({ format, preset: 'podcast', ambience: 'rain', deEsser: true }));
    assert.equal(response.status, 200);
    const body = Buffer.from(await response.arrayBuffer());
    assert.ok(body.length > 15000);
    if (format === 'wav') {
      assert.equal(body.readUInt16LE(22), 2);
      assert.equal(body.length, RATE * 4 + 44);
    } else {
      assert.equal(body[0], 255);
      assert.notEqual(body[3] >> 6, 3);
    }
    const [item] = store.list().items;
    assert.equal(response.headers.get('X-VoiceTrack-Output-Id'), item.id);
    assert.ok(Math.abs(Number(response.headers.get('X-VoiceTrack-Measured-Lufs')) + 16) < 0.4);
    assert.equal(item.source, '场景混音台');
    assert.equal(item.durationSec, 1);
    assert.deepEqual(fs.readFileSync(path.join(store.dir, item.audioFile)), body);
    assert.equal(fs.readFileSync(path.join(store.dir, item.srtFile), 'utf8'), srt);
    await idle();
  });
}

for (const [format, error, reason] of [
  ['wav', { status: 409 }, 'full'],
  ['mp3', { code: 'ENOSPC' }, 'write'],
  ['wav', { code: 'OUTPUT_INDEX_UNSAFE', status: 409 }, 'index']
]) {
  test('soundscape: ' + reason + ' still returns the exact finished ' + format + ' without a false archive ID', async t => {
    const { send, store, idle } = await host(t);
    let attempted;
    store.save = entry => {
      attempted = entry;
      throw Object.assign(new Error('private storage error'), error);
    };
    const response = await send(form({ format }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-VoiceTrack-Archive-Error'), reason);
    assert.equal(response.headers.get('X-VoiceTrack-Output-Id'), null);
    assert.equal(Number(response.headers.get('X-VoiceTrack-Duration-Sec')), attempted.durationSec);
    assert.equal(attempted.srtText, srt);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length > 15000);
    assert.deepEqual(bytes, attempted.audioBuffer);
    await idle();
    assert.equal(store.list().items.length, 0);
  });
}

test('soundscape: shared render lock, invalid body and disconnected monitor all leave zero archives', async t => {
  const { send, store, renderLock, idle } = await host(t);
  renderLock.busy = true;
  assert.equal((await send(form())).status, 409);
  renderLock.busy = false;
  assert.equal((await send('not multipart')).status, 415);
  assert.equal((await send(form({ tracks: [] }))).status, 400);
  await idle();
  const preview = await send(form({ preview: true, ambience: 'night-wind',
    markers: [{ time: 1000, type: 'knock', gain: 0, pan: 0 }] }));
  assert.equal(preview.status, 200);
  await preview.body.cancel();
  await idle();
  assert.equal(store.list().items.length, 0);
});
