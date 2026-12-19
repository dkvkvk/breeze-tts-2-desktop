'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once, EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createLogger } = require('../logger');
const { start } = require('../server');
const createMasterRoutes = require('../routes/master');
const { wavFromPcm } = require('../audio-export');
const { createOutputsStore } = require('../outputs');
const { storedZip } = require('../zip-stream');
const { applyLexicon } = require('../lexicon');
const core = require('../../src/ui/core');

const uiDir = path.resolve(__dirname, '../../src/ui');
const token = 'studio-local-test-token';
const auth = { 'X-VoiceTrack-Desktop': token };

function sandbox(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-studio-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

async function bind(t, options = {}) {
  const dataRoot = sandbox(t);
  const defaults = {
    uiDir, port: 0, desktopToken: token, pluginRegistryBases: [],
    backend: {
      getPaths: () => ({ dataRoot, logsDir: dataRoot, srvPort: 1 }),
      status: () => ({ version: '2.8.0', modelPresent: true, device: 'cpu', backend: 'CPU', serverPort: 1,
        modelPath: 'full-user-path.gguf', message: 'private manuscript sk-example' }),
      setRuntimeSettings: ({ device }) => ({ ok: device === 'cpu' })
    }
  };
  const { server, port } = await start({ ...defaults, ...options });
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const call = (route, init = {}) => fetch('http://127.0.0.1:' + port + route, { ...init, headers: { ...auth, ...init.headers } });
  return { call, dataRoot };
}

test('diagnostic logger drops secrets, paths, arbitrary events and manuscripts', t => {
  const directory = sandbox(t);
  const log = createLogger(directory);
  log.record('app-ready', { version: '2.8.0', durationMs: 252, apiKey: 'sk-test-auth',
    Authorization: 'Bearer test-auth', desktopToken: token, text: 'private manuscript', path: 'private.md' });
  log.record('plugin-install', { pluginId: 'sk-test-auth', version: 'Bearer test-auth' });
  log.record('private manuscript');
  const data = fs.readFileSync(path.join(directory, 'app.log'), 'utf8');
  assert.doesNotMatch(data, /sk-test|Bearer|Auth|desktopToken|private|studio-local/);
  assert.deepEqual(log.recent().map(({ time, ...fields }) => fields),
    [{ event: 'app-ready', version: '2.8.0', durationMs: 252 }, { event: 'plugin-install' }]);
});

test('diagnostic logger caps each file, keeps two rotations and returns newest events in order', t => {
  const directory = sandbox(t);
  const log = createLogger(directory, 300);
  for (let i = 0; i < 40; i++) log.record('engine-exit', { exitCode: i, reason: 'process-exit' });
  const names = fs.readdirSync(directory);
  assert.deepEqual(names, ['app.log', 'app.log.1', 'app.log.2']);
  assert.ok(names.every(name => fs.statSync(path.join(directory, name)).size <= 300));
  assert.deepEqual(log.recent(5).map(item => item.exitCode), [35, 36, 37, 38, 39]);
});

test('diagnostic report bounds history and ignores malformed or foreign log lines', t => {
  const directory = sandbox(t);
  const log = createLogger(directory);
  for (let i = 0; i < 212; i++) log.record('engine-exit', { exitCode: i });
  fs.appendFileSync(path.join(directory, 'app.log'), '{"malformed":\nsecret-in-local-file\n');
  const last = log.recent(210);
  assert.equal(last.length, 200);
  assert.deepEqual([last[0].exitCode, last.at(-1).exitCode], [12, 211]);
  assert.equal(log.recent(0).length, 0);
});

const protectedRoutes = [
  ['model lifecycle', ['/local/status', '/local/models', '/local/restart', '/local/runtime', '/local/runtime-settings',
    '/local/model-use', '/local/download', '/local/download-stop', '/local/quit', '/local/pick-model', '/local/voices-dir',
    '/local/logs-dir', '/local/voices/test']],
  ['dictionary and presets', ['/local/lexicon', '/local/lexicon/preview', '/local/lexicon/templates', '/local/design-presets', '/local/cast-sheets']],
  ['master and outputs', ['/local/master', '/local/audio-export', '/local/outputs', '/local/outputs-dir',
    '/local/outputs/zip', '/local/outputs/example/audio', '/local/outputs/example/srt', '/local/outputs/example/waveform', '/local/outputs/example/reveal']],
  ['plugins, updates and diagnostics', ['/local/plugins', '/local/plugins/install', '/local/plugins/toggle', '/local/plugins/test',
    '/plugins/ai-director/panel.js', '/plugins/ai-director/api/projects', '/local/update', '/local/open-release', '/local/diagnostics']]
];
for (const [group, routes] of protectedRoutes) {
  test(group + ' endpoints require the desktop token before dispatch', async t => {
    const { call } = await bind(t);
    for (const route of routes) {
      const result = await call(route, { headers: { 'X-VoiceTrack-Desktop': 'wrong-token' } });
      assert.equal(result.status, 403, route);
      assert.equal(result.headers.get('x-content-type-options'), 'nosniff', route);
      assert.match(result.headers.get('content-security-policy'), /object-src 'none';.*frame-ancestors 'none'/);
      await result.arrayBuffer();
    }
  });
}

test('diagnostics exposes only public fields and rejects mutation methods', async t => {
  const { call, dataRoot } = await bind(t);
  createLogger(dataRoot).record('engine-ready', { device: 'cpu', durationMs: 134 });
  const res = await call('/local/diagnostics');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const report = await res.json();
  assert.equal(report.environment.version, '2.8.0');
  assert.equal(report.engine.modelInstalled, true);
  assert.equal(report.engine.device, 'cpu');
  assert.equal(report.logs[0].durationMs, 134);
  assert.doesNotMatch(JSON.stringify(report), /full-user|private|sk-example/);
  assert.equal((await call('/local/diagnostics', { method: 'POST' })).status, 405);
});

test('model actions reject malformed and non-object request bodies', async t => {
  const { call } = await bind(t);
  for (const body of ['null', '[]', 'true', '{"device"']) {
    assert.equal((await call('/local/runtime', { method: 'POST', body })).status, 400);
    assert.equal((await call('/local/model-use', { method: 'POST', body })).status, 400);
  }
  assert.equal((await call('/local/runtime', { method: 'POST', body: '{"device":"gpu"}' })).status, 400);
  assert.equal((await call('/local/runtime-settings', { method: 'POST', body: '{"device":"cpu","restart":true}' })).status, 200);
  assert.equal((await call('/local/status', { method: 'POST' })).status, 404);
});

test('model picker holds the foreground lock and releases it on cancellation', async t => {
  let release;
  const submitted = new Promise(resolve => { release = resolve; });
  let entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const { call } = await bind(t, { hooks: { pickModel: () => { entered(); return submitted; } } });
  const first = call('/local/pick-model', { method: 'POST' });
  await waiting;
  for (const route of ['/local/pick-model', '/local/restart', '/local/runtime', '/local/model-use']) {
    assert.equal((await call(route, { method: 'POST' })).status, 409, route);
  }
  release(false);
  assert.equal((await (await first).json()).ok, false);
  assert.equal((await call('/local/runtime', { method: 'POST', body: '{"device":"cpu"}' })).status, 200);
});

test('dictionary validates previews, scopes and streamed limits', async t => {
  const { call } = await bind(t);
  const post = (route, body) => call('/local/lexicon' + route, { method: 'POST', body });
  assert.equal((await post('/preview', '{"text":42}')).status, 400);
  assert.equal((await post('', '{"pattern":"行长","replacement":"航长","scope":"other"}')).status, 400);
  assert.equal((await post('/preview', JSON.stringify({ text: 'a'.repeat(1024 * 1024) }))).status, 413);
  assert.equal((await call('/local/lexicon/templates', { method: 'PUT', body: '[]' })).status, 405);
});

test('preset routes enforce content type, field limits, duplicate names and missing records', async t => {
  const { call } = await bind(t);
  const headers = { 'Content-Type': 'application/json' };
  const route = '/local/design-presets';
  const preset = JSON.stringify({ name: '旁白', instruction: '语气平稳' });
  assert.equal((await call(route, { method: 'POST', body: preset })).status, 415);
  assert.equal((await call(route, { method: 'POST', headers, body: '{}' })).status, 400);
  assert.equal((await call(route, { method: 'POST', headers, body: preset })).status, 201);
  assert.equal((await call(route, { method: 'POST', headers, body: preset })).status, 409);
  assert.equal((await call(route + '?name=missing', { method: 'DELETE' })).status, 404);
  assert.equal((await call('/local/cast-sheets', { method: 'POST', headers, body: 'null' })).status, 400);
});

test('design presets preserve exact lab parameters while legacy presets still round trip', async t => {
  const { call } = await bind(t);
  const route = '/local/design-presets';
  const save = data => call(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const simple = { name: '旧预设', instruction: '平静' };
  const lab = { name: '盲测 B', instruction: '清晰播报', seed: 0, temperature: 0.35, cfgScale: 1.8 };
  for (const invalid of [{ seed: -1 }, { seed: 2.1 }, { cfgScale: 4 }, { temperature: '1' }]) {
    assert.equal((await save({ ...lab, ...invalid })).status, 400);
  }
  assert.equal((await save(simple)).status, 201);
  assert.equal((await save(lab)).status, 201);
  assert.deepEqual(await (await call(route)).json(), [simple, lab]);
});

test('plugin mutations validate identifiers, booleans and absent plugins', async t => {
  const { call } = await bind(t);
  assert.equal((await call('/local/plugins/install', { method: 'POST', body: '{"id":42}' })).status, 400);
  assert.equal((await call('/local/plugins/toggle', { method: 'POST', body: '{"id":"ai-director","enabled":"false"}' })).status, 400);
  assert.equal((await call('/local/plugins/ai-director', { method: 'DELETE' })).status, 404);
  assert.equal((await call('/plugins/ai-director/api/projects')).status, 404);
});

function sparseWav(store, seconds) {
  const item = store.save({ title: '长篇基准', audioBuffer: wavFromPcm(Buffer.alloc(2)) });
  const file = path.join(store.dir, item.audioFile);
  const size = seconds * 48000;
  const header = wavFromPcm(Buffer.alloc(0));
  header.writeUInt32LE(size + 36, 4);
  header.writeUInt32LE(size, 40);
  fs.writeFileSync(file, header);
  fs.truncateSync(file, size + header.length);
  return { item, file, bytes: size + header.length };
}

test('30-minute PCM waveform caches 360 peaks, reads across restarts and invalidates on change', async t => {
  const dataRoot = sandbox(t);
  const store = createOutputsStore({ dataRoot });
  const { item, file } = sparseWav(store, 1800);
  const startTime = performance.now();
  const first = await store.peaks(item.id);
  const missMs = performance.now() - startTime;
  const reopened = createOutputsStore({ dataRoot });
  const hitTime = performance.now();
  const second = await reopened.peaks(item.id);
  const hitMs = performance.now() - hitTime;
  assert.equal(first.cache, 'miss');
  assert.equal(second.cache, 'hit');
  assert.equal(first.duration, 1800);
  assert.equal(first.peaks.length, 360);
  assert.deepEqual(first.peaks, second.peaks);
  const timing = '30-minute WAV waveform ' + missMs.toFixed(2) + ' ms cold, ' + hitMs.toFixed(2) + ' ms cached';
  t.diagnostic(timing);
  // Allow for filesystem jitter under concurrent CI load, but still require a speedup.
  assert.ok(hitMs < 50, timing + ' (cache hit must take less than 50 ms)');
  assert.ok(hitMs < missMs, timing + ' (cache hit must be faster than a cold read)');
  const fd = fs.openSync(file, 'r+');
  try { fs.writeSync(fd, Buffer.from([0, 64]), 0, 2, 44); }
  finally { fs.closeSync(fd); }
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  const changed = await reopened.peaks(item.id);
  assert.equal(changed.cache, 'miss');
  assert.equal(changed.peaks[0][1], 16384);
});

test('long WAV delivers HEAD and byte ranges with bounded reads and explicit 416', async t => {
  const { call, dataRoot } = await bind(t);
  const { item, bytes } = sparseWav(createOutputsStore({ dataRoot }), 1200);
  const route = '/local/outputs/' + item.id + '/audio';
  const head = await call(route, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(bytes));
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  const tail = await call(route, { headers: { Range: 'bytes=-128' } });
  assert.equal(tail.status, 206);
  assert.equal((await tail.arrayBuffer()).byteLength, 128);
  for (const Range of ['bytes=-0', 'bytes=' + bytes + '-', 'bytes=0-5,9-10']) {
    const outside = await call(route, { headers: { Range } });
    assert.equal(outside.status, 416);
    assert.equal(outside.headers.get('content-range'), 'bytes */' + bytes);
  }
});

test('ZIP generator is incremental, keeps exact content length and aborts an active entry', async t => {
  const file = path.join(sandbox(t), 'entry.wav');
  fs.writeFileSync(file, Buffer.alloc(1024 * 1024, 31));
  const files = [{ file, name: '声音.wav', size: fs.statSync(file).size }];
  const zip = storedZip(files);
  let sum = 0;
  for await (const chunk of zip.stream()) {
    assert.ok(chunk.length <= 65536);
    sum += chunk.length;
  }
  assert.equal(sum, zip.size);
  const controller = new AbortController();
  const active = storedZip(files, controller.signal).stream();
  await active.next();
  await active.next();
  controller.abort();
  await assert.rejects(async () => { for await (const chunk of active) assert.ok(chunk.length); }, { name: 'AbortError' });
});

test('master abort terminates the active worker and unlocks after its exit', { timeout: 5000 }, async t => {
  const lifecycle = new EventEmitter();
  let terminate;
  let workerRuns = 0;
  class TestWorker extends EventEmitter {
    constructor() {
      super();
      if (++workerRuns === 1) lifecycle.emit('created');
      else queueMicrotask(() => this.emit('message', { bytes: wavFromPcm(Buffer.alloc(8)) }));
    }
    terminate() {
      const done = new Promise(resolve => {
        terminate = () => { this.emit('exit', 1); resolve(1); };
      });
      lifecycle.emit('terminated');
      return done;
    }
  }
  const server = http.createServer(createMasterRoutes({ uiDir, WorkerType: TestWorker }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { terminate?.(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  function write(signal) {
    const body = new FormData();
    body.set('format', 'wav');
    body.set('options', '{"preset":"raw"}');
    body.set('voice', new Blob([wavFromPcm(Buffer.alloc(8))]), 'voice.wav');
    return fetch(endpoint, { method: 'POST', body, signal });
  }
  const controller = new AbortController();
  const created = once(lifecycle, 'created');
  const disconnected = assert.rejects(write(controller.signal), { name: 'AbortError' });
  await created;
  assert.equal((await write()).status, 409);
  const killed = once(lifecycle, 'terminated');
  controller.abort();
  await disconnected;
  await killed;
  assert.equal((await write()).status, 409);
  terminate();
  assert.equal((await write()).status, 200);
  assert.equal(workerRuns, 2);
});

test('core event bus removes listeners and handles deregistration during delivery', () => {
  const seen = [];
  const cancel = core.bus.on('bench', value => { seen.push(value); cancel(); });
  const other = core.bus.on('bench', value => seen.push(value * 10));
  core.bus.emit('bench', 1);
  core.bus.emit('bench', 2);
  other();
  core.bus.emit('bench', 3);
  assert.deepEqual(seen, [1, 10, 20]);
});

test('core DOM creation keeps untrusted text literal and drops unsafe properties', () => {
  const attributes = {};
  const events = {};
  const children = [];
  const saved = global.document;
  global.document = { createElement: () => ({
    setAttribute: (key, value) => { attributes[key] = value; },
    addEventListener: (name, callback) => { events[name] = callback; },
    append: (...nodes) => children.push(...nodes)
  }) };
  try {
    const action = () => {};
    core.el('p', { id: 'example', innerHTML: '<b>unsafe</b>', srcdoc: 'unsafe',
      onload: 'unsafe', onclick: action }, ['<b>台词</b>', null]);
    assert.deepEqual(attributes, { id: 'example' });
    assert.deepEqual(events, { click: action });
    assert.deepEqual(children, ['<b>台词</b>']);
    assert.equal(core.esc('<b>&"\'</b>'), '&lt;b&gt;&amp;&quot;&#39;&lt;/b&gt;');
  } finally { if (saved) global.document = saved; else delete global.document; }
});

test('200 dictionary rules replace a 20,000-character script within the interactive budget', t => {
  const entries = Array.from({ length: 200 }, (_, i) => ({
    id: 'rule-' + i, pattern: '用语' + String(i).padStart(3, '0'), replacement: '标准用语',
    scope: 'global', enabled: true
  }));
  const script = entries.map(entry => entry.pattern + '正在进行制作。').join('').repeat(9).slice(0, 20000);
  assert.equal(script.length, 20000);
  const before = performance.now();
  const output = applyLexicon(script, entries);
  const elapsed = performance.now() - before;
  assert.ok(output.startsWith('标准用语正在进行制作。'));
  assert.doesNotMatch(output, /用语\d{3}/);
  assert.ok(elapsed < 300, 'dictionary preview took ' + elapsed.toFixed(2) + ' ms');
  t.diagnostic('200 rules / 20,000 chars ' + elapsed.toFixed(2) + ' ms');
});
