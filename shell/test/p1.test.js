'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const backend = require('../backend');
const { start: startServer } = require('../server');
const longform = require('../../src/ui/longform');
const chapter = require('../../src/ui/chapter');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTonePcm(samples, amplitude = 8000, freq = 440) {
  const out = new Int16Array(samples);
  for (let i = 0; i < samples; i++) {
    out[i] = Math.round(amplitude * Math.sin(2 * Math.PI * freq * i / longform.sampleRate));
  }
  return new Uint8Array(out.buffer);
}

test('server enforces Host/Origin, desktopToken on /local/*, body size limit, and safe static paths', { timeout: 5000 }, async t => {
  const dataRoot = makeTempDir('voicetrack-sec-');
  const uiDir = path.join(dataRoot, 'ui');
  const siblingDir = path.join(dataRoot, 'ui-secret');
  fs.mkdirSync(uiDir, { recursive: true });
  fs.mkdirSync(siblingDir, { recursive: true });
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<h1>ok</h1>');
  fs.writeFileSync(path.join(siblingDir, 'leak.txt'), 'secret');

  const desktopToken = 'desktop-secret-token-1234567890';
  const mockBackend = {
    getPaths: () => ({ dataRoot, srvPort: 1, modelPath: 'demo.gguf', modelsDir: dataRoot }),
    status: () => ({ serverReady: true, downloading: false }),
    listModels: () => [],
    CATALOG: [],
    MIRRORS: [],
    getRuntimeSettings: () => ({ device: 'auto' }),
    setRuntimeSettings: body => ({ ok: body.device === 'cpu' || body.device === 'auto', device: body.device })
  };

  const { server, port } = await startServer({
    port: 32410, srvPort: 1, uiDir, backend: mockBackend, desktopToken
  });
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + port;

  // Missing desktop token on /local/* -> 403
  assert.equal((await fetch(base + '/local/status')).status, 403);
  assert.equal((await fetch(base + '/local/quit', { method: 'POST' })).status, 403);

  // Valid desktop token -> 200
  const okStatus = await fetch(base + '/local/status', { headers: { 'X-VoiceTrack-Desktop': desktopToken } });
  assert.equal(okStatus.status, 200);

  // Cross-site Origin -> 403 even on /api/* or with token
  const csrfApi = await fetch(base + '/api/health', { headers: { Origin: 'https://evil.example' } });
  assert.equal(csrfApi.status, 403);
  const csrfLocal = await fetch(base + '/local/status', {
    headers: { Origin: 'https://evil.example', 'X-VoiceTrack-Desktop': desktopToken }
  });
  assert.equal(csrfLocal.status, 403);

  // DNS rebinding via spoofed Host -> 403
  const rebindStatus = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: '/local/status', method: 'GET',
      headers: { Host: 'evil.attacker:' + port, 'X-VoiceTrack-Desktop': desktopToken }
    }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(rebindStatus, 403);

  // Oversized body (> 1 MB) -> 413
  const bigRes = await fetch(base + '/local/design-presets', {
    method: 'POST',
    headers: {
      'X-VoiceTrack-Desktop': desktopToken,
      'Content-Type': 'application/json'
    },
    body: 'x'.repeat(1024 * 1024 + 64)
  });
  assert.equal(bigRes.status, 413);

  // Malformed percent-encoding -> 400
  assert.equal((await fetch(base + '/%E0%A4%A')).status, 400);

  // Sibling prefix path traversal (/../ui-secret/leak.txt) -> 403
  const travStatus = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: '/..%2Fui-secret%2Fleak.txt', method: 'GET'
    }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(travStatus, 403);
});

