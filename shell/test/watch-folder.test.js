'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');
const { createWatchFolder, validateConfig, WatchError } = require('../watch-folder');
const { desktop, directories, until } = require('./watch-fixture');

test('watch rejects unsafe, overlapping or linked folders and invalid settings before saving', t => {
  const { rules, inputDir, outputDir, root, installDir, dataRoot } = directories(t);
  const validate = changes => validateConfig({ ...rules, ...changes }, [installDir, dataRoot]);
  assert.equal(validate({}).pauseMs, 500);
  const child = path.join(inputDir, 'child');
  const link = path.join(root, 'redirect');
  fs.mkdirSync(child);
  fs.symlinkSync(inputDir, link, 'junction');
  const bad = [inputDir, child, installDir, dataRoot, root, '.', 'relative', path.parse(root).root,
    path.join(root, 'missing'), 'https://example.org', '\\\\host\\share', link, path.join(link, 'child')];
  if (process.platform === 'win32') bad.push(inputDir.toLowerCase(), process.env.SystemRoot, 'D:relative', '\\app');
  for (const outputDir of bad) assert.throws(() => validate({ outputDir }), WatchError);
  assert.throws(() => validate({ inputDir: child, outputDir: inputDir }), WatchError);
  assert.throws(() => validate({ inputDir: outputDir + path.sep + '..' + path.sep + 'inputDir' }), WatchError);
  for (const patch of [{ enabled: 1 }, { pauseMs: -1 }, { format: 'aac' }, { tone: 'loud' },
    { includeSpeakers: 0 }, { masterPreset: 'other' }, { extra: true }, JSON.parse('{"__proto__":{}}')]) {
    assert.throws(() => validate(patch), WatchError);
  }
});

function engine(t, overrides = {}) {
  const dirs = directories();
  const records = [], events = [];
  const context = {
    ...dirs, busy: () => false, ready: () => true,
    getOutputs: () => ({ save: item => records.push(item) }),
    log: (...args) => events.push(args),
    render: async (_, { data }) => ({ audioBuffer: data, srtText: 'fixture subtitles' }),
    ...overrides
  };
  const watch = createWatchFolder(context);
  t.after(() => { watch.close(); dirs.cleanup(); });
  return { ...dirs, context, records, events, watch };
}

test('stable lstat, readiness gate, serial queue, no overwrite and redacted failure recovery', async t => {
  const calls = [];
  let busy = true, ready = false, concurrent = 0;
  const { watch, rules, inputDir, outputDir, records, events } = engine(t, {
    busy: () => busy, ready: () => ready,
    render: async (_, { data, name }) => {
      concurrent++;
      calls.push([name, data.toString(), concurrent]);
      await sleep(80);
      concurrent--;
      if (name === 'bad.epub') throw new Error('SECRET /private/document');
      return { audioBuffer: data, srtText: '1\nnote' };
    }
  });
  const input = path.join(inputDir, 'book.txt');
  fs.writeFileSync(input, 'partial');
  fs.writeFileSync(path.join(inputDir, '~$ignore.docx'), 'ignore');
  fs.writeFileSync(path.join(inputDir, 'ignore.error.txt'), 'ignore');
  fs.writeFileSync(path.join(inputDir, 'ignore.wav'), 'ignore');
  fs.writeFileSync(path.join(outputDir, 'book.wav'), 'earlier');
  fs.mkdirSync(path.join(inputDir, 'processed'));
  fs.writeFileSync(path.join(inputDir, 'processed/book.txt'), 'original');
  watch.save(rules);
  assert.equal(watch.snapshot().queued, 1);
  await sleep(300);
  fs.appendFileSync(input, ' complete');
  await sleep(560);
  assert.equal(watch.snapshot().status, 'waiting');
  assert.equal(calls.length, 0);
  ready = true;
  fs.writeFileSync(path.join(inputDir, 'bad.epub'), 'SECRET');
  fs.writeFileSync(path.join(inputDir, 'also.md'), 'next');
  await sleep(720);
  assert.equal(calls.length, 0);
  busy = false;
  await until(() => watch.snapshot().processed === 2 && watch.snapshot().failed === 1);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call[2] === 1));
  assert.equal(fs.readFileSync(path.join(outputDir, 'book.wav'), 'utf8'), 'earlier');
  assert.equal(fs.readFileSync(path.join(outputDir, 'book-1.wav'), 'utf8'), 'partial complete');
  assert.equal(fs.readFileSync(path.join(inputDir, 'processed/book.txt'), 'utf8'), 'original');
  assert.equal(fs.readFileSync(path.join(inputDir, 'processed/book-1.txt'), 'utf8'), 'partial complete');
  assert.equal(fs.readFileSync(path.join(inputDir, 'failed/bad.epub'), 'utf8'), 'SECRET');
  assert.doesNotMatch(fs.readFileSync(path.join(inputDir, 'failed/bad.error.txt'), 'utf8'), /SECRET|private/);
  assert.equal(watch.snapshot().queued, 0);
  assert.equal(records.length, 2);
  assert.ok(records.every(r => r.noEviction));
  assert.doesNotMatch(JSON.stringify(events), /SECRET|book|bad.epub/);
});

