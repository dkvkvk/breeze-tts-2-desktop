'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { trimEdges } = require('../../src/ui/microphone');
const { encodeWav } = require('../../src/ui/audio');

test('microphone cleanup pads edges and preserves internal pauses', () => {
  const rate = 48000;
  const samples = new Float32Array(rate * 3);
  samples.fill(0.1, rate / 2, rate);
  samples.fill(-0.1, rate * 2, rate * 2.5);
  const output = trimEdges(samples, rate);
  assert.equal(output.length, rate * 2.16);
  assert.equal(output[0], 0);
  assert.equal(output.at(-1), 0);
  assert.ok(output[rate / 4] > 0);
  assert.equal(output[rate], 0);
  assert.ok(output[rate * 2] < 0);
});

test('completely silent clips and isolated clicks are not offered for cloning', () => {
  const clean = new Float32Array(24000);
  assert.equal(trimEdges(clean, 24000).length, 0);
  clean[8400] = 0.7;
  assert.equal(trimEdges(clean, 24000).length, 0);
});

test('prepared microphone samples use mono 24k PCM WAV encoding', async () => {
  const raw = new Float32Array(24000).fill(-0.1);
  const buffer = await encodeWav(trimEdges(raw, 24000)).arrayBuffer();
  const dv = new DataView(buffer);
  assert.equal(dv.getUint16(20, true), 1);
  assert.equal(dv.getUint16(22, true), 1);
  assert.equal(dv.getUint32(24, true), 24000);
  assert.equal(dv.getUint16(34, true), 16);
  assert.equal(dv.getUint32(40, true), 48000);
});

test('worklet batches synthetic input, flushes partial batches, and never echoes input', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  let Recorder;
  const messages = [];
  class Worklet {
    constructor() {
      this.port = { postMessage(data) { messages.push(data); } };
    }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../src/ui/mic-worklet.js'), 'utf8'), {
    AudioWorkletProcessor: Worklet, registerProcessor(name, processor) {
      assert.equal(name, 'voicetrack-recorder');
      Recorder = processor;
    }
  });
  const rec = new Recorder();
  const channel = new Float32Array(128).fill(0.2);
  const output = new Float32Array(128);
  for (let n = 0; n < 17; n++) assert.equal(rec.process([[channel]], [[output]]), true);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].samples.length, 2048);
  assert.equal(messages[0].samples[0], channel[0]);
  assert.ok(output.every(sample => sample === 0));
  rec.port.onmessage({ data: { stop: true } });
  assert.equal(messages[1].samples.length, 128);
  assert.equal(messages[2].done, true);
  assert.equal(rec.process([[channel]], [[output]]), false);
});
