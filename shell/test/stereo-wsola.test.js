'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createOutputsStore, waveform } = require('../outputs');
const {
  wavFromStereoPcm, encodeStereoMp3, equalPowerPan, measureLoudness, masterStereo, measureWav, truePeak, trimWav
} = require('../audio-export');
const { timeStretchPcm } = require('../wsola');

const sr = 24000;
const tone = (frequency, level, n = sr) => Float32Array.from({ length: n },
  (_, i) => level * Math.sin(2 * Math.PI * i * frequency / sr));
const pcm = signal => Int16Array.from(signal, x => Math.round(x * 32767));
const rms = x => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
function storeAt(t) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-stereo-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  return createOutputsStore({ dataRoot });
}

test('PCM16 stereo WAV contains the exact interleaved, little-endian channel samples', () => {
  const left = Int16Array.of(-32768, 15, 31111, 17);
  const right = Int16Array.of(32767, -6, 1, -123);
  const wav = wavFromStereoPcm(left, right);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), sr);
  assert.equal(wav.readUInt32LE(28), sr * 4);
  assert.equal(wav.readUInt16LE(32), 4);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 4 * left.length);
  for (let i = 0; i < left.length; i++) {
    assert.equal(wav.readInt16LE(44 + 4 * i), left[i]);
    assert.equal(wav.readInt16LE(46 + 4 * i), right[i]);
  }
});

test('invalid or mismatched channel pairs are rejected before mastering or encoding', async () => {
  const a = Int16Array.of(0);
  assert.throws(() => wavFromStereoPcm(a, a.subarray(0, 0)), RangeError);
  assert.throws(() => wavFromStereoPcm(a, new Uint16Array(1)), TypeError);
  await assert.rejects(encodeStereoMp3(a, a, NaN), RangeError);
  await assert.rejects(encodeStereoMp3(a, new Int16Array(0)), RangeError);
  assert.throws(() => masterStereo(Float32Array.of(1), Float32Array.of(NaN)), RangeError);
  assert.throws(() => masterStereo(a, a), TypeError);
  assert.throws(() => measureLoudness(a, new Int16Array(0)), RangeError);
  assert.throws(() => truePeak(a, new Int16Array(0)), RangeError);
});

test('stereo MP3 keeps the true 24 kHz stream rate, padding and exact decoded timeline', async t => {
  const frames = 23681;
  const left = pcm(tone(333, 0.45, frames));
  const right = pcm(tone(666, 0.20, frames));
  for (const kbps of [undefined, 128]) {
    const encoded = await encodeStereoMp3(left, right, kbps);
    assert.equal(encoded[1] & 0xfe, 0xf2); // MPEG-2, Layer III
    assert.equal(encoded[2] >>> 2 & 3, 1); // 24 kHz
    assert.notEqual(encoded[3] >>> 6, 3); // two channels
    const bitrate = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160][encoded[2] >>> 4];
    assert.equal(bitrate, kbps ?? 160);
    const info = 4 + 17;
    assert.equal(encoded.toString('ascii', info, info + 4), 'Info');
    assert.equal(encoded.readUInt32BE(info + 4), 3);
    const mpegFrames = encoded.readUInt32BE(info + 8);
    assert.equal(encoded.readUInt32BE(info + 12), encoded.length);
    assert.equal((mpegFrames + 1) * bitrate * 3, encoded.length);
    const lame = info + 16;
    assert.equal(encoded.toString('ascii', lame, lame + 4), 'LAME');
    const meta = encoded.readUIntBE(lame + 21, 3);
    assert.equal(meta >>> 12, 576);
    assert.equal(mpegFrames * 576 - (meta >>> 12) - (meta & 4095), frames);
    t.diagnostic('MP3 ' + bitrate + ' kb/s, 2 ch, ' + frames + ' PCM frames');
  }
});

