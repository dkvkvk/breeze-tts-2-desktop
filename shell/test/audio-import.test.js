'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const audioSource = fs.readFileSync(require.resolve('../../src/ui/audio'), 'utf8');

// Exercise prepare(), keeping Web Audio isolated and at 24 kHz so no mock resampling is needed.
async function prepare(planes, limit) {
  const buffers = [];
  class AudioBuffer {
    constructor({ numberOfChannels, sampleRate, length }) {
      Object.assign(this, { numberOfChannels, sampleRate, length, duration: length / sampleRate });
      this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
      this.reads = new Array(numberOfChannels).fill(0);
      buffers.push(this);
    }
    getChannelData(c) { this.reads[c]++; return this.channels[c]; }
    copyToChannel(samples, c) { this.channels[c].set(samples); }
  }
  const decoded = new AudioBuffer({ numberOfChannels: planes.length, sampleRate: 24000, length: planes[0].length });
  planes.forEach((plane, c) => decoded.copyToChannel(plane, c));
  class AudioContext {
    decodeAudioData() { return Promise.resolve(decoded); }
    close() {}
  }
  class OfflineAudioContext {
    createBuffer(numberOfChannels, length, sampleRate) {
      return new AudioBuffer({ numberOfChannels, length, sampleRate });
    }
    createBufferSource() { return this.source = { connect() {}, start() {} }; }
    startRendering() { return Promise.resolve(this.source.buffer); }
  }
  const window = { AudioContext };
  vm.runInNewContext(audioSource, { window, OfflineAudioContext, AudioBuffer, Blob });
  const result = await window.BreezeAudio.prepare(new Blob(['fixture']), limit);
  const frames = limit ? Math.min(decoded.length, Math.floor(24000 * limit)) : decoded.length;
  const expected = Float32Array.from({ length: frames }, (_, i) =>
    decoded.channels.reduce((sum, channel) => sum + channel[i], 0) / planes.length);
  assert.deepEqual(buffers.at(-1).channels[0], expected);
  assert.equal(result.seconds, frames / 24000);
  assert.equal(result.trimmed, frames < decoded.length);
  assert.equal(result.bytes, 44 + 2 * frames);
  assert.deepEqual(await result.blob.arrayBuffer(), await window.BreezeAudio.encodeWav(expected).arrayBuffer());
  return buffers;
}

test('mono import forwards the decoded buffer without allocating a new mix', async () => {
  const buffers = await prepare([[1, -0.25, 0, -1]]);
  assert.equal(buffers.length, 1);
});

test('stereo import reads each channel once and keeps opposite-phase cancellation', async () => {
  const [source] = await prepare([[1, 0, -0.5, -1], [-1, 0.75, -0.5, 1]]);
  assert.deepEqual(source.reads, [1, 1]);
});

test('trimmed multichannel import sums in source order before rounding to float32', async () => {
  const [decoded, trimmed] = await prepare([
    [1, -1, 0.25, 1], [2 ** -25, 0, 0.75, 1], [-1, -1, 0, 1],
    [0, 0, 0.75, 1], [0, -1, 0.25, 1], [0, -1, 0, 1]
  ], 3 / 24000);
  assert.deepEqual(decoded.reads, [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(trimmed.reads, [1, 1, 1, 1, 1, 1]);
});
