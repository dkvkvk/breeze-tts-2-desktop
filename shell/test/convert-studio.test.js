'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { presets, position, validate, waveform, run } = require('../../src/ui/convert-ui');
const files = ['一.wav', '二.MP3', '三.m4a', '四.flac', '五.ogg'].map(name => ({ name, size: 64 }));
test('conversion presets link articulation with temperature in the intended direction', () => {
  const p = Object.values(presets);
  assert.deepEqual(p.map(t => t.keep), [12, 6, 0]);
  assert.deepEqual(p.map(t => t.temperature), [0.2, 0.3, 0.5]);
});
test('A/B tracks retain normalized playhead and clamp unavailable durations', () => {
  assert.equal(position(1, 4, 6), 1.5);
  assert.equal(position(1.5, 6, 4), 1);
  assert.equal(position(5, 4, 6), 6);
  assert.equal(position(1, NaN, 6), 0);
});
test('waveform ignores a PCM WAV header and measures both polarities', () => {
  const data = new Int16Array(26).fill(32767);
  data.set([0, -32768, 16384, 0], 22);
  assert.deepEqual([...waveform(data.buffer, 2)], [1, 0.5]);
});
test('conversion accepts 20 known audio files but no empty or oversized inputs', () => {
  validate(Array(4).fill(files).flat());
  assert.throws(() => validate(Array(21).fill(files[0])));
  for (const f of [{ name: 'a.wav', size: 0 }, { name: 'a.wav', size: 32 * 1048576 + 1 }, { name: 'b.txt', size: 1 }]) {
    assert.throws(() => validate([f]));
  }
});
test('stopping a serial conversion keeps completed archives and skips the next take', async () => {
  const task = new AbortController();
  const saved = [];
  let attempts = 0;
  const result = await run(files, task.signal, async f => {
    if (++attempts === 2) task.abort();
    return { name: f.name };
  }, async r => saved.push(r.name), () => {});
  assert.deepEqual(saved, ['一.wav']);
  assert.equal(result.length, 1);
  assert.equal(attempts, 2);
});
test('one failed decode does not abort the queue, archive failures remain downloadable', async () => {
  const result = await run(files, new AbortController().signal, async f => {
    if (f === files[1]) throw new Error('unreadable fixture');
    return { name: f.name };
  }, async r => { if (r.name === '三.m4a') throw new Error('offline'); return true; }, () => {});
  assert.deepEqual(result.map(r => r.item), [true, null, true, true]);
});