test('stereo peaks use whole frames and preserve opposite-phase samples through the disk cache', async t => {
  const store = storeAt(t);
  const left = new Int16Array(sr * 2);
  const right = new Int16Array(left.length);
  left[0] = -18000;
  right[0] = 18000;
  right[32768] = -30000; // second 128 KiB disk block
  right[right.length - 1] = 29000;
  const item = store.save({ audioBuffer: wavFromStereoPcm(left, right) });
  const result = await store.peaks(item.id);
  assert.equal(result.cache, 'miss');
  assert.equal(result.duration, 2);
  assert.equal(result.peaks.length, 360);
  assert.deepEqual(result.peaks[0], [-18000, 18000]);
  assert.deepEqual(result.peaks[Math.floor(32768 * 360 / left.length)], [-30000, 0]);
  assert.deepEqual(result.peaks.at(-1), [0, 29000]);
  const cached = await store.peaks(item.id);
  assert.deepEqual(cached, { ...result, cache: 'hit' });
  const short = store.save({ audioBuffer: wavFromStereoPcm(left.slice(0, 4), right.slice(0, 4)) });
  assert.equal((await store.peaks(short.id)).peaks.length, 4);
});

test('waveform rejects a partial stereo frame, bad block alignment or unsupported channel count', async t => {
  const store = storeAt(t);
  const wav = wavFromStereoPcm(Int16Array.of(0, 4), Int16Array.of(1, 2));
  for (const [offset, value] of [[40, 6], [32, 2], [22, 3], [34, 8], [28, 1]]) {
    const broken = Buffer.from(wav);
    broken.writeUInt16LE(value, offset);
    const item = store.save({ audioBuffer: broken });
    assert.equal(await waveform(store.resolveAudio(item.id).filePath), null);
  }
});

test('stereo trim keeps channel order, fades both edges and shifts the matching SRT', () => {
  const wav = wavFromStereoPcm(new Int16Array(sr).fill(-12000), new Int16Array(sr).fill(7000));
  const cue = '1\n00:00:00,325 --> 00:00:00,900\nExample\n';
  const { audioBuffer: clip, durationSec, srtText } = trimWav(wav, 0.25, 0.75, cue);
  assert.equal(durationSec, 0.5);
  assert.equal(clip.readUInt16LE(22), 2);
  assert.equal(clip.length, 44 + sr * 2);
  assert.equal(clip.readUInt32LE(44), 0);
  assert.equal(clip.readUInt32LE(clip.length - 4), 0);
  assert.equal(clip.readInt16LE(44 + 4 * 500), -12000);
  assert.equal(clip.readInt16LE(46 + 4 * 500), 7000);
  assert.match(srtText, /00:00:00,075 --> 00:00:00,500\nExample/);
});

test('equal-power panning keeps total power fixed and reaches true hard-left and hard-right', () => {
  assert.deepEqual(equalPowerPan(-1), [1, 0]);
  assert.deepEqual(equalPowerPan(1), [0, 1]);
  for (const pan of [-1, -0.35, 0, 0.35, 1]) {
    const [l, r] = equalPowerPan(pan);
    assert.ok(Math.abs(l * l + r * r - 1) < 1e-12);
    assert.ok(Math.abs(l - equalPowerPan(-pan)[1]) < 1e-12);
  }
});

test('K-weighting sums channel energies before gating and leaves opposite phases intact', () => {
  const x = tone(1000, 0.1);
  assert.ok(Math.abs(measureLoudness(x, x.map(v => -v)) - measureLoudness(x) - 10 * Math.log10(2)) < 1e-6);
  const silence = new Float32Array(sr);
  assert.equal(measureLoudness(silence, x), measureLoudness(x));
  assert.deepEqual(measureWav(wavFromStereoPcm(pcm(silence), pcm(silence))), { measuredLufs: null, truePeakDbtp: null });
});

for (const [preset, expected] of [['audiobook', -18], ['podcast', -16]]) {
  test('linked ' + preset + ' normalization reaches the stereo LUFS target without shifting the image', t => {
    const a = tone(1000, 0.09), b = tone(1000, 0.03);
    const before = a.slice();
    const output = masterStereo(a, b, { preset, deEsser: true });
    const reading = measureWav(wavFromStereoPcm(output.left, output.right));
    assert.deepEqual(a, before);
    assert.equal(output.left.length, sr);
    assert.ok(Math.abs(reading.measuredLufs - expected) < 0.1);
    assert.ok(Math.abs(reading.measuredLufs - output.measuredLufs) < 0.03);
    assert.ok(Math.abs(reading.truePeakDbtp - output.truePeakDbtp) < 0.03);
    assert.ok(Math.abs(rms(output.left) / rms(output.right) - 3) < 0.01);
    t.diagnostic(JSON.stringify(reading));
  });
}

