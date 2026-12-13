'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { exportArchive, parseArchive, storedArchive, previewArchive, importArchive } = require('../backup');
const createRoutes = require('../routes/backup');
const { authorize, json } = require('../routes/http-utils');

function rootFor(t) {
  const base = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, 'voicetrack-backup-test-'));
  assert.equal(path.dirname(root), base);
  assert.match(path.basename(root), /^voicetrack-backup-test-[a-zA-Z0-9]+$/u);
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), base);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}
const word = (id, pattern, replacement) => ({
  id, pattern, replacement, scope: 'zh', isRegex: false, wholeWord: false, enabled: true, note: ''
});
const write = (root, name, value) => fs.writeFileSync(path.join(root, name), JSON.stringify(value));
const read = (root, name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const archive = files => storedArchive(Object.entries(files).map(([name, value]) => [name, Buffer.from(JSON.stringify(value))]));

test('configuration backup is an allowlisted ZIP and ignores provider/config/models/audio files', t => {
  const root = rootFor(t);
  write(root, 'lexicon.json', [word('word1', '行长', '航掌')]);
  write(root, 'runtime-settings.json', { device: 'cpu' });
  write(root, 'voices-meta.json', { fixture: { displayName: '测试音色', favorite: true, tags: ['旁白'] } });
  write(root, 'design-presets.json', [{ name: '试音', instruction: '自然朗读', cfgScale: 2, temperature: 0.2, seed: 4 }]);
  write(root, 'cast-sheets.json', [{ name: '试验剧组', roles: [{ name: '旁白', voiceId: 'fixture', instruction: '' }] }]);
  // Synthetic names and harmless contents only. No app configuration is read.
  fs.mkdirSync(path.join(root, 'plugin-data', 'test-plugin'), { recursive: true });
  write(root, 'ai-provider.json', { ignored: 'FIXTURE_PROVIDER_ONLY' });
  write(root, 'plugin-data/test-plugin/config.json', { ignored: 'FIXTURE_CONFIG_ONLY' });
  fs.writeFileSync(path.join(root, 'sample.gguf'), 'FIXTURE_MODEL_ONLY');
  fs.writeFileSync(path.join(root, 'sample.wav'), 'FIXTURE_AUDIO_ONLY');
  const bytes = exportArchive(root);
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  const entries = parseArchive(bytes);
  assert.deepEqual([...entries.keys()].sort(), ['cast-sheets.json', 'design-presets.json', 'lexicon.json',
    'runtime-settings.json', 'voices-meta.json']);
  assert.doesNotMatch(bytes.toString('utf8'), /FIXTURE_(?:PROVIDER|CONFIG|MODEL|AUDIO)|ai-provider\.json|(?:apiKey|encryptedKey)/u);
  assert.equal(JSON.parse(entries.get('design-presets.json')).at(0).cfgScale, 2);
});

test('preview merge reports row changes without writing; restoration preserves local-only rows and is idempotent', t => {
  const local = rootFor(t);
  const remote = rootFor(t);
  write(remote, 'lexicon.json', [word('first', '门', '门户'), word('second', '书', '书籍')]);
  write(remote, 'voices-meta.json', { sample: { favorite: true, tags: ['旁白'] } });
  write(local, 'lexicon.json', [word('first', '门', '房门'), word('local', '灯', '灯光')]);
  write(local, 'voices-meta.json', { other: { note: '保留本地' } });
  const old = fs.readFileSync(path.join(local, 'lexicon.json'));
  const transfer = exportArchive(remote);
  const first = previewArchive(local, transfer);
  assert.equal(first.previewId.length, 64);
  assert.deepEqual(first.summary, [
    { name: 'lexicon.json', added: 1, updated: 1, unchanged: 0 },
    { name: 'voices-meta.json', added: 1, updated: 0, unchanged: 0 }
  ]);
  assert.deepEqual(fs.readFileSync(path.join(local, 'lexicon.json')), old);
  importArchive(local, transfer, first.previewId);
  assert.deepEqual(read(local, 'lexicon.json').map(x => [x.id, x.replacement]), [
    ['first', '门户'], ['local', '灯光'], ['second', '书籍']
  ]);
  assert.deepEqual(read(local, 'voices-meta.json'), { other: { note: '保留本地' }, sample: { favorite: true, tags: ['旁白'] } });
  const repeated = previewArchive(local, transfer);
  assert.ok(repeated.summary.every(x => x.added === 0 && x.updated === 0 && x.unchanged > 0));
  const stat = fs.statSync(path.join(local, 'lexicon.json'));
  importArchive(local, transfer, repeated.previewId);
  assert.equal(fs.statSync(path.join(local, 'lexicon.json')).mtimeMs, stat.mtimeMs);
});

test('preview IDs bind the exact archive and previous state; mismatches do not write', t => {
  const root = rootFor(t);
  const desired = archive({ 'runtime-settings.json': { device: 'cpu' } });
  const different = archive({ 'runtime-settings.json': { device: 'auto' } });
  const preview = previewArchive(root, desired);
  assert.throws(() => importArchive(root, desired, ''), { status: 409 });
  assert.throws(() => importArchive(root, different, preview.previewId), { status: 409 });
  assert.equal(fs.existsSync(path.join(root, 'runtime-settings.json')), false);
  write(root, 'runtime-settings.json', { device: 'auto' });
  assert.throws(() => importArchive(root, desired, preview.previewId), { status: 409 });
  assert.deepEqual(read(root, 'runtime-settings.json'), { device: 'auto' });
});

test('credentials and unknown or invalid metadata are blocked before export and before preview', t => {
  const root = rootFor(t);
  const inspect = bad => assert.throws(() => previewArchive(root, archive(bad)), { status: 400 });
  inspect({ 'voices-meta.json': { fixture: { apiKey: 'synthetic-nonsecret-fixture' } } });
  inspect({ 'design-presets.json': [{ name: '坏参数', instruction: '正常文字', temperature: 2.1 }] });
  inspect({ 'cast-sheets.json': [{ name: '空角色', roles: [] }] });
  inspect({ 'runtime-settings.json': { device: 'gpu' } });
  inspect({ 'lexicon.json': [{ ...word('demo', '甲', '乙'), enabled: 'yes' }] });
  write(root, 'voices-meta.json', { sample: { displayName: 'Bearer synthetic-example-value-not-real' } });
  assert.throws(() => exportArchive(root), /疑似凭据/u);
});

test('archive path allowlist, CRC, entry counts and both size budgets are enforced', () => {
  const one = archive({ 'runtime-settings.json': { device: 'cpu' } });
  const normal = parseArchive(one);
  assert.equal(normal.size, 1);
  assert.throws(() => storedArchive([['unrelated.txt', Buffer.from('fixture')]]), { status: 400 });
  const modified = Buffer.from(one);
  modified[30 + 'runtime-settings.json'.length] ^= 1;
  assert.throws(() => parseArchive(modified), { status: 400 });
  assert.throws(() => parseArchive(one, { archive: one.length - 1 }), { status: 413 });
  assert.throws(() => parseArchive(one, { expanded: normal.values().next().value.length - 1 }), { status: 413 });
  const two = archive({ 'runtime-settings.json': { device: 'cpu' }, 'lexicon.json': [] });
  assert.throws(() => parseArchive(two, { entries: 1 }), { status: 413 });
});

test('a normal path component cannot be substituted with an incompatible entry', t => {
  const root = rootFor(t);
  fs.writeFileSync(path.join(root, 'plugin-data'), 'not a directory');
  assert.throws(() => exportArchive(root), { status: 409 });
  assert.equal(fs.readFileSync(path.join(root, 'plugin-data'), 'utf8'), 'not a directory');
});

test('a second-file storage failure rolls back previously overwritten and created files', t => {
  const root = rootFor(t);
  write(root, 'runtime-settings.json', { device: 'auto' });
  const incoming = archive({
    'runtime-settings.json': { device: 'cpu' },
    'lexicon.json': [word('created', '字', '词')],
    'design-presets.json': [{ name: '试音', instruction: '自然朗读' }]
  });
  const snapshot = fs.readFileSync(path.join(root, 'runtime-settings.json'));
  const { previewId } = previewArchive(root, incoming);
  assert.throws(() => importArchive(root, incoming, previewId, { beforeReplace(index) {
    if (index === 2) throw new Error('simulated storage failure');
  } }), /已回滚/u);
  assert.deepEqual(fs.readdirSync(root), ['runtime-settings.json']);
  assert.deepEqual(fs.readFileSync(path.join(root, 'runtime-settings.json')), snapshot);
});

test('local backup handlers require desktop auth, byte uploads and a matching preview header', async t => {
  const root = rootFor(t);
  const token = 'backup-test-fixture';
  const backup = createRoutes({ backend: { getPaths: () => ({ dataRoot: root }) }, busy: () => false });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const denied = authorize(req, url.pathname, Buffer.from(token));
    if (denied) return json(res, { error: denied }, 403);
    return backup(req, res, url);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/local/backup/';
  assert.equal((await fetch(base + 'export')).status, 403);
  const body = archive({ 'runtime-settings.json': { device: 'cpu' } });
  const headers = { 'X-VoiceTrack-Desktop': token, 'Content-Type': 'application/octet-stream' };
  const post = (route, extra) => fetch(base + route, { method: 'POST', body, headers: { ...headers, ...extra } });
  assert.equal((await post('import')).status, 409);
  assert.equal((await post('preview', { 'Content-Type': 'application/json' })).status, 415);
  const preview = await (await post('preview')).json();
  assert.equal((await post('import', { 'X-VoiceTrack-Preview': preview.previewId })).status, 200);
  const exported = await fetch(base + 'export', { headers });
  assert.match(exported.headers.get('content-disposition'), /VoiceTrackStudio\.vtbak/u);
  assert.equal(read(root, 'runtime-settings.json').device, 'cpu');
  assert.equal(parseArchive(Buffer.from(await exported.arrayBuffer())).size, 1);
});

test('restoring changed metadata for a recorded project makes one repeatable copy and preserves the original Take', t => {
  const { createProjects } = require('../../plugins/ai-director/projects');
  const { wavFromPcm, pcm24kWav } = require('../audio-export');
  const root = rootFor(t);
  const store = createProjects(path.join(root, 'plugin-data', 'ai-director'));
  const shot = { id: '0d2f7777-5555-4444-a888-000000000001', text: '合成播放样本。', speaker: '旁白' };
  const project = store.create({ title: '本机原稿', article: shot.text, board: { title: '本机原稿', cast: [], shots: [shot] } });
  const wav = wavFromPcm(Buffer.alloc(4800, 2));
  const group = store.addTake(project.id, shot.id, wav, shot);
  const takeId = group.takes[0].id;
  store.lockTake(project.id, shot.id, takeId);
  const original = store.get(project.id);
  const name = 'plugin-data/ai-director/projects/' + project.id + '/project.json';
  const entries = parseArchive(exportArchive(root));
  assert.deepEqual([...entries.keys()], [name]);
  const metadata = JSON.parse(entries.get(name));
  assert.deepEqual(metadata.media, {});
  const incoming = archive({ [name]: { ...metadata, title: '导入的改稿', article: '不同的正文。' } });
  const first = previewArchive(root, incoming);
  assert.equal(first.projectCopies, 1);
  assert.deepEqual(first.summary, [{ name: 'director-projects', added: 1, updated: 0, unchanged: 0 }]);
  importArchive(root, incoming, first.previewId);
  const alternative = store.list().find(record => record.id !== project.id);
  assert.equal(alternative.title, '导入的改稿');
  assert.deepEqual(store.get(alternative.id).media, {});
  assert.deepEqual(store.get(project.id), original);
  const retained = fs.readFileSync(store.takeFile(project.id, shot.id, takeId));
  assert.deepEqual(retained, wav);
  assert.equal(pcm24kWav(retained).length, 4800);
  const second = previewArchive(root, incoming);
  assert.deepEqual(second.summary, [{ name: 'director-projects', added: 0, updated: 0, unchanged: 1 }]);
  importArchive(root, incoming, second.previewId);
  assert.equal(store.list().length, 2);
});

test('restoring changed project settings bumps the local revision and blocks stale editors', t => {
  const { createProjects } = require('../../plugins/ai-director/projects');
  const root = rootFor(t);
  const store = createProjects(path.join(root, 'plugin-data', 'ai-director'));
  const project = store.create({ title: '原稿', article: '原文' });
  const name = 'plugin-data/ai-director/projects/' + project.id + '/project.json';
  const incoming = archive({ [name]: { ...project, title: '已恢复稿件' } });
  const preview = previewArchive(root, incoming);
  importArchive(root, incoming, preview.previewId);
  assert.equal(store.list().length, 1);
  assert.equal(store.get(project.id).revision, project.revision + 1);
  assert.throws(() => store.update(project.id, { ...project, article: '已过期正文' }), { status: 409 });
  assert.equal(previewArchive(root, incoming).summary[0].unchanged, 1);
});
