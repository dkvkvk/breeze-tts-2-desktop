'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOutputsStore } = require('../outputs');

const srt = '1\n00:00:00,000 --> 00:00:01,000\n旧字幕\n';
const next = { title: '新成品', audioBuffer: Buffer.from('new recording'), srtText: srt.replace('旧', '新') };

function library(t, count) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-capacity-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const store = createOutputsStore({ dataRoot });
  const file = name => path.join(store.dir, name);
  // Build a newest-first on-disk fixture without 499 full index rewrites.
  const items = Array.from({ length: count }, (_, i) => {
    const n = count - i;
    const id = 'recording-' + n;
    const format = n % 2 ? 'wav' : 'mp3';
    const audioFile = id + '.' + format;
    const srtFile = n <= 2 ? id + '.srt' : '';
    fs.writeFileSync(file(audioFile), 'recording ' + n);
    if (srtFile) fs.writeFileSync(file(srtFile), srt + n);
    return { id, title: id, format, audioFile, srtFile, favorite: n === 2, tags: ['原稿'], createdAt: n };
  });
  fs.writeFileSync(file('index.json'), JSON.stringify(items));
  fs.writeFileSync(file('recording-1.peaks.json'), '[]');
  const snapshot = () => new Map(fs.readdirSync(store.dir).map(name => [name, fs.readFileSync(file(name))]));
  return { dataRoot, store, file, snapshot, reopen: () => createOutputsStore({ dataRoot }) };
}

test('the 500th output and its SRT persist, the 501st cannot evict even an unstarred pair', t => {
  const { store, file, snapshot, reopen } = library(t, 499);
  const last = store.save(next);
  assert.equal(store.list().items.length, 500);
  assert.deepEqual(fs.readFileSync(file(last.audioFile)), next.audioBuffer);
  assert.equal(fs.readFileSync(file(last.srtFile), 'utf8'), next.srtText);
  const full = snapshot();
  assert.throws(() => store.save(next), { status: 409, message: /成品库已满/ });
  assert.deepEqual(snapshot(), full);
  const restored = reopen();
  assert.equal(restored.list().items.length, 500);
  assert.equal(restored.resolveAudio('recording-2').item.favorite, true);
  assert.equal(fs.readFileSync(restored.resolveSrt('recording-1').filePath, 'utf8'), srt + '1');
  // A user can still edit or explicitly remove an item and retry.
  restored.update(last.id, { favorite: true });
  restored.remove('recording-3');
  restored.save({ ...next, format: 'mp3' });
  assert.equal(restored.list().items.length, 500);
  assert.equal(restored.resolveAudio(last.id).item.favorite, true);
});

test('a full library protects starred and ordinary assets before any write, even with noEviction false', t => {
  const { store, snapshot } = library(t, 500);
  store.update('recording-1', { favorite: true });
  const full = snapshot();
  const write = t.mock.method(fs, 'writeFileSync');
  try {
    for (const noEviction of [false, true]) {
      assert.throws(() => store.save({ ...next, noEviction, format: 'mp3' }), { status: 409 });
    }
    assert.equal(write.mock.callCount(), 0);
  } finally { write.mock.restore(); }
  assert.deepEqual(snapshot(), full);
});

test('temporarily missing audio still occupies its slot at 500', t => {
  const { store, file, snapshot, reopen } = library(t, 500);
  const audio = file('recording-2.mp3');
  fs.renameSync(audio, audio + '.offline');
  const before = snapshot();
  assert.equal(store.list().items.length, 499);
  assert.throws(() => store.save(next), { status: 409, message: /成品库已满/ });
  assert.deepEqual(snapshot(), before);
  assert.equal(store.list().indexedCount, 500);
  fs.renameSync(audio + '.offline', audio);
  assert.equal(reopen().resolveAudio('recording-2').item.favorite, true);
});

test('opening an over-capacity index never truncates it on save', t => {
  const { store, snapshot } = library(t, 501);
  const before = snapshot();
  assert.throws(() => store.save({ audioBuffer: next.audioBuffer }), { status: 409 });
  assert.equal(store.list().items.length, 501);
  assert.deepEqual(snapshot(), before);
});

function failCommit(t, store, suffix, operation) {
  const rename = fs.renameSync;
  const fault = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.dirname(to) === store.dir && to.endsWith(suffix)) {
      throw Object.assign(new Error('test disk full'), { code: 'ENOSPC' });
    }
    return rename(from, to);
  });
  try {
    assert.throws(operation, { code: 'ENOSPC' });
  } finally { fault.mock.restore(); }
}

for (const suffix of ['.wav', '.srt', 'index.json']) {
  test('failed archive commit at ' + suffix + ' leaves old files intact and retry saves one pair', t => {
    const { store, snapshot, reopen } = library(t, 2);
    const before = snapshot();
    failCommit(t, store, suffix, () => store.save(next));
    assert.deepEqual(snapshot(), before);
    const restored = reopen();
    const item = restored.save(next);
    assert.equal(restored.list().items.length, 3);
    assert.equal(snapshot().size, before.size + 2);
    assert.deepEqual(fs.readFileSync(restored.resolveAudio(item.id).filePath), next.audioBuffer);
    assert.equal(fs.readFileSync(restored.resolveSrt(item.id).filePath, 'utf8'), next.srtText);
  });
}