test('linked limiting catches inter-sample peaks in the louder right channel without latency', t => {
  const right = Float32Array.from({ length: 6000 }, (_, i) => 1.3 * Math.sin(Math.PI * (0.25 + i / 2)));
  const left = right.map(v => -v / 4);
  const output = masterStereo(left, right);
  const metrics = measureWav(wavFromStereoPcm(output.left, output.right));
  assert.ok(metrics.truePeakDbtp < -1);
  assert.ok(Math.abs(output.right[0]) > 5000);
  assert.ok(output.left.every((x, i) => Math.abs(x * 4 + output.right[i]) <= 3));
  t.diagnostic(JSON.stringify(metrics));
});

test('the de-esser applies the same band reduction to both channels', () => {
  const x = tone(7500, 0.48);
  const y = x.map(v => v * 0.25);
  const raw = masterStereo(x, y);
  const filtered = masterStereo(x, y, { deEsser: true });
  assert.ok(rms(filtered.left) < 0.65 * rms(raw.left));
  assert.ok(Math.abs(rms(filtered.left) / rms(filtered.right) - 4) < 0.01);
});

test('WSOLA bypasses only short or near-unity clips and validates rates and sample type', () => {
  const clip = new Int16Array(3600);
  const short = clip.subarray(0, 3599);
  assert.equal(timeStretchPcm(short, 1.35), short);
  assert.equal(timeStretchPcm(clip, 1.019), clip);
  assert.equal(timeStretchPcm(clip, 0.981), clip);
  assert.equal(timeStretchPcm(clip, 1), clip);
  assert.notEqual(timeStretchPcm(clip, 1.02), clip);
  assert.throws(() => timeStretchPcm(new Float32Array(1), 1.1), TypeError);
  for (const rate of [1.351, 0.799, NaN, Infinity, '1.2', null]) assert.throws(() => timeStretchPcm(clip, rate), RangeError);
});

test('WSOLA silence remains silent, including the first eligible length and non-hop multiples', () => {
  for (const n of [3600, 3601, 4801, 24917]) {
    for (const x of [0.8, 1.35]) {
      const samples = timeStretchPcm(new Int16Array(n), x);
      assert.equal(samples.length, Math.round(n / x));
      assert.ok(samples.every(v => v === 0));
    }
  }
});

// Estimate fundamental using interpolated positive zero crossings. Isolated
// glitches would also perturb the cycle count, not just the amplitude.
function fundamental(x) {
  const edges = [];
  for (let i = 1; i < x.length - 96; i++) {
    if (x[i - 1] < 0 && x[i] >= 0) edges.push(i - x[i] / (x[i] - x[i - 1]));
  }
  return (edges.length - 1) * sr / (edges.at(-1) - edges[0]);
}

for (const rate of [0.80, 0.85, 0.95, 1.1, 1.2, 1.3, 1.35]) {
  test('WSOLA ×' + rate + ' preserves pitch and hits the target length without clipping', t => {
    const input = pcm(tone(440, 0.88, 24017));
    const original = input.slice();
    const output = timeStretchPcm(input, rate);
    assert.deepEqual(input, original);
    assert.equal(output.length, Math.round(input.length / rate));
    assert.ok(output.every(sample => Math.abs(sample) <= 28836));
    assert.ok(output.every((sample, i) => i === 0 || Math.abs(sample - output[i - 1]) < 3800));
    assert.ok(Math.abs(rms(output) / rms(input) - 1) < 0.015);
    const hz = fundamental(output);
    assert.ok(Math.abs(hz - 440) < 0.25);
    t.diagnostic(output.length + ' samples, ' + hz.toFixed(4) + ' Hz, no clipping');
  });
}