test('restarting reads the rule; changing a file mid-run discards stale audio; pause preserves source', async t => {
  let count = 0;
  const { watch, context, rules, records, dataRoot, inputDir } = engine(t, {
    render: async (_, { data, signal }) => {
      count++;
      if (count === 1) fs.writeFileSync(path.join(inputDir, 'edit.txt'), 'second version');
      if (count === 2) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { audioBuffer: data, srtText: 'example' };
    }
  });
  fs.writeFileSync(path.join(inputDir, 'edit.txt'), 'initial');
  watch.save(rules);
  watch.close();
  const restarted = createWatchFolder(context);
  try {
    restarted.start();
    await until(() => count === 2);
    assert.ok(restarted.isBusy());
    restarted.stop();
    await until(() => !restarted.isBusy());
    assert.equal(records.length, 0);
    assert.equal(fs.readFileSync(path.join(inputDir, 'edit.txt'), 'utf8'), 'second version');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataRoot, 'watch-config.json'))).enabled, false);
    fs.writeFileSync(path.join(dataRoot, 'watch-config.json'), '{"enabled":true}');
    restarted.start();
    assert.equal(restarted.snapshot().status, 'paused');
    assert.ok(restarted.snapshot().error);
  } finally { restarted.close(); }
});

test('unsafe processed directory pauses instead of looping or overwriting unrelated documents', async t => {
  const { watch, rules, inputDir, outputDir, records } = engine(t);
  fs.symlinkSync(outputDir, path.join(inputDir, 'processed'), 'junction');
  fs.writeFileSync(path.join(inputDir, 'x.md'), 'test');
  watch.save(rules);
  await until(() => watch.snapshot().status === 'paused');
  assert.match(watch.snapshot().error, /暂停/);
  assert.equal(fs.existsSync(path.join(outputDir, 'x.md')), false);
  assert.equal(fs.existsSync(path.join(inputDir, 'x.md')), true);
  assert.equal(records.length, 0);
});

