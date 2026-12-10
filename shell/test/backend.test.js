'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const pkg = require('../package.json');
const backend = require('../backend');
const { start: startServer } = require('../server');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listenServer(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function waitUntil(check, timeoutMs = 8000, stepMs = 30) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
  assert.fail('Condition did not become true within ' + timeoutMs + ' ms');
}

test('VERSION matches package.json and findFreePortPair avoids busy HTTP or WS ports', { timeout: 5000 }, async t => {
  assert.equal(backend.VERSION, pkg.version);

  const blocker = net.createServer();
  const occupied = await listenServer(blocker, 0);
  t.after(() => new Promise(resolve => blocker.close(resolve)));

  // Requesting starting at occupied port must skip it.
  const free1 = await backend.findFreePortPair(occupied, 20);
  assert.notEqual(free1, occupied);
  assert.notEqual(free1 + 1, occupied);

  // Requesting starting at occupied - 1 must also skip because port + 1 is busy.
  if (occupied > 1024) {
    const free2 = await backend.findFreePortPair(occupied - 1, 20);
    assert.notEqual(free2, occupied - 1);
    assert.notEqual(free2 + 1, occupied);
  }
});

test('backend.start keeps starting=true while booting and guards against missing binary', { timeout: 5000 }, async t => {
  const dataRoot = makeTempDir('voicetrack-backend-start-');
  const runtime = makeTempDir('voicetrack-runtime-empty-');
  t.after(() => {
    backend.stop(true);
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(runtime, { recursive: true, force: true });
  });

  const modelFile = path.join(dataRoot, 'models', 'demo.gguf');
  fs.mkdirSync(path.dirname(modelFile), { recursive: true });
  fs.writeFileSync(modelFile, 'gguf-stub');

  backend.init({ runtime, dataRoot, srvPort: 18099 });
  backend.start();
  const missingStatus = backend.status();
  assert.equal(missingStatus.starting, false);
  assert.equal(missingStatus.crashed, true);

  // Create a dummy executable path so start() enters the async launch phase
  // and verify starting stays true (not cleared by internal stop(true)).
  const fakeExe = path.join(runtime, 'breeze-server.exe');
  fs.writeFileSync(fakeExe, '');
  backend.start();
  assert.equal(backend.status().starting, true);
  assert.equal(backend.status().crashed, false);
  backend.stop(true);
  assert.equal(backend.status().starting, false);
});

