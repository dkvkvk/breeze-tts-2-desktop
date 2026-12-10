'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { start } = require('../server');
const { alignSrt, measureLoudness, mixMaster, pcm24kWav, truePeak, wavFromPcm } = require('../audio-export');
const zip = require('../../src/ui/audio');

const sr = 24000;
const tone = (freq, gain, secs) =>
  Float32Array.from({ length: Math.round(secs * sr) }, (_, i) => gain * Math.sin(2 * Math.PI * i * freq / sr));
const srt = '1\n00:00:00,200 --> 00:00:01,000\n主角重逢\n';
const wav = samples => {
  const pcm = Buffer.alloc(samples.length * 2);
  samples.forEach((value, i) => pcm.writeInt16LE(Math.round(value * 32767), 2 * i));
  return wavFromPcm(pcm);
};

test('K-weighted normalization reaches both targets and 80 Hz high-pass rejects rumble', () => {
  const source = tone(997, 0.05, 1);
  for (const [preset, expected] of [['audiobook', -18], ['podcast', -16]]) {
    const { mix } = mixMaster(source, null, { preset });
    assert.ok(Math.abs(measureLoudness(mix) - expected) < 0.15);
  }
  const { mix } = mixMaster(tone(20, 0.005, 1), null, { preset: 'audiobook' });
  assert.ok(truePeak(mix) < -39);
  assert.equal(measureLoudness(new Float32Array(sr)), -Infinity);
});

test('look-ahead soft knee contains impulses and inter-sample peaks without latency', () => {
  const source = tone(6000, 0.75, 1);
  for (let i = 0; i < source.length; i++) {
    source[i] = Math.sin(Math.PI / 4 + Math.PI * i / 2) * 1.2;
  }
  const { mix } = mixMaster(source, tone(6000, 1, 1), { musicDb: 0, duckDb: 0, fadeSec: 0 });
  assert.equal(mix.length, source.length);
  assert.equal(truePeak(mix) <= -1, true, truePeak(mix));
  assert.ok(Math.abs(mix[100]) > 0.1);
  assert.ok(mix.every(value => Number.isFinite(value) && Math.abs(value) < 1));
});

test('ducking attacks, recovers and fades while offsetting subtitles only for music intro', () => {
  const voice = new Float32Array(sr * 4);
  voice.set(tone(700, 0.2, 1), sr);
  const music = tone(220, 0.4, 1.1);
  const { leading, mix, musicTrack } = mixMaster(voice, music, {
    introSec: 0.5, attackMs: 20, releaseMs: 100, fadeSec: 0.5, duckDb: -18
  }, true);
  const peak = time => musicTrack.subarray(sr * time, sr * (time + 0.1)).reduce((max, x) => Math.max(max, Math.abs(x)), 0);
  assert.equal(leading, 12000);
  assert.equal(mix.length, voice.length + leading);
  assert.ok(peak(1.9) < peak(1) * 0.35);
  assert.ok(peak(3.3) > peak(1) * 0.9);
  assert.ok(peak(4.39) < peak(1) * 0.25);
  assert.match(alignSrt(srt, leading), /00:00:00,700 --> 00:00:01,500\n主角重逢/);
  assert.equal(alignSrt(srt, 0), srt);
});

test('desktop master worker exports authenticated WAV, MP3 and synchronized stems ZIP', async t => {
  const { port, server } = await start({
    port: 32294, desktopToken: 'master-test-token', uiDir: path.resolve(__dirname, '../../src/ui')
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = 'http://127.0.0.1:' + port + '/local/audio-export';
  const voice = wav(tone(800, 0.1, 1));
  const music = wav(tone(280, 0.2, 0.5));
  const trackZip = zip.buildZip([{ name: '01-旁白.wav', data: voice }]);
  function form(format) {
    const body = new FormData();
    body.set('options', JSON.stringify({ preset: 'audiobook', introSec: 0.3 }));
    body.set('format', format);
    body.set('srt', srt);
    body.set('voice', new Blob([voice]), 'voice.wav');
    body.set('music', new Blob([music]), 'music.wav');
    if (format === 'zip') body.set('stems', trackZip, 'stems.zip');
    return body;
  }
  assert.equal((await fetch(url, { method: 'POST', body: form('wav') })).status, 403);
  const request = async format => {
    const response = await fetch(url, { method: 'POST', headers: { 'X-VoiceTrack-Desktop': 'master-test-token' }, body: form(format) });
    if (!response.ok) assert.fail(await response.text());
    return response;
  };
  const expectedPcmBytes = 1.3 * sr * 2;
  assert.equal(pcm24kWav(Buffer.from(await (await request('wav')).arrayBuffer())).length, expectedPcmBytes);
  assert.equal((await request('mp3')).headers.get('content-type'), 'audio/mpeg');
  const archive = await (await request('zip')).arrayBuffer();
  const entries = await zip.zipEntries(archive);
  assert.deepEqual(entries.map(e => e.name), ['00-master.wav', 'chapter.srt', 'music.wav', '01-旁白.wav']);
  for (const entry of entries.filter(e => e.name.endsWith('.wav'))) {
    assert.equal(pcm24kWav(Buffer.from(await zip.readEntry(archive, entry))).length, expectedPcmBytes);
  }
  assert.match(new TextDecoder().decode(await zip.readEntry(archive, entries[1])), /00:00:00,500 --> 00:00:01,300/);
});