test('desktop-only routes, real workers, retry, cast, lexicon, subtitles and output archive', async t => {
  const { base, request, rules, inputDir, outputDir, agentToken, calls, events, service } = await desktop(t, { busyResponses: 1 });
  assert.equal((await fetch(base + '/local/watch')).status, 403);
  assert.equal((await fetch(base + '/local/watch', { headers: { Authorization: 'Bearer ' + agentToken } })).status, 403);
  assert.equal((await request('watch/pick', 'POST', undefined, { Origin: 'https://example.org' })).status, 403);
  assert.deepEqual(await (await request('watch/pick', 'POST')).json(), { folder: inputDir });
  assert.equal((await request('watch', 'PUT', { ...rules, outputDir: inputDir })).status, 400);
  assert.equal((await request('watch', 'PUT', { ...rules, enabled: undefined })).status, 400);
  assert.equal((await request('watch', 'PUT', rules, { 'Content-Type': 'text/plain' })).status, 415);
  const getWatch = async () => (await request('watch')).json();
  assert.equal((await getWatch()).config.enabled, false);
  const sheet = { name: '剧组', roles: [{ name: '林', voiceId: 'rain', instruction: '' }] };
  assert.ok((await request('cast-sheets', 'POST', sheet)).ok);
  fs.writeFileSync(path.join(inputDir, '配音.txt'), Buffer.from('\uFEFF林：行长来了。\n风停了。', 'utf16le'));
  const settings = { ...rules, castSheetName: sheet.name, mode: 'script', includeSpeakers: true, masterPreset: 'podcast' };
  assert.equal((await request('watch', 'PUT', settings)).status, 200);
  await until(async () => (await (await request('tasks')).json()).watch.task?.waiting);
  assert.ok(service.isBusy());
  assert.equal((await fetch(base + '/api/speech', { method: 'POST' })).status, 409);
  const status = await until(async () => {
    const current = await getWatch();
    return current.history.length && current;
  });
  assert.equal(status.processed, 1, JSON.stringify(status.history));
  assert.deepEqual(calls, [['航掌来了。', 'rain'], ['风停了。', 'voicetrack-narrator']]);
  assert.match(fs.readFileSync(path.join(outputDir, '配音.srt'), 'utf8'), /林.*行长来了/);
  assert.equal(fs.readFileSync(path.join(outputDir, '配音.wav')).toString('ascii', 0, 4), 'RIFF');
  assert.ok(fs.existsSync(path.join(inputDir, 'processed/配音.txt')));
  const headers = { Authorization: 'Bearer ' + agentToken };
  const { items } = await (await fetch(base + '/api/v1/outputs', { headers })).json();
  assert.equal(items[0].source, '热文件夹');
  assert.deepEqual(items[0].voiceRefs.map(ref => ref.voiceId), ['rain', 'voicetrack-narrator']);
  assert.equal(items[0].title, '配音');
  assert.deepEqual(events.map(e => e.event), ['watch-start', 'watch-complete']);
  assert.equal((await (await request('watch/stop', 'POST')).json()).config.enabled, false);
});

test('only a stable file is rendered when the engine is already ready', async t => {
  const { watch, inputDir, rules, records } = engine(t);
  const file = path.join(inputDir, 'book.txt');
  fs.writeFileSync(file, 'draft');
  watch.save(rules);
  const start = performance.now();
  await sleep(260);
  fs.appendFileSync(file, ' final');
  await until(() => records.length);
  assert.ok(performance.now() - start >= 850);
  assert.equal(records[0].audioBuffer.toString(), 'draft final');
});

test('oversized manuscripts are quarantined before reading or contacting an engine', async t => {
  let renders = 0;
  const { watch, inputDir, rules } = engine(t, { render: async () => { renders++; } });
  const file = path.join(inputDir, 'huge.txt');
  fs.writeFileSync(file, '');
  fs.truncateSync(file, 10 * 1024 * 1024 + 1);
  watch.save(rules);
  await until(() => watch.snapshot().failed);
  assert.equal(renders, 0);
  assert.match(fs.readFileSync(path.join(inputDir, 'failed/huge.error.txt'), 'utf8'), /10 MiB/);
});

test('failed library archive rolls back only the new pair and redacts the storage exception', async t => {
  const { watch, rules, inputDir, outputDir } = engine(t, {
    getOutputs: () => ({ save: () => { throw new Error('private filename'); } })
  });
  fs.writeFileSync(path.join(inputDir, 'draft.txt'), 'fixture');
  fs.writeFileSync(path.join(outputDir, 'draft.srt'), 'KEEP');
  watch.save(rules);
  await until(() => watch.snapshot().failed);
  assert.deepEqual(fs.readdirSync(outputDir), ['draft.srt']);
  assert.equal(fs.readFileSync(path.join(outputDir, 'draft.srt'), 'utf8'), 'KEEP');
  assert.doesNotMatch(fs.readFileSync(path.join(inputDir, 'failed/draft.error.txt'), 'utf8'), /private/);
});

test('watch never ingests multiply linked files, hidden temp files or subdirectory contents', t => {
  const { watch, rules, root, inputDir } = engine(t);
  const file = path.join(root, 'linked.txt');
  fs.writeFileSync(file, 'ignore');
  fs.linkSync(file, path.join(inputDir, 'alias.txt'));
  fs.mkdirSync(path.join(inputDir, 'nested'));
  fs.writeFileSync(path.join(inputDir, 'nested/hidden.txt'), 'ignore');
  fs.writeFileSync(path.join(inputDir, '.hidden.md'), 'ignore');
  watch.save(rules);
  assert.equal(watch.snapshot().queued, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), 'ignore');
});