test('downloader falls back on stalled mirror and resumes via Range past 50% progress', { timeout: 10000 }, async t => {
  const dataRoot = makeTempDir('voicetrack-dl-test-');
  const savedMirrors = backend.MIRRORS.splice(0);
  const savedCatalog = backend.CATALOG.splice(0);
  const savedConfig = { ...backend.DL_CONFIG };

  const totalSize = 64 * 1024;
  const payload = Buffer.alloc(totalSize);
  for (let i = 0; i < totalSize; i++) payload[i] = i % 251;

  let stallHits = 0;
  let slowHits = 0;
  let fastRangeHeader = '';

  // Mirror 1: sends headers then stalls indefinitely (tests idle read timeout)
  const stallServer = http.createServer((req, res) => {
    stallHits++;
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': totalSize });
    res.write(payload.subarray(0, 1024));
  });

  // Mirror 2: sends past 50% immediately, then trickles below minSpeed (tests late slow-speed fallback)
  const slowServer = http.createServer((req, res) => {
    slowHits++;
    const rangeMatch = /^bytes=(\d+)-$/.exec(req.headers.range || '');
    const start = rangeMatch ? Number(rangeMatch[1]) : 0;
    const sixtyPct = Math.floor(totalSize * 0.6);
    if (start > 0) {
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Range': 'bytes ' + start + '-' + (totalSize - 1) + '/' + totalSize,
        'Content-Length': totalSize - start
      });
    } else {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': totalSize });
    }
    let cursor = start;
    if (cursor < sixtyPct) {
      res.write(payload.subarray(cursor, sixtyPct));
      cursor = sixtyPct;
    }
    const tick = setInterval(() => {
      if (res.destroyed || cursor >= totalSize) { clearInterval(tick); return; }
      const next = Math.min(cursor + 128, totalSize);
      res.write(payload.subarray(cursor, next));
      cursor = next;
    }, 60);
    res.once('close', () => clearInterval(tick));
  });

  // Mirror 3: fast server supporting Range
  const fastServer = http.createServer((req, res) => {
    fastRangeHeader = req.headers.range || '';
    const rangeMatch = /^bytes=(\d+)-$/.exec(fastRangeHeader);
    const start = rangeMatch ? Number(rangeMatch[1]) : 0;
    if (start > 0) {
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Range': 'bytes ' + start + '-' + (totalSize - 1) + '/' + totalSize,
        'Content-Length': totalSize - start
      });
      res.end(payload.subarray(start));
    } else {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': totalSize });
      res.end(payload);
    }
  });

  t.after(async () => {
    backend.stopDownload();
    backend.stop(true);
    backend.MIRRORS.splice(0, backend.MIRRORS.length, ...savedMirrors);
    backend.CATALOG.splice(0, backend.CATALOG.length, ...savedCatalog);
    Object.assign(backend.DL_CONFIG, savedConfig);
    for (const s of [stallServer, slowServer, fastServer]) {
      s.closeAllConnections();
      if (s.listening) await new Promise(resolve => s.close(resolve));
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const [p1, p2, p3] = await Promise.all([
    listenServer(stallServer),
    listenServer(slowServer),
    listenServer(fastServer)
  ]);

  backend.init({ runtime: dataRoot, dataRoot, srvPort: 18099 });
  backend.DL_CONFIG.sampleMs = 80;
  backend.DL_CONFIG.slowRounds = 2;
  backend.DL_CONFIG.minSpeed = 100 * 1024;
  backend.DL_CONFIG.idleTimeoutMs = 250;
  backend.DL_CONFIG.connectTimeoutMs = 2000;
  backend.DL_CONFIG.retryDelayMs = 30;

  backend.MIRRORS.push(
    { name: 'StallMirror', base: 'http://127.0.0.1:' + p1 + '/' },
    { name: 'SlowMirror', base: 'http://127.0.0.1:' + p2 + '/' },
    { name: 'FastMirror', base: 'http://127.0.0.1:' + p3 + '/' }
  );
  backend.CATALOG.push({ id: 'test-model', file: 'test-model.gguf', size: totalSize, label: 'Test', note: '' });

  const started = backend.startDownload('test-model', () => false);
  assert.equal(started.ok, true);

  await waitUntil(() => !backend.status().downloading, 8000);
  const st = backend.status();
  assert.equal(st.download.error, '');
  assert.ok(stallHits >= 1, 'should attempt stalled mirror first');
  assert.ok(slowHits >= 1, 'should fall back to slow mirror after idle timeout');
  assert.match(fastRangeHeader, /^bytes=\d+-$/, 'should resume via Range header on fast mirror');
  assert.ok(Number(fastRangeHeader.slice(6, -1)) >= Math.floor(totalSize * 0.6), 'should have switched after >50% progress');

  const dest = path.join(dataRoot, 'models', 'test-model.gguf');
  assert.equal(fs.existsSync(dest), true);
  assert.deepEqual(fs.readFileSync(dest), payload);
});

test('downloader discards oversized corrupt part file and retries cleanly', { timeout: 5000 }, async t => {
  const dataRoot = makeTempDir('voicetrack-dl-corrupt-');
  const savedMirrors = backend.MIRRORS.splice(0);
  const savedCatalog = backend.CATALOG.splice(0);
  const savedConfig = { ...backend.DL_CONFIG };

  const totalSize = 4096;
  const payload = Buffer.alloc(totalSize, 42);
  let requests = 0;

  const server = http.createServer((req, res) => {
    requests++;
    assert.equal(req.headers.range, undefined, 'oversized part should be removed before requesting');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': totalSize });
    res.end(payload);
  });

  t.after(async () => {
    backend.stopDownload();
    backend.stop(true);
    backend.MIRRORS.splice(0, backend.MIRRORS.length, ...savedMirrors);
    backend.CATALOG.splice(0, backend.CATALOG.length, ...savedCatalog);
    Object.assign(backend.DL_CONFIG, savedConfig);
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const port = await listenServer(server);
  backend.init({ runtime: dataRoot, dataRoot, srvPort: 18099 });
  backend.DL_CONFIG.retryDelayMs = 20;
  backend.MIRRORS.push({ name: 'GoodMirror', base: 'http://127.0.0.1:' + port + '/' });
  backend.CATALOG.push({ id: 'corrupt-test', file: 'corrupt-test.gguf', size: totalSize, label: 'Test', note: '' });

  // Pre-seed an oversized corrupt .part file
  const part = path.join(dataRoot, 'models', 'corrupt-test.gguf.part');
  fs.writeFileSync(part, Buffer.alloc(totalSize + 512, 1));

  backend.startDownload('corrupt-test', () => false);
  await waitUntil(() => !backend.status().downloading, 5000);
  assert.equal(backend.status().download.error, '');
  assert.equal(requests, 1);
  assert.deepEqual(fs.readFileSync(path.join(dataRoot, 'models', 'corrupt-test.gguf')), payload);
});

test('server follows dynamic backend srvPort, exposes /local/restart, and reports isBusy', { timeout: 5000 }, async t => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  const dynamicPort = await listenServer(upstream);
  let activePort = 1;
  let restarted = false;
  let downloading = false;

  const mockBackend = {
    getPaths: () => ({ dataRoot: os.tmpdir(), srvPort: activePort, modelPath: 'demo.gguf', modelsDir: os.tmpdir() }),
    status: () => ({ serverReady: true, downloading, serverPort: activePort }),
    restart: () => { restarted = true; activePort = dynamicPort; return { ok: true }; }
  };

  const { server, port, isBusy } = await startServer({
    port: 32310,
    srvPort: 1,
    desktopToken: 'backend-restart-test',
    uiDir: path.resolve(__dirname, '../../src/ui'),
    backend: mockBackend
  });

  t.after(async () => {
    for (const s of [server, upstream]) {
      s.closeAllConnections();
      if (s.listening) await new Promise(resolve => s.close(resolve));
    }
  });

  assert.equal(isBusy(), false);
  downloading = true;
  assert.equal(isBusy(), true);
  downloading = false;

  const restartRes = await fetch('http://127.0.0.1:' + port + '/local/restart', {
    method: 'POST', headers: { 'X-VoiceTrack-Desktop': 'backend-restart-test' }
  });
  assert.equal(restartRes.status, 200);
  assert.equal(restarted, true);

  // Proxy should now reach the updated dynamicPort returned by backend.getPaths().srvPort
  const health = await (await fetch('http://127.0.0.1:' + port + '/api/health')).json();
  assert.deepEqual(health, { ok: true, path: '/health' });
});
