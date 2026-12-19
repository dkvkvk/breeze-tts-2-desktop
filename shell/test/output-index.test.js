'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOutputsStore } = require('../outputs');

function fixture(t) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-index-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const reopen = () => createOutputsStore({ dataRoot });
  const store = reopen();
  const file = name => path.join(store.dir, name);
  const index = file('index.json');
  const read = () => JSON.parse(fs.readFileSync(index, 'utf8'));
  const write = rows => fs.writeFileSync(index, JSON.stringify(rows));
  const add = (title, srtText, format) => store.save({ title, srtText, format, audioBuffer: Buffer.from(title) });
  const first = add('旧音频', '字幕一', 'mp3');
  store.update(first.id, { favorite: true, tags: ['保留'] });
  const second = add('另一条', '字幕二');
  const good = add('可用');
  const snapshot = () => new Map(fs.readdirSync(store.dir).map(name => [name, fs.readFileSync(file(name))]));
  return { dataRoot, store, file, index, read, write, add, first, second, good, reopen, snapshot };
}

const mutations = {
  save: ({ add }) => add('新成品', '新字幕'),
  rename: ({ store, good }) => store.rename(good.id, '改名'),
  favorite: ({ store, good }) => store.update(good.id, { favorite: true }),
  attachSrt: ({ store, good }) => store.attachSrt(good.id, '补字幕'),
  remove: ({ store, good }) => store.remove(good.id)
};

for (const [name, mutate] of Object.entries(mutations)) {
  test(name + ' retains unrelated offline audio, star, subtitle links and legacy metadata', t => {
    const f = fixture(t);
    const { first, second, good, store, read, write, file } = f;
    const rows = read();
    const legacy = rows.find(row => row.id === second.id);
    delete legacy.tags;
    delete legacy.favorite;
    legacy.extra = { version: 2 };
    write(rows);
    const away = [first.audioFile, second.srtFile];
    for (const key of away) fs.renameSync(file(key), file(key + '.offline'));
    assert.equal(store.resolveAudio(first.id), null);
    assert.equal(store.resolveSrt(second.id), null);
    assert.equal(store.list().items.length, 2);
    mutate(f);
    const ids = new Set([first.id, second.id]);
    assert.deepEqual(read().filter(row => ids.has(row.id)), rows.filter(row => ids.has(row.id)));
    assert.equal(read().length, name === 'save' ? 4 : name === 'remove' ? 2 : 3);
    assert.equal(Boolean(store.resolveAudio(good.id)), name !== 'remove');
    assert.match(store.list().warning, /暂不可用/);
    for (const key of away) fs.renameSync(file(key + '.offline'), file(key));
    const reopened = f.reopen();
    assert.equal(reopened.resolveAudio(first.id).item.favorite, true);
    assert.deepEqual(reopened.resolveAudio(first.id).item.tags, ['保留']);
    assert.equal(fs.readFileSync(reopened.resolveSrt(second.id).filePath, 'utf8'), '字幕二');
    assert.equal(reopened.list().warning, '');
  });
}

function assertBlocked(f) {
  const before = f.snapshot();
  for (const mutate of Object.values(mutations)) {
    assert.throws(() => mutate(f), { status: 409, message: /索引.*暂停写入/ });
    assert.deepEqual(f.snapshot(), before);
  }
}

test('malformed, ambiguous or unsafe rows block every mutation without exposing outside files', t => {
  const f = fixture(t);
  const rows = f.read();
  for (const bad of [null, { ...f.first }, { id: 'bad-name', audioFile: '../outside.wav' },
    { ...f.first, id: 'other-id', audioFile: 'other-id.wav', srtFile: '../outside.srt' }]) {
    f.write([...rows, bad]);
    assertBlocked(f);
    assert.match(f.store.list().warning, /索引.*暂停写入/);
    assert.ok(f.store.resolveAudio(f.good.id));
  }
  f.write(rows);
  assert.equal(f.store.list().warning, '');
  f.add('恢复后');
  assert.equal(f.read().length, 4);
});

test('invalid JSON, non-array or missing index with assets never becomes a fresh library', t => {
  const f = fixture(t);
  const invalidUtf8 = Buffer.from(JSON.stringify(f.read()));
  invalidUtf8[invalidUtf8.indexOf('可用')] = 0xff;
  for (const text of ['[', '{}', invalidUtf8]) {
    fs.writeFileSync(f.index, text);
    assertBlocked(f);
  }
  fs.renameSync(f.index, f.index + '.offline');
  assertBlocked(f);
});