test('a missing directory never prevents disabling persisted monitoring', t => {
  const { watch, rules, inputDir, dataRoot } = engine(t);
  watch.save(rules);
  fs.rmdirSync(inputDir);
  const snapshot = watch.stop();
  assert.equal(snapshot.config.enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataRoot, 'watch-config.json'))).enabled, false);
});

test('backup excludes watch rule paths and cannot import monitoring from another machine', async t => {
  const { exportArchive, parseArchive } = require('../backup');
  const { watch, dataRoot, rules, inputDir } = engine(t);
  watch.save(rules);
  fs.writeFileSync(path.join(dataRoot, 'runtime-settings.json'), '{"device":"cpu"}');
  const archive = exportArchive(dataRoot);
  assert.equal(parseArchive(archive).has('watch-config.json'), false);
  assert.equal(archive.includes(inputDir), false);
  const { buildZip } = require('../../src/ui/audio');
  const foreign = Buffer.from(await buildZip([{ name: 'watch-config.json',
    data: Buffer.from(JSON.stringify(rules)) }]).arrayBuffer());
  assert.throws(() => parseArchive(foreign));
});

test('structured watch diagnostics retain only safe fields', t => {
  const { dataRoot, inputDir } = directories(t);
  const logger = require('../logger').createLogger(dataRoot);
  for (const event of ['watch-start', 'watch-complete', 'watch-error']) {
    logger.record(event, { file: inputDir, text: 'private fixture', durationMs: 100 });
  }
  const items = logger.recent();
  assert.equal(items.length, 3);
  assert.ok(items.every(item => item.durationMs === 100 && !Object.hasOwn(item, 'file') && !Object.hasOwn(item, 'text')));
});

test('watch routes reject unexpected parameters and methods, including stop using GET', async t => {
  const { request, rules } = await desktop(t);
  assert.equal((await request('watch?path=other')).status, 400);
  assert.equal((await request('watch/stop')).status, 405);
  assert.equal((await request('watch/pick', 'PUT', {})).status, 405);
  assert.equal((await request('watch', 'PUT', { ...rules, unknown: 'x' })).status, 400);
  assert.equal((await request('watch', 'PUT', { ...rules, castSheetName: 'x'.repeat(20000) })).status, 413);
  assert.equal((await (await request('watch')).json()).config.enabled, false);
});

test('watch renders compressed DOCX, EPUB and GB18030 Markdown as MP3 with SRT', async t => {
  const { buildZip } = require('../../src/ui/audio');
  const { request, inputDir, outputDir, rules } = await desktop(t);
  const zip = async (name, text) => Buffer.from(await buildZip([{ name, data: Buffer.from(text) }]).arrayBuffer());
  fs.writeFileSync(path.join(inputDir, 'document.docx'), await zip('word/document.xml', '<w:p><w:t>下雨。</w:t></w:p>'));
  fs.writeFileSync(path.join(inputDir, 'book.epub'), await zip('ch01.xhtml', '<html><body><p>天晴。</p></body></html>'));
  fs.writeFileSync(path.join(inputDir, 'note.md'), Buffer.from('c4e3bac3', 'hex'));
  const save = await request('watch', 'PUT', { ...rules, format: 'mp3', tone: 'warm', deEss: true });
  assert.equal(save.status, 200);
  const result = await until(async () => {
    const data = await (await request('watch')).json();
    return data.history.length === 3 && data;
  }, 20000);
  assert.equal(result.processed, 3, JSON.stringify(result.history));
  for (const [base, text] of [['document', '下雨'], ['book', '天晴'], ['note', '你好']]) {
    assert.ok(fs.statSync(path.join(outputDir, base + '.mp3')).size > 256);
    assert.ok(fs.readFileSync(path.join(outputDir, base + '.srt'), 'utf8').includes(text));
  }
});

test('malformed archive is quarantined with a generic message, not its contents', async t => {
  const { request, inputDir, rules, calls } = await desktop(t);
  fs.writeFileSync(path.join(inputDir, 'invalid.docx'), 'private fixture, not a ZIP');
  const save = await request('watch', 'PUT', rules);
  assert.equal(save.status, 200);
  await until(async () => (await (await request('watch')).json()).failed);
  assert.deepEqual(calls, []);
  const message = fs.readFileSync(path.join(inputDir, 'failed/invalid.error.txt'), 'utf8');
  assert.match(message, /文稿/);
  assert.doesNotMatch(message, /private|ZIP/);
});
