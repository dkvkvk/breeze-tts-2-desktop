'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createOutputsStore } = require('../outputs');
const { start } = require('../server');

const audioBuffer = Buffer.from('audio bytes');
const srtText = '1\n00:00:00,000 --> 00:00:01,000\n台词\n';
const payload = { title: '同名作品', source: '英语听力', voice: '讲述者', text: '台词',
  voiceRefs: [{ role: '讲述者', voiceId: 'fixture-1', displayName: '清晨旁白' }],
  durationSec: 1.5, format: 'mp3', audioBlob: new Blob([audioBuffer]), srtText };

async function fixture(t) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-retry-'));
  const uiDir = path.resolve(__dirname, '../../src/ui');
  const desktopToken = 'retry-test-desktop';
  const { server, port } = await start({
    port: 0, desktopToken, uiDir, backend: { getPaths: () => ({ dataRoot }) }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  const store = createOutputsStore({ dataRoot });
  const requests = [], pending = [];
  const window = { crypto: { randomUUID }, VoiceTrackPending: {
    keep: (item, reason) => pending.push({ ...item, reason, id: randomUUID() })
  } };
  const fault = {};
  vm.runInNewContext(fs.readFileSync(path.join(uiDir, 'outputs-ui.js'), 'utf8'), {
    window, TextEncoder, btoa, document: { querySelector: () => null },
    VoiceTrackCore: { bus: { emit() {} } },
    fetch: async (route, init) => {
      const kind = init.method === 'POST' ? (route.endsWith('/srt') ? 'subtitle' : 'audio') :
        route.endsWith('/audio') ? 'verify' : 'lookup';
      requests.push(kind);
      if (fault.reject === kind) return Response.json({ error: 'disk full' }, { status: 400 });
      const response = await fetch('http://127.0.0.1:' + port + route, {
        ...init, headers: { ...init.headers, 'X-VoiceTrack-Desktop': desktopToken }
      });
      if (fault.lose === kind) {
        assert.ok(response.ok);
        await response.arrayBuffer();
        throw new Error('response lost after commit');
      }
      return response;
    }
  });
  return { store, fault, pending, requests, ...window.VoiceTrackOutputs };
}

test('one retry after making space at 500 retains metadata and adds one audio/SRT pair', async t => {
  const { store, save, retry, pending } = await fixture(t);
  const rows = Array.from({ length: 500 }, (_, i) => {
    const id = 'fixture-' + i;
    fs.writeFileSync(path.join(store.dir, id + '.wav'), audioBuffer);
    return { id, audioFile: id + '.wav', format: 'wav', favorite: i === 0 };
  });
  fs.writeFileSync(path.join(store.dir, 'index.json'), JSON.stringify(rows));
  assert.equal(await save(payload), null);
  const [take] = pending;
  assert.match((await retry(take)).reason, /成品库已满/);
  assert.equal(pending.length, 1);
  store.remove('fixture-499');
  const { item } = await retry(take);
  assert.equal(item.srtFailed, undefined);
  assert.deepEqual(item.voiceRefs, payload.voiceRefs);
  for (const key of ['title', 'source', 'voice', 'text', 'durationSec', 'format']) assert.equal(item[key], payload[key]);
  assert.deepEqual(fs.readFileSync(store.resolveAudio(item.id).filePath), audioBuffer);
  assert.equal(fs.readFileSync(store.resolveSrt(item.id).filePath, 'utf8'), srtText);
  assert.equal((await retry(take)).item.id, item.id);
  assert.equal(store.list().items.length, 500);
  assert.equal(store.resolveAudio('fixture-0').item.favorite, true);
});

for (const kind of ['audio', 'subtitle']) {
  test('lost ' + kind + ' response after commit never duplicates audio or rewrites identical captions', async t => {
    const { store, save, retry, pending, requests, fault } = await fixture(t);
    fault.lose = kind;
    await save(payload);
    const [item] = store.list().items;
    assert.equal(pending.length, 1);
    fault.lose = null;
    requests.length = 0;
    const before = fs.statSync(store.resolveAudio(item.id).filePath).mtimeMs;
    const rename = t.mock.method(fs, 'renameSync');
    const result = await retry(pending[0]);
    assert.equal(result.item.id, item.id);
    assert.equal(result.reason, '');
    assert.deepEqual(requests, kind === 'audio' ? ['lookup', 'verify', 'subtitle'] : ['verify', 'subtitle']);
    if (kind === 'subtitle') assert.equal(rename.mock.callCount(), 0);
    assert.equal(fs.statSync(store.resolveAudio(item.id).filePath).mtimeMs, before);
    assert.equal(store.list().items.length, 1);
    assert.equal(fs.readFileSync(store.resolveSrt(item.id).filePath, 'utf8'), srtText);
  });
}

test('subtitle-only retries cannot overwrite edits or resurrect deleted audio', async t => {
  const { store, save, retry, pending, requests, fault } = await fixture(t);
  fault.reject = 'subtitle';
  const { id } = await save(payload);
  assert.equal(pending[0].outputId, id);
  fault.reject = null;
  requests.length = 0;
  store.attachSrt(id, '手动修改的字幕');
  assert.match((await retry(pending[0])).reason, /不同的字幕/);
  assert.equal(fs.readFileSync(store.resolveSrt(id).filePath, 'utf8'), '手动修改的字幕');
  store.remove(id);
  assert.match((await retry(pending[0])).reason, /不存在/);
  assert.deepEqual(requests, ['verify', 'subtitle', 'verify']);
  assert.equal(store.list().items.length, 0);
  assert.equal(pending.length, 1);
});

for (const scenario of ['subtitle', 'lost audio', 'lost audio without captions']) {
  test('retry preserves the take when archived bytes changed: ' + scenario, async t => {
    const { store, save, retry, pending, requests, fault } = await fixture(t);
    if (scenario === 'subtitle') fault.reject = 'subtitle';
    else fault.lose = 'audio';
    const captions = scenario !== 'lost audio without captions';
    await save({ ...payload, srtText: captions ? srtText : '' });
    const [row] = store.list().items;
    const file = store.resolveAudio(row.id).filePath;
    fault.lose = fault.reject = null;
    requests.length = 0;
    for (const replacement of [Buffer.alloc(audioBuffer.length, 65), Buffer.alloc(0)]) {
      fs.writeFileSync(file, replacement);
      const result = await retry(pending[0]);
      assert.match(result.reason, /音频.*不匹配|音频.*不一致/);
      assert.ok(!result.item || result.item.srtFailed);
      assert.equal(store.resolveSrt(row.id), null);
      assert.deepEqual(fs.readFileSync(file), replacement);
    }
    assert.equal(requests.includes('audio'), false);
    assert.equal(requests.includes('subtitle'), false);
    assert.equal(pending.length, 1);
    fs.writeFileSync(file, audioBuffer);
    const recovered = await retry(pending[0]);
    assert.equal(recovered.item.id, row.id);
    assert.equal(recovered.reason, '');
    assert.equal(!!store.resolveSrt(row.id), captions);
    assert.equal(store.list().items.length, 1);
  });
}

test('concurrent retries share a single output, different attempts with identical audio stay independent', async t => {
  const { store, save, retry, pending, fault } = await fixture(t);
  fault.reject = 'audio';
  await save(payload);
  fault.reject = null;
  const [a, b] = await Promise.all([retry(pending[0]), retry(pending[0])]);
  assert.equal(a.item.id, b.item.id);
  assert.equal(store.list().items.length, 1);
  assert.throws(() => store.save({ audioBuffer: Buffer.from('other'), format: 'mp3' }, pending[0].archiveKey), { status: 409 });
  const another = await save(payload);
  assert.notEqual(another.id, a.item.id);
  assert.equal(store.list().items.length, 2);
});

test('old subtitle-only records need an exact unique audio match and never post audio', async t => {
  const { store, retry, requests } = await fixture(t);
  const legacy = { ...payload, id: randomUUID(), reason: '音频已归档，字幕保存失败。' };
  store.save({ ...payload, srtText: '', audioBuffer: Buffer.alloc(audioBuffer.length) });
  await assert.rejects(retry(legacy), /未找到/);
  const target = store.save({ ...payload, srtText: '', audioBuffer });
  assert.equal((await retry(legacy)).item.id, target.id);
  store.save({ ...payload, srtText: '', audioBuffer });
  await assert.rejects(retry(legacy), /多条相同/);
  assert.equal(requests.includes('audio'), false);
  assert.equal(requests.filter(x => x === 'subtitle').length, 1);
});
