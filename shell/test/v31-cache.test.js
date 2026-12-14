'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { createSynthCache, cacheKey } = require('../synth-cache');
const { recommend } = require('../hardware');
const { start } = require('../server');
const MiB = 1048576;
function workspace(t) {
  const base = fs.realpathSync.native(os.tmpdir());
  const dataRoot = fs.mkdtempSync(path.join(base, 'v31-cache-'));
  const modelPath = path.join(dataRoot, 'fixture.gguf');
  fs.writeFileSync(modelPath, 'fixture');
  t.after(() => {
    assert.equal(path.dirname(dataRoot), base);
    assert.match(path.basename(dataRoot), /^v31-cache-[a-zA-Z0-9]{6}$/);
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  return { dataRoot, modelPath, cache: createSynthCache(dataRoot) };
}
function speech(seed = '42') {
  const data = new FormData();
  data.set('text', '早上好。');
  data.set('voice_id', 'host');
  data.set('temperature', '0.3');
  data.set('cfg_scale', '1.2');
  data.set('instruction', '明快');
  if (seed !== null) data.set('seed', seed);
  return data;
}
test('synthesis key is the ordered SHA-256 tuple of model, stat, voice, spoken text and controls', t => {
  const { modelPath } = workspace(t);
  const stat = fs.statSync(modelPath, { bigint: true });
  const tuple = [modelPath, stat.mtimeNs + ':' + stat.size, 'host', '早上好。', '明快', '1.2', '0.3', '42'];
  assert.equal(cacheKey(modelPath, speech()), createHash('sha256').update(JSON.stringify(tuple)).digest('hex'));
});
for (const key of ['voice_id', 'text', 'instruction', 'temperature', 'cfg_scale', 'seed']) {
  test('synthesis key includes ' + key, t => {
    const { modelPath } = workspace(t);
    const form = speech();
    form.set(key, '37');
    assert.notEqual(cacheKey(modelPath, form), cacheKey(modelPath, speech()));
  });
}
test('replacement of the selected model invalidates previous requests', t => {
  const { modelPath } = workspace(t);
  const before = cacheKey(modelPath, speech('0'));
  assert.ok(before);
  fs.appendFileSync(modelPath, 'different');
  assert.notEqual(before, cacheKey(modelPath, speech('0')));
});
for (const seed of [null, '-1', 'random', '', '2.5', '2147483648']) {
  test('random or invalid seed bypasses the cache: ' + String(seed), t =>
    assert.equal(cacheKey(workspace(t).modelPath, speech(seed)), null));
}
test('uploaded references, unknown options and duplicate keys bypass', t => {
  const { modelPath } = workspace(t);
  for (const [key, value] of [['ref_audio', new Blob(['fake'])], ['unknown', 'x'], ['text', 'other']]) {
    const form = speech();
    form.append(key, value);
    assert.equal(cacheKey(modelPath, form), null);
  }
});
const keys = Array.from({ length: 18 }, (_, i) => i.toString(16).padStart(64, '0'));
test('repeated playback preserves LRU order without rewriting access metadata', t => {
  const { cache } = workspace(t);
  const changed = t.mock.method(fs, 'utimesSync');
  for (const key of keys.slice(0, 2)) assert.ok(cache.put(key, Buffer.alloc(8)));
  for (let i = 0; i < 50; i++) assert.equal(cache.get(keys[0]).length, 8);
  assert.equal(changed.mock.callCount(), 1);
  assert.equal(cache.get(keys[1]).length, 8);
  assert.equal(changed.mock.callCount(), 2);
});
test('default 256 MiB budget evicts the least recently used entry (sparse fixture)', t => {
  const { cache, dataRoot } = workspace(t);
  assert.equal(cache.stats().limitMiB, 256);
  for (let i = 0; i < 16; i++) {
    const file = path.join(dataRoot, 'cache', 'synth', keys[i] + '.pcm');
    fs.closeSync(fs.openSync(file, 'wx'));
    fs.truncateSync(file, 16 * MiB);
    fs.utimesSync(file, i + 10, i + 10);
  }
  const restarted = createSynthCache(dataRoot);
  assert.equal(restarted.stats().bytes, 256 * MiB);
  assert.equal(restarted.get(keys[0]).length, 16 * MiB);
  assert.equal(restarted.put(keys[16], Buffer.alloc(100)), true);
  assert.equal(restarted.get(keys[1]), undefined);
  assert.equal(restarted.stats().bytes, 240 * MiB + 100);
});
test('disable and size limit persist locally, and invalid limits do not mutate state', t => {
  const { cache, dataRoot } = workspace(t);
  cache.patch({ enabled: false, limitMiB: 4 });
  const c = createSynthCache(dataRoot);
  assert.equal(c.enabled, false);
  assert.equal(c.put(keys[0], Buffer.alloc(8)), false);
  assert.throws(() => c.patch({ limitMiB: 0 }));
  assert.throws(() => c.patch({ enabled: 'yes' }));
  assert.throws(() => c.patch({ folder: '/' }));
  assert.equal(c.stats().limitMiB, 4);
});
test('clearing prevents a delayed upstream completion from restoring removed audio', t => {
  const { cache } = workspace(t);
  const epoch = cache.generation;
  cache.put(keys[0], Buffer.alloc(4));
  assert.equal(cache.clear().bytes, 0);
  assert.equal(cache.put(keys[1], Buffer.alloc(4), epoch), false);
});
for (const [memory, cpu, expected] of [[4, 2, 'q4_k'], [32, 2, 'q4_k'], [12, 4, 'q6_k'], [16, 12, 'q6_k'], [32, 8, 'q8_0']]) {
  test('hardware: ' + memory + ' GiB and ' + cpu + ' CPUs', () => {
    assert.deepEqual(recommend(memory * 1024 ** 3, cpu, 'test'), { memoryGiB: memory, cores: cpu, platform: 'test', id: expected });
  });
}
test('real HTTP multipart speech hits, invalidation, authentication, clear and random bypass', async t => {
  const { dataRoot, modelPath } = workspace(t);
  let count = 0;
  const fake = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => res.writeHead(200, { 'Content-Type': 'audio/pcm' }).end(Buffer.alloc(48000, ++count)));
  });
  fake.listen(0, '127.0.0.1');
  await once(fake, 'listening');
  t.after(() => fake.close());
  const paths = { dataRoot, modelPath, srvPort: fake.address().port };
  const desktopToken = 'unit-test-desktop';
  const bound = await start({ port: 0, desktopToken, uiDir: path.resolve(__dirname, '../../src/ui'), backend: { getPaths: () => paths } });
  t.after(() => bound.server.close());
  const base = 'http://127.0.0.1:' + bound.port;
  const url = base + '/local/cache/synth';
  const headers = { 'X-VoiceTrack-Desktop': desktopToken };
  const speak = async (seed = '42') => {
    const start = performance.now();
    const res = await fetch(base + '/api/speech', { method: 'POST', body: speech(seed) });
    const audio = Buffer.from(await res.arrayBuffer());
    assert.equal(audio.length, 48000);
    return { audio, hit: res.headers.get('X-VoiceTrack-Cache'), ms: performance.now() - start };
  };
  const first = await speak();
  assert.equal(first.hit, null);
  const times = [];
  for (let i = 0; i < 36; i++) {
    const next = await speak();
    assert.equal(next.hit, 'hit');
    assert.deepEqual(next.audio, first.audio);
    if (i > 4) times.push(next.ms);
  }
  times.sort((a, b) => a - b);
  t.diagnostic('cache 24kHz/48kB loopback 31 repeats median=' + times[15].toFixed(3) + 'ms p90=' + times[27].toFixed(3) + 'ms');
  assert.equal(count, 1);
  await speak(null); await speak(null);
  assert.equal(count, 3);
  for (const method of ['GET', 'DELETE', 'PATCH']) assert.equal((await fetch(url, { method })).status, 403);
  assert.equal((await (await fetch(url, { headers })).json()).entries, 1);
  assert.equal((await (await fetch(url, { method: 'DELETE', headers })).json()).bytes, 0);
  assert.equal((await speak()).hit, null);
  assert.equal((await fetch(url, { method: 'PATCH', headers, body: '{"enabled":false}' })).status, 200);
  assert.equal((await speak()).hit, null);
  assert.equal(count, 5);
});
