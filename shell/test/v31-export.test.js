'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { directory, filename, save } = require('../routes/quick-export');
const { exportArchive, importArchive, storedArchive, previewArchive } = require('../backup');
const { start } = require('../server');
function setup(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const base = fs.mkdtempSync(path.join(parent, 'v31-export-'));
  const folder = path.join(base, 'Output folder with spaces');
  const dataRoot = path.join(base, 'data');
  fs.mkdirSync(folder);
  fs.mkdirSync(dataRoot);
  t.after(() => {
    assert.equal(path.dirname(base), parent);
    assert.match(path.basename(base), /^v31-export-[a-zA-Z0-9]{6}$/);
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { folder, dataRoot, base };
}
test('reject root, system folder and overlapping application directories', t => {
  const { folder, dataRoot, base } = setup(t);
  assert.equal(directory(folder, [dataRoot]), folder);
  for (const bad of [path.parse(folder).root, process.env.SystemRoot || '/etc', base, dataRoot, '..', 'relative']) {
    assert.throws(() => directory(bad, [dataRoot]));
  }
});
test('reject symlink or Windows junction anywhere in the path', t => {
  const { folder, dataRoot, base } = setup(t);
  const link = path.join(base, 'linked');
  fs.mkdirSync(path.join(folder, 'child'));
  fs.symlinkSync(folder, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => directory(link, [dataRoot]));
  assert.throws(() => directory(path.join(link, 'child'), [dataRoot]));
});
if (process.platform === 'win32') test('simulated Windows short TMP alias resolves only for the same directory identity', t => {
  const { folder, base } = setup(t);
  const alias = path.join(base, 'RUNNER~1');
  const lstat = fs.lstatSync.bind(fs);
  const canonical = fs.realpathSync.native;
  t.mock.method(fs, 'lstatSync', (p, ...args) => lstat(p === alias ? folder : p, ...args));
  t.mock.method(fs.realpathSync, 'native', (p, ...args) => canonical(p === alias ? folder : p, ...args));
  assert.equal(directory(alias, []), folder);
});
test('export filenames cannot be paths, device names or programs', () => {
  assert.equal(filename('山间来信.wav'), '山间来信.wav');
  for (const name of ['../demo.wav', 'C:\\app.wav', 'audio.wav:stream', 'nul.wav', 'COM1.txt', 'evil.exe', '.hidden.wav']) {
    assert.throws(() => filename(name));
  }
});
test('exclusive saves never replace a prior file', async t => {
  const { folder } = setup(t);
  assert.equal(await save(folder, [], 'track.wav', Buffer.from('source')), 'track.wav');
  assert.equal(await save(folder, [], 'track.wav', Buffer.from('duplicate')), 'track (1).wav');
  assert.equal(fs.readFileSync(path.join(folder, 'track.wav'), 'utf8'), 'source');
});
test('backup does not disclose a local folder or import one, and restores device without erasing folder', t => {
  const { dataRoot, folder } = setup(t);
  const file = 'runtime-settings.json';
  const settings = path.join(dataRoot, file);
  fs.writeFileSync(settings, JSON.stringify({ device: 'cpu', exportDir: folder }));
  assert.ok(!exportArchive(dataRoot).includes(Buffer.from('Output folder')));
  const archive = obj => storedArchive([[file, Buffer.from(JSON.stringify(obj))]]);
  assert.throws(() => previewArchive(dataRoot, archive({ device: 'cpu', exportDir: folder })));
  const safe = archive({ device: 'auto' });
  importArchive(dataRoot, safe, previewArchive(dataRoot, safe).previewId);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings)), { device: 'auto', exportDir: folder });
});
test('desktop-only picker determines the folder, not arbitrary renderer paths', async t => {
  const { dataRoot, folder } = setup(t);
  const token = 'test-desktop';
  const bound = await start({ port: 0, desktopToken: token, uiDir: path.resolve(__dirname, '../../src/ui'),
    installDir: dataRoot, backend: { getPaths: () => ({ dataRoot }) }, hooks: { pickExportFolder: async () => folder } });
  t.after(() => bound.server.close());
  const url = 'http://127.0.0.1:' + bound.port + '/local/export';
  const headers = { 'X-VoiceTrack-Desktop': token };
  assert.equal((await fetch(url, { method: 'POST' })).status, 403);
  const picked = await fetch(url, { headers, method: 'POST', body: '{"folder":"not-used"}' });
  assert.equal((await picked.json()).folder, folder);
  const saved = await fetch(url + '/save?name=demo.wav', { headers, method: 'POST', body: 'fixture' });
  assert.equal(saved.status, 201);
  assert.equal(fs.readFileSync(path.join(folder, 'demo.wav'), 'utf8'), 'fixture');
  assert.equal((await (await fetch(url, { headers, method: 'DELETE' })).json()).folder, '');
});