test('audio post-processing trims silence, fades edges, levels loudness, and keeps WAV/SRT synced', async () => {
  const sr = longform.sampleRate;
  // Build clip 1: 0.5s leading silence + 0.5s quiet tone + 0.5s trailing silence
  const lead = new Uint8Array(sr * 0.5 * 2);
  const quietTone = makeTonePcm(sr * 0.5, 1600, 440);
  const trail = new Uint8Array(sr * 0.5 * 2);
  const clip1 = { chunks: [lead, quietTone, trail], samples: Math.floor(sr * 1.5), text: '第一句。', speakerId: 'narrator' };

  // Build clip 2: 0.5s loud tone with no silence
  const loudTone = makeTonePcm(sr * 0.5, 22000, 440);
  const clip2 = { chunks: [loudTone], samples: Math.floor(sr * 0.5), text: '第二句。', speakerId: 'role-1' };

  const processed = longform.processTimeline([clip1, clip2], sr * 0.25, {
    trimSilence: true,
    normalize: true,
    fadeMs: 10,
    turnGapSamples: sr * 0.5
  });

  // Clip 1 should have been significantly trimmed from 1.5s down to ~0.58s (0.5s tone + 80ms margins)
  assert.ok(processed.completed[0].samples < sr * 0.75, 'leading and trailing silence should be trimmed');
  assert.ok(processed.completed[0].samples >= sr * 0.5, 'active tone must be preserved');

  // Edge fade-in/out zeroes the exact boundary samples
  const c1Pcm = new Int16Array(
    processed.completed[0].chunks[0].buffer,
    processed.completed[0].chunks[0].byteOffset,
    processed.completed[0].samples
  );
  assert.equal(c1Pcm[0], 0);
  assert.equal(c1Pcm[c1Pcm.length - 1], 0);

  // Speaker change should use turnGapSamples (0.5s) instead of default 0.25s
  assert.equal(processed.completed[1].start, processed.completed[0].samples + sr * 0.5);

  // WAV data size must match processed.samples * 2 exactly
  const wavBuf = Buffer.from(await longform.wav(processed.completed, processed.gapSamples).arrayBuffer());
  assert.equal(wavBuf.readUInt32LE(40), processed.samples * 2);

  // Peak must keep ~ -1 dBFS broadcast headroom (<= 0.90 full scale)
  let maxSample = 0;
  for (let i = 44; i < wavBuf.length; i += 2) {
    const a = Math.abs(wavBuf.readInt16LE(i));
    if (a > maxSample) maxSample = a;
  }
  assert.ok(maxSample <= Math.round(0.90 * 32768), 'peak should stay below -1 dBFS headroom, got ' + maxSample);

  // SRT must align with the trimmed start/end timestamps
  const srtText = longform.srt(processed.completed);
  const expectedStartMs = Math.floor(processed.completed[1].start * 1000 / sr);
  const pad = (v, w = 2) => String(v).padStart(w, '0');
  const expectedStamp = '00:00:' + pad(Math.floor(expectedStartMs / 1000)) + ',' + pad(expectedStartMs % 1000, 3);
  assert.ok(srtText.includes(expectedStamp + ' --> '), 'SRT timestamp should match trimmed WAV timeline');
});

test('SRT smart line splitting breaks long text on punctuation with monotonic timestamps', () => {
  const sr = longform.sampleRate;
  const clip = {
    chunks: [new Uint8Array(sr * 6 * 2)],
    samples: sr * 6,
    start: 0,
    text: '雨停之后，车站里只剩下一盏昏黄的灯，远处的钟楼慢慢敲响了十二下。'
  };

  // Default behavior unchanged
  const raw = longform.srt([clip]);
  assert.equal(raw.trim().split('\r\n\r\n').length, 1);

  // Split with maxLineChars = 15
  const split = longform.srt([clip], { maxLineChars: 15 });
  const blocks = split.trim().split('\r\n\r\n');
  assert.ok(blocks.length >= 3, 'should split into at least 3 short cues');

  let prevEnd = 0;
  for (let i = 0; i < blocks.length; i++) {
    const [idx, range, text] = blocks[i].split('\r\n');
    assert.equal(Number(idx), i + 1);
    assert.ok(Array.from(text).length <= 15, 'line exceeds 15 chars: ' + text);
    const m = /^00:00:(\d{2}),(\d{3}) --> 00:00:(\d{2}),(\d{3})$/.exec(range);
    assert.ok(m, 'valid timestamp format: ' + range);
    const sMs = Number(m[1]) * 1000 + Number(m[2]);
    const eMs = Number(m[3]) * 1000 + Number(m[4]);
    assert.ok(sMs >= prevEnd, 'start must not overlap previous end');
    assert.ok(eMs > sMs, 'end must be after start');
    prevEnd = eMs;
  }
  assert.equal(prevEnd, 6000);

  // Speaker-prefix comma should break cleanly instead of leaving a 3-char orphan ("了吗？")
  const dialogueLines = longform.splitSubtitleText('林夏：周明，末班渡船真的不会再来了吗？', 16);
  assert.deepEqual(dialogueLines, ['林夏：周明，', '末班渡船真的不会再来了吗？']);

  // Pure unpunctuated text should balance instead of leaving a tiny 2-char orphan tail
  const unpunctuated = longform.splitSubtitleText('一二三四五六七八九十甲乙丙丁戊己庚辛', 16);
  assert.equal(unpunctuated.length, 2);
  assert.ok(Array.from(unpunctuated[1]).length >= 4, 'tail should not be an orphan: ' + unpunctuated[1]);
});

