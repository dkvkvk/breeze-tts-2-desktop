'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Worker } = require('node:worker_threads');
const path = require('node:path');
const audio = require('../audio-export');
const sr = 24000;
const synth = (length, sample) => Float32Array.from({ length }, (_, i) => sample(i));
const osc = (f, i) => Math.sin(2 * Math.PI * f * i / sr);
const dB = ratio => 20 * Math.log10(ratio);

function amplitude(x, freq, start, end) {
  let sine = 0, cosine = 0;
  for (let i = start; i < end; i++) {
    const phase = 2 * Math.PI * freq * i / sr;
    sine += x[i] * Math.sin(phase);
    cosine += x[i] * Math.cos(phase);
  }
  return Math.hypot(sine, cosine) * 2 / (end - start);
}

function wav(samples) {
  const bytes = Buffer.alloc(samples.length * 2);
  samples.forEach((value, i) => bytes.writeInt16LE(Math.round(value * 32767), i * 2));
  return audio.wavFromPcm(bytes);
}

test('de-esser reduces a 7.5 kHz burst but leaves 400 Hz–2 kHz speech within 0.3 dB', t => {
  const input = synth(sr, i => 0.12 * osc(400, i) + 0.11 * osc(1200, i) + 0.1 * osc(2000, i)
    + (i >= sr * 0.3 && i < sr * 0.8 ? 0.4 * osc(7500, i) : 0));
  const { mix, leading } = audio.mixMaster(input, null, { preset: 'raw', deEsser: true, tone: 'raw' });
  assert.equal(leading, 0);
  assert.equal(mix.length, input.length);
  const relative = (freq, a, b) => dB(amplitude(mix, freq, sr * a, sr * b) / amplitude(input, freq, sr * a, sr * b));
  const sibilance = relative(7500, 0.4, 0.7);
  const vocal = [400, 1200, 2000].map(freq => relative(freq, 0.4, 0.7));
  assert.ok(sibilance < -4 && sibilance > -6.5, String(sibilance));
  assert.ok(vocal.every(change => Math.abs(change) < 0.3), String(vocal));
  assert.ok(Math.abs(relative(2000, 0.05, 0.25)) < 0.05);
  t.diagnostic('7.5 kHz change ' + sibilance.toFixed(3) + ' dB; mid band ' + vocal.map(x => x.toFixed(4)).join(', ') + ' dB');
});

test('raw tone is unchanged, warm enhances 180 Hz, clear lifts 2.8 kHz and gently removes rumble', t => {
  const input = synth(sr, i => 0.1 * (osc(30, i) + osc(180, i) + osc(2800, i) + osc(9000, i)));
  const raw = audio.mixMaster(input, null, { tone: 'raw' }).mix;
  assert.deepEqual(raw, input);
  const warm = audio.mixMaster(input, null, { tone: 'warm' }).mix;
  const clear = audio.mixMaster(input, null, { tone: 'clear' }).mix;
  function delta(samples, f) { return dB(amplitude(samples, f, 7200, sr) / amplitude(input, f, 7200, sr)); }
  assert.ok(delta(warm, 180) > 1.4 && delta(warm, 9000) < -1);
  assert.ok(delta(clear, 2800) > 1.8 && delta(clear, 30) < -12);
  assert.equal(warm.length, raw.length);
  assert.equal(clear.length, raw.length);
  t.diagnostic('Warm 180 Hz / 9 kHz ' + [delta(warm, 180), delta(warm, 9000)].map(x => x.toFixed(3)).join(' / ') +
    ' dB; clear 2.8 kHz / 30 Hz ' + [delta(clear, 2800), delta(clear, 30)].map(x => x.toFixed(3)).join(' / ') + ' dB');
});

test('raw metrics match known amplitude/LUFS; silent raw output is unmodified and reports null', async t => {
  const full = wav(synth(sr, i => 0.1 * osc(1000, i) * Math.min(1, i / 200, (sr - i) / 200)));
  let metrics;
  assert.deepEqual(await audio.masterExport({ voiceWav: full, options: { preset: 'raw' }, format: 'wav',
    onMetrics: data => { metrics = data; } }), full);
  assert.ok(Math.abs(metrics.truePeakDbtp + 20) < 0.06, JSON.stringify(metrics));
  assert.ok(Math.abs(metrics.measuredLufs + 23.01) < 0.35, JSON.stringify(metrics));
  assert.deepEqual(metrics, audio.measureWav(full));
  t.diagnostic('raw known-tone metrics ' + JSON.stringify(metrics));
  const silence = wav(synth(sr / 2, () => 0));
  assert.deepEqual(audio.measureWav(silence), { measuredLufs: null, truePeakDbtp: null });
});

test('mastered metrics agree with quantized output within 0.05 dB and preserve sample count', async t => {
  const source = wav(synth(sr, i => 0.13 * osc(1500, i)));
  let metrics;
  let calls = 0;
  const master = await audio.masterExport({
    voiceWav: source, options: { preset: 'audiobook', deEsser: true, tone: 'clear' }, format: 'wav',
    onMetrics: data => { metrics = data; calls++; }
  });
  const quantized = audio.measureWav(master);
  assert.equal(calls, 1);
  assert.equal(audio.pcm24kWav(master).length, sr * 2);
  assert.ok(Math.abs(metrics.measuredLufs + 18) < 0.15, JSON.stringify(metrics));
  assert.ok(metrics.truePeakDbtp < -1);
  assert.ok(Math.abs(metrics.measuredLufs - quantized.measuredLufs) < 0.05);
  assert.ok(Math.abs(metrics.truePeakDbtp - quantized.truePeakDbtp) < 0.05);
  t.diagnostic('mastered metrics ' + JSON.stringify(metrics));
});

test('worker supports measure-only PCM and attaches the measurements to the main export response', async t => {
  const file = path.resolve(__dirname, '../audio-export.js');
  const zip = path.resolve(__dirname, '../../src/ui/audio.js');
  const source = wav(synth(sr / 2, i => 0.12 * osc(800, i)));
  async function run(data, buffer) {
    const worker = new Worker(file, { workerData: data, transferList: [buffer] });
    t.after(() => worker.terminate());
    const [message] = await once(worker, 'message');
    return message;
  }
  const probe = Uint8Array.from(source).buffer;
  const only = await run({ measureAudio: probe }, probe);
  assert.deepEqual(only, audio.measureWav(source));
  assert.equal(probe.byteLength, 0);
  const input = Uint8Array.from(source).buffer;
  const result = await run({ audioExport: { voiceWav: input, format: 'wav', options: { preset: 'raw' }, zipPath: zip } }, input);
  assert.deepEqual(Buffer.from(result.bytes), source);
  delete result.bytes;
  assert.deepEqual(result, only);
  const malformed = Uint8Array.from([1, 2, 3]).buffer;
  assert.equal(typeof (await run({ measureAudio: malformed }, malformed)).error, 'string');
});