test('a separate SRT upload rolls back an index failure and preserves existing captions on error', t => {
  const { store, snapshot, reopen } = library(t, 3);
  const before = snapshot();
  failCommit(t, store, 'index.json', () => store.attachSrt('recording-3', srt));
  assert.deepEqual(snapshot(), before);
  store.attachSrt('recording-3', srt);
  const attached = snapshot();
  failCommit(t, store, '.srt', () => store.attachSrt('recording-3', next.srtText));
  assert.deepEqual(snapshot(), attached);
  assert.equal(fs.readFileSync(reopen().resolveSrt('recording-3').filePath, 'utf8'), srt);
});

test('an unindexed subtitle cannot be overwritten or removed by a later upload', t => {
  const { store, file, snapshot } = library(t, 3);
  fs.writeFileSync(file('recording-3.srt'), srt);
  const before = snapshot();
  assert.throws(() => store.attachSrt('recording-3', next.srtText), { status: 409 });
  assert.deepEqual(snapshot(), before);
});

for (const [workspace, error, warning] of [
  ['longform', null, /成品库已满.*从工程导出/],
  ['longform', 'ENOSPC', /写入失败.*从工程导出/],
  ['chapter', 'ENOSPC', /写入失败.*从工程导出/],
  ['chapter', null, /成品库已满.*从工程导出/]
]) {
  test(workspace + ' still exports WAV and SRT after restart on ' + (error || 'full library'), async t => {
    const { createChapterJobs } = require('../chapter-jobs');
    const chapter = require('../../src/ui/chapter');
    const audio = require('../../src/ui/longform');
    const { dataRoot, store, snapshot } = library(t, error ? 2 : 500);
    const before = snapshot();
    const open = () => createChapterJobs({
      root: path.join(dataRoot, 'projects'), chapter, audio, modelPath: () => 'fixture',
      request: async () => new Response(Buffer.alloc(4800, 1), { headers: { 'Content-Type': 'audio/pcm' } }),
      archiveOutput: entry => {
        if (!error) return store.save(entry);
        const rename = fs.renameSync;
        const fault = t.mock.method(fs, 'renameSync', (from, to) => {
          if (to === path.join(store.dir, 'index.json')) throw Object.assign(new Error('disk full'), { code: error });
          return rename(from, to);
        });
        try { return store.save(entry); } finally { fault.mock.restore(); }
      }
    });
    const jobs = open();
    const script = chapter.parse('旁白：雨停了。', 'script');
    for (const role of script.roles) role.voiceId = 'voice-' + role.id;
    const { id } = jobs.create({ ...script, pauseMs: 250, workspace }, null, { origin: 'desktop' });
    await t.waitFor(() => assert.equal(jobs.isBusy(), false), { timeout: 5000 });
    assert.equal(jobs.status(id).state, 'complete', jobs.status(id).error);
    const reopened = open();
    assert.equal(reopened.status(id).state, 'complete');
    assert.match(reopened.status(id).archiveWarning, warning);
    const wav = await reopened.artifactFile(id, 'chapter.wav');
    const captions = await reopened.artifactFile(id, 'chapter.srt');
    assert.equal(fs.readFileSync(wav.path).toString('ascii', 0, 4), 'RIFF');
    assert.ok(wav.size > 44);
    assert.match(fs.readFileSync(captions.path, 'utf8'), /雨停了/);
    assert.deepEqual(snapshot(), before);
  });
}

test('two UI saves competing for the last slot produce one archive with SRT and one visible warning', async t => {
  const { start } = require('../server');
  const { dataRoot, store, file } = library(t, 499);
  const uiDir = path.resolve(__dirname, '../../src/ui');
  const desktopToken = 'capacity-test-desktop-token';
  const { server, port } = await start({
    port: 0, desktopToken, uiDir, backend: { getPaths: () => ({ dataRoot }) }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const statuses = [], warnings = [], events = [];
  const window = {};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(uiDir, 'outputs-ui.js'), 'utf8'), {
    window, TextEncoder, btoa, document: { querySelector: () => null },
    toast: message => warnings.push(message),
    VoiceTrackCore: { bus: { emit: (event, item) => events.push([event, item.id]) } },
    fetch: async (route, init) => {
      const response = await fetch('http://127.0.0.1:' + port + route, {
        ...init, headers: { ...init.headers, 'X-VoiceTrack-Desktop': desktopToken }
      });
      if (route === '/local/outputs') statuses.push(response.status);
      return response;
    }
  });
  const results = await Promise.all(['甲', '乙'].map(title =>
    window.VoiceTrackOutputs.save({ title, audioBlob: new Blob([title]), srtText: srt + title })));
  assert.deepEqual(statuses.sort(), [201, 409]);
  assert.equal(results.filter(item => item === null).length, 1);
  const saved = results.find(Boolean);
  assert.deepEqual(events, [['outputs:saved', saved.id]]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /成品库已满.*未归档/);
  assert.equal(store.list().items.length, 500);
  assert.equal(store.list().maxItems, 500);
  assert.equal(fs.readFileSync(file(saved.audioFile), 'utf8'), saved.title);
  assert.equal(fs.readFileSync(store.resolveSrt(saved.id).filePath, 'utf8'), srt + saved.title);
  assert.equal(fs.readFileSync(file('recording-1.srt'), 'utf8'), srt + '1');
});
