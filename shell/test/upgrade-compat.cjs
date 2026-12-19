'use strict';

// Explicit offline suite: the normal CI checkout may not contain release history.
// Load only pinned, local Git objects, never a user installation or profile.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const repo = path.resolve(__dirname, '../..');
const previous = {
  '2.9.1': 'd841632ce77931b5f187e5a7f7d572ac71081767',
  '3.0.0': '8d044eb405a962d3c02aff42ef4d62b35d7f3d36',
  '3.1.0': 'c5c353e2059790ac140c7ca9aa401ed80818d9d2'
};
const git = (args, input) => execFileSync('git', ['--no-replace-objects', ...args], {
  cwd: repo, input, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }
});
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function extract(version, dest) {
  const commit = previous[version];
  const names = git(['ls-tree', '-r', '--name-only', commit, '--', 'shell/package.json',
    'shell/outputs.js', 'shell/chapter-jobs.js', 'shell/plugins.js', 'shell/audio-export.js',
    'shell/audio', 'shell/presets/voicetrack-narrator.breeze', 'shell/presets/voicetrack-elder.breeze',
    'src/ui/chapter.js', 'src/ui/longform.js',
    'plugins']).toString().trim().split('\n');
  const blobs = git(['cat-file', '--batch'], names.map(n => commit + ':' + n + '\n').join(''));
  let offset = 0;
  for (const name of names) {
    assert.match(name, /^(?:shell|plugins|src)\/[\w./-]+$/);
    assert.ok(!name.split('/').includes('..'));
    const end = blobs.indexOf(10, offset);
    const header = blobs.toString('ascii', offset, end);
    assert.match(header, /^[a-f0-9]+ blob \d+$/);
    offset = end + 1 + Number(header.split(' ')[2]);
    const file = path.join(dest, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, blobs.subarray(end + 1, offset), { flag: 'wx' });
    assert.equal(blobs[offset], 10);
    offset++;
  }
  assert.equal(offset, blobs.length);
  assert.equal(read(path.join(dest, 'shell/package.json')).version, version);
}

function snapshot(dir) {
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true })
    .filter(name => fs.lstatSync(path.join(dir, name)).isFile())
    .map(name => [name, digest(path.join(dir, name))]));
}

// Exercise the actual NSIS allowlists as a filesystem simulation. Never run an installer.
function transfer(source, backup, target) {
  const nsis = fs.readFileSync(path.join(repo, 'shell/build/installer.nsh'), 'utf8');
  for (const [action, from, to] of [['Stage', source, backup], ['Restore', backup, target]]) {
    assert.ok(nsis.includes('!insertmacro VoiceTrackItems VoiceTrack' + action));
    const pattern = /^\s*!insertmacro \$\{ACTION\} "([\w.-]+)"/gm;
    for (const [, name] of nsis.matchAll(pattern)) {
      assert.ok(name !== '.' && name !== '..');
      const file = path.join(from, name);
      if (fs.existsSync(file)) fs.renameSync(file, path.join(to, name));
    }
    assert.deepEqual(fs.readdirSync(from), [], 'missing ' + action + ' entry');
  }
}

function jobs(code, dataRoot) {
  return require(path.join(code, 'shell/chapter-jobs')).createChapterJobs({
    root: path.join(dataRoot, 'chapter-jobs'), chapter: require(path.join(code, 'src/ui/chapter')),
    audio: require(path.join(code, 'src/ui/longform')), modelPath: () => 'fixture-model',
    request: async () => new Response(Buffer.alloc(4800, 1), { headers: { 'Content-Type': 'audio/pcm' } })
  });
}

function manager(code, dataRoot) {
  return require(path.join(code, 'shell/plugins')).createPluginManager({
    dataRoot, repoPluginsDir: path.join(code, 'plugins'), registryBases: [],
    fetcher: async () => assert.fail('unexpected network access')
  });
}

