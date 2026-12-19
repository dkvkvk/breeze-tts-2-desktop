'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inspect, overview, select, firstSentence, rate } = require('../../src/ui/clone-reference');
const { encodeWav } = require('../../src/ui/audio');
const tone = (duration, gain = 0.25) => Float32Array.from({ length: duration * rate },
  (_, i) => gain * Math.sin(i * 2 * Math.PI * 220 / rate) * (0.75 + 0.25 * Math.sin(i / 2000)));

test('clean speech-like signal, low gain, silence and sustained clipping have distinct guidance', () => {
  assert.deepEqual(inspect(tone(4)).issues, []);
  assert.match(inspect(tone(5, 0.01)).issues.join(), /音量偏低/);
  const silence = new Float32Array(4 * rate);
  assert.match(inspect(silence).issues.join(), /接近静音/);
  assert.equal(overview(silence).suggestion, null);
  const clipped = tone(4);
  clipped[0] = 1;
  assert.deepEqual(inspect(clipped).issues, []);
  clipped.fill(-1, 200, 400);
  assert.match(inspect(clipped).issues.join(), /削波/);
});

test('finds long gaps and a useful range beyond the first 30 seconds without editing source samples', async () => {
  const original = new Float32Array(41 * rate);
  original.set(tone(6), 33 * rate);
  const before = original.slice();
  const { suggestion: [start, end] } = overview(original);
  assert.ok(start >= 32 && start <= 33 && end >= 39 && end <= 40);
  assert.deepEqual(inspect(select(original, start, end)).issues, []);
  assert.match(inspect(select(original, 30, 39)).issues.join(), /静音 3\.0 秒/);
  const clip = select(original, 33, 39);
  assert.deepEqual(await encodeWav(clip).arrayBuffer(), await encodeWav(tone(6)).arrayBuffer());
  assert.deepEqual(original, before);
});

test('enforces the 30s limit and valid bounds, but the 3–15s guidance is advisory', () => {
  const samples = tone(32);
  for (const [a, b] of [[0, 31], [0, 0], [3, 2], [-0.1, 2], [32, 33], [NaN, 3], [0, Infinity]]) {
    assert.throws(() => select(samples, a, b), /范围|30 秒/);
  }
  for (const length of [2, 16, 30]) assert.match(inspect(select(samples, 0, length)).issues.join(), /3–15/);
  for (const length of [3, 15]) assert.deepEqual(inspect(select(samples, 0, length)).issues, []);
  assert.throws(() => overview(new Float32Array()), /为空/);
});

test('trial starts with one bounded sentence, preserving closing quotes and decimal numbers', () => {
  assert.equal(firstSentence('  “出发吗？”好。'), '“出发吗？”');
  assert.equal(firstSentence('It is 2.5 km. Shall we walk?'), 'It is 2.5 km.');
  assert.equal(firstSentence('第一行\n第二行'), '第一行');
  assert.equal(firstSentence('🙂'.repeat(90)), '🙂'.repeat(80));
  assert.equal(firstSentence('   '), '');
});