test('runtime device setting persists across init and rejects invalid values', { timeout: 5000 }, t => {
  const dataRoot = makeTempDir('voicetrack-device-');
  t.after(() => {
    backend.stop(true);
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  backend.init({ runtime: dataRoot, dataRoot, srvPort: 18099 });
  assert.equal(backend.getRuntimeSettings().device, 'auto');

  const bad = backend.setRuntimeSettings({ device: 'invalid' });
  assert.equal(bad.ok, false);

  const setCpu = backend.setRuntimeSettings({ device: 'cpu' });
  assert.equal(setCpu.ok, true);
  assert.equal(setCpu.device, 'cpu');
  assert.equal(backend.status().device, 'cpu');

  // Re-initialize from same dataRoot to verify persistence on disk
  backend.init({ runtime: dataRoot, dataRoot, srvPort: 18099 });
  assert.equal(backend.getRuntimeSettings().device, 'cpu');
});

test('chapter partial export supports polish and maxChars query parameters cleanly', { timeout: 8000 }, async t => {
  const dataRoot = makeTempDir('voicetrack-chapter-p1-');
  const sr = longform.sampleRate;
  const desktopToken = 'desktop-p1-token-00000000000000';

  // Upstream returns 0.4s silence + 0.4s tone + 0.4s silence
  const sampleAudio = Buffer.concat([
    Buffer.alloc(sr * 0.4 * 2),
    Buffer.from(makeTonePcm(sr * 0.4, 5000, 330)),
    Buffer.alloc(sr * 0.4 * 2)
  ]);

  const upstream = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'audio/pcm' });
    res.end(sampleAudio);
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));

  const { server, port } = await startServer({
    port: 32450,
    srvPort: upstream.address().port,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    desktopToken,
    backend: {
      getPaths: () => ({ dataRoot, modelPath: 'demo.gguf', srvPort: upstream.address().port }),
      status: () => ({ modelPresent: true, serverReady: true, downloading: false })
    }
  });

  t.after(async () => {
    for (const s of [server, upstream]) {
      s.closeAllConnections();
      if (s.listening) await new Promise(resolve => s.close(resolve));
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const headers = { 'X-VoiceTrack-Desktop': desktopToken, 'Content-Type': 'application/json' };
  const createRes = await fetch('http://127.0.0.1:' + port + '/api/v1/jobs', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title: '后处理测试',
      pauseMs: 250,
      roles: [{ id: 'narrator', name: '旁白', voiceId: '', instruction: '' }],
      segments: [{ speakerId: 'narrator', text: '雨停之后，车站里只剩下一盏昏黄的灯，远处的钟楼慢慢敲响了。' }]
    })
  });
  assert.equal(createRes.status, 202);
  const { id } = await createRes.json();

  // Wait for completion (streamed WAV write)
  let state = '';
  for (let i = 0; i < 100; i++) {
    const j = await (await fetch('http://127.0.0.1:' + port + '/api/v1/jobs/' + id, { headers })).json();
    state = j.state;
    if (state === 'complete') break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(state, 'complete');

  // Streamed artifact WAV should match unpolished size (1.2s * 24000 * 2 + 44)
  const rawWav = Buffer.from(await (await fetch('http://127.0.0.1:' + port + '/api/v1/jobs/' + id + '/artifacts/chapter.wav', { headers })).arrayBuffer());
  assert.equal(rawWav.readUInt32LE(40), sampleAudio.length);

  // Polished partial WAV should be shorter due to silence trimming
  const polishedWav = Buffer.from(await (await fetch('http://127.0.0.1:' + port + '/api/v1/jobs/' + id + '/partial/chapter.wav?polish=1', { headers })).arrayBuffer());
  assert.ok(polishedWav.readUInt32LE(40) < sampleAudio.length, 'polished WAV should trim silence');

  // Split SRT should produce multiple short cues
  const splitSrt = await (await fetch('http://127.0.0.1:' + port + '/api/v1/jobs/' + id + '/partial/chapter.srt?polish=1&maxChars=12', { headers })).text();
  assert.ok(splitSrt.trim().split('\r\n\r\n').length >= 3, 'SRT should split into multiple cues');
});