for (const version of Object.keys(previous)) {
  test(version + ' → ' + require('../package.json').version + ' isolated profile', async t => {
    const tmp = fs.mkdtempSync(path.join(repo, '.qa-upgrade-'));
    t.after(() => {
      assert.equal(path.dirname(fs.realpathSync(tmp)), fs.realpathSync(repo));
      assert.match(path.basename(tmp), /^\.qa-upgrade-[a-zA-Z0-9]{6}$/);
      assert.ok(!fs.lstatSync(tmp).isSymbolicLink());
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    });
    const [old, source, backup, dataRoot] = ['code', '旧工作室', '暂存', '新工作室'].map(name => {
      const dir = path.join(tmp, name);
      fs.mkdirSync(dir);
      return dir;
    });
    extract(version, old);
    const wav = require('../audio-export').wavFromPcm(Buffer.alloc(4800, 1));
    const srt = '1\n00:00:00,000 --> 00:00:00,100\n林夏';
    const store = require(path.join(old, 'shell/outputs')).createOutputsStore({ dataRoot: source });
    const take = store.save({ title: '中文·试音', voice: '林夏', audioBuffer: wav, srtText: srt });
    store.update(take.id, { favorite: true, tags: ['对白'] });
    const legacy = store.list().items[0];
    const chapter = require(path.join(old, 'src/ui/chapter'));
    const session = jobs(old, source);
    const projects = [];
    for (const workspace of ['chapter', 'longform']) {
      const multi = workspace === 'chapter';
      const script = chapter.parse(multi ? '旁白：雨停了。\n林夏：出发吧。' : '旁白：雨停了。', 'script');
      assert.equal(script.roles.length, multi ? 2 : 1);
      for (const role of script.roles) role.voiceId = role.id === 'narrator' ? 'voicetrack-narrator' : 'voicetrack-elder';
      const { id } = session.create({ ...script, pauseMs: 250, workspace }, null, { origin: 'desktop' });
      await t.waitFor(() => assert.equal(session.isBusy(), false), { timeout: 8000 });
      assert.equal(session.status(id).state, 'complete', session.status(id).error);
      projects.push({ id, workspace });
    }
    const voice = 'voices/voicetrack-narrator.breeze';
    fs.mkdirSync(path.join(source, 'voices'));
    fs.copyFileSync(path.join(old, 'shell/presets/voicetrack-narrator.breeze'), path.join(source, voice));
    fs.copyFileSync(path.join(old, 'shell/presets/voicetrack-elder.breeze'), path.join(source, 'voices/voicetrack-elder.breeze'));
    const metadata = { 'voicetrack-narrator': { displayName: '林夏', tags: ['旁白'], favorite: true } };
    fs.mkdirSync(path.join(source, 'cache/IndexedDB'), { recursive: true });
    fs.writeFileSync(path.join(source, 'cache/IndexedDB/profile-marker'), version);
    if (version !== '2.9.1') fs.writeFileSync(path.join(source, 'voices-meta.json'), JSON.stringify(metadata));
    const bundled = read(path.join(old, 'plugins/registry.json')).plugins;
    assert.equal(bundled.length, version === '2.9.1' ? 4 : 6);
    for (const entry of bundled) {
      const dir = path.join(old, 'plugins', entry.id);
      for (const file of entry.files) assert.equal(digest(path.join(dir, file.path)), file.sha256);
      fs.cpSync(dir, path.join(source, 'plugins', entry.id), { recursive: true });
    }
    const installed = manager(old, source).setPluginEnabled('text-normalizer', false);
    const directorDir = 'plugin-data/ai-director';
    const director = require(path.join(old, 'plugins/ai-director/projects')).createProjects(path.join(source, directorDir));
    const shot = { id: randomUUID(), text: '雨停了。', speaker: '林夏' };
    const board = director.create({ title: '雨', article: shot.text, board: { title: '雨', cast: [], shots: [shot] } });
    const recording = director.addTake(board.id, shot.id, wav, shot).takes[0];
    director.lockTake(board.id, shot.id, recording.id);
    // Compare persisted records on both sides. In-memory optional values such
    // as an undefined segment slot are omitted by JSON serialization.
    const baseline = jobs(old, source);
    const original = snapshot(source);
    transfer(source, backup, dataRoot);
    assert.deepEqual(snapshot(dataRoot), original);

    await t.test('old chapter and longform jobs reopen with their WAV and SRT', async () => {
      const reopened = jobs(repo, dataRoot);
      for (const { id, workspace } of projects) {
        const project = reopened.project(id);
        assert.equal(project.editor.workspace, workspace);
        assert.equal(project.job.state, 'complete');
        assert.deepEqual(project.chapter, baseline.project(id).chapter);
        for (const name of ['chapter.wav', 'chapter.srt']) {
          const file = await reopened.artifactFile(id, name);
          assert.ok(file.size > 0);
          assert.equal(digest(file.path), original[path.relative(dataRoot, file.path)]);
          if (name === 'chapter.srt' && workspace === 'chapter') {
            assert.match(fs.readFileSync(file.path, 'utf8'), /雨停了[\s\S]+出发吧/);
          }
        }
      }
    });
    await t.test('installed versions, disabled state, director board and locked Take survive', () => {
      const list = rows => rows.map(({ id, version, enabled }) => ({ id, version, enabled }));
      const plugins = manager(repo, dataRoot).listInstalled();
      assert.equal(plugins.length, bundled.length);
      assert.deepEqual(list(plugins), list(installed));
      assert.equal(plugins.find(p => p.id === 'text-normalizer').enabled, false);
      const current = require('../../plugins/ai-director/projects').createProjects(path.join(dataRoot, directorDir));
      const project = current.get(board.id);
      assert.equal(project.board.shots[0].speaker, '林夏');
      assert.equal(project.media[shot.id].locked, recording.id);
      assert.deepEqual(fs.readFileSync(current.takeFile(board.id, shot.id, recording.id)), wav);
    });
    await t.test('preset bytes, Chinese labels and metadata remain accessible', async () => {
      assert.equal(digest(path.join(dataRoot, voice)), digest(path.join(old, 'shell/presets/voicetrack-narrator.breeze')));
      const token = randomUUID();
      const { server, port } = await require('../server').start({
        port: 0, desktopToken: token, uiDir: path.join(repo, 'src/ui'), backend: { getPaths: () => ({ dataRoot }) }
      });
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/local/voices-meta', {
          headers: { 'x-voicetrack-desktop': token }
        });
        assert.equal(response.status, 200);
        const meta = await response.json();
        const id = 'voicetrack-narrator';
        if (version === '2.9.1') assert.deepEqual(meta, {});
        else assert.deepEqual(meta[id], { ...metadata[id], note: '', hasReference: false });
        const profile = { id, saved: true, library: meta[id], metadata: { display_name: meta[id]?.displayName || legacy.voice } };
        assert.deepEqual(require('../../src/ui/voices-ui').filterLibrary([profile], { query: '林夏' }), [profile]);
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    });
    await t.test('new archive preserves the old favorite, tags, audio, captions and project files', () => {
      const open = () => require('../outputs').createOutputsStore({ dataRoot });
      const library = open();
      assert.deepEqual(library.list().items, [legacy]);
      const key = randomUUID();
      const first = library.save({ title: take.title, audioBuffer: wav, srtText: srt }, key);
      assert.equal(open().save({ audioBuffer: wav }, key).id, first.id);
      const rows = open().list().items;
      assert.equal(rows.length, 2);
      assert.deepEqual(rows.find(item => item.id === take.id), legacy);
      assert.deepEqual(fs.readFileSync(library.resolveAudio(take.id).filePath), wav);
      assert.equal(fs.readFileSync(library.resolveSrt(take.id).filePath, 'utf8'), srt);
      for (const [name, hash] of Object.entries(original)) {
        if (name !== path.join('outputs', 'index.json')) assert.equal(digest(path.join(dataRoot, name)), hash, name);
      }
    });
  });
}