test('a transient ENOENT during an index read cannot replace an existing index with a new one', t => {
  const f = fixture(t);
  const before = f.snapshot();
  const read = fs.readFileSync;
  const fault = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === f.index) throw Object.assign(new Error('offline'), { code: 'ENOENT' });
    return read(file, ...args);
  });
  try {
    assert.throws(() => f.add('不应写入'), { status: 409, message: /索引.*暂停写入/ });
  } finally { fault.mock.restore(); }
  assert.deepEqual(f.snapshot(), before);
});

test('access denied for one audio file does not erase its row when another item changes', t => {
  const f = fixture(t);
  const stat = fs.lstatSync;
  const fault = t.mock.method(fs, 'lstatSync', (file, ...args) => {
    if (file === f.file(f.first.audioFile)) throw Object.assign(new Error('locked'), { code: 'EACCES' });
    return stat(file, ...args);
  });
  try {
    assert.equal(f.store.resolveAudio(f.first.id), null);
    assert.match(f.store.list().warning, /暂不可用/);
    assert.throws(() => f.store.remove(f.first.id), { status: 409 });
    f.store.rename(f.good.id, '修改后');
  } finally { fault.mock.restore(); }
  const reopened = f.reopen();
  assert.equal(reopened.resolveAudio(f.first.id).item.favorite, true);
  assert.equal(reopened.resolveAudio(f.good.id).item.title, '修改后');
  assert.equal(reopened.list().items.length, 3);
});

test('unavailable targets cannot be removed or overwritten, including a directory in place of audio', t => {
  const f = fixture(t);
  const audio = f.file(f.first.audioFile);
  const srt = f.file(f.second.srtFile);
  fs.renameSync(audio, audio + '.offline');
  fs.mkdirSync(audio);
  fs.renameSync(srt, srt + '.offline');
  const before = fs.readFileSync(f.index);
  for (const id of [f.first.id, f.second.id]) {
    assert.throws(() => f.store.remove(id), { status: 409 });
    assert.throws(() => f.store.attachSrt(id, '替换'), { status: 409 });
  }
  assert.deepEqual(fs.readFileSync(f.index), before);
  assert.equal(fs.existsSync(srt), false);
  assert.equal(f.store.resolveAudio(f.first.id), null);
  f.add('可保存');
  assert.equal(f.read().length, 4);
});

test('HTTP and UI report an unsafe index distinctly from a full library and keep every file intact', async t => {
  const { start } = require('../server');
  const f = fixture(t);
  const uiDir = path.resolve(__dirname, '../../src/ui');
  const desktopToken = 'isolated-index-test-desktop';
  const { server, port } = await start({
    port: 0, desktopToken, uiDir, backend: { getPaths: () => ({ dataRoot: f.dataRoot }) }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const call = (route, init = {}) => fetch('http://127.0.0.1:' + port + route, {
    ...init, headers: { ...init.headers, 'X-VoiceTrack-Desktop': desktopToken }
  });
  const window = {}, stats = {}, messages = [];
  require('node:vm').runInNewContext(fs.readFileSync(path.join(uiDir, 'outputs-ui.js'), 'utf8'), {
    window, TextEncoder, btoa, fetch: call, toast: message => messages.push(message),
    $: id => id === 'out-stats' ? stats : null
  });
  fs.writeFileSync(f.index, '[');
  const before = f.snapshot();
  const base = '/local/outputs';
  for (const [method, route, body] of [['GET', base], ['DELETE', base + '/' + f.good.id],
    ['PATCH', base + '/' + f.good.id, '{"favorite":true}'], ['POST', base + '/' + f.good.id + '/srt', '字幕']]) {
    const response = await call(route, { method, body });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /索引.*暂停写入/);
  }
  await window.VoiceTrackOutputs.load();
  assert.match(stats.textContent, /索引.*暂停写入/);
  assert.equal(await window.VoiceTrackOutputs.save({ audioBlob: new Blob(['test']) }), null);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /索引.*暂停写入.*下载/);
  assert.doesNotMatch(messages[0], /已满/);
  assert.deepEqual(f.snapshot(), before);
});
