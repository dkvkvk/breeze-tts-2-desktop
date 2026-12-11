'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { start } = require('../server');
const { wavFromPcm } = require('../audio-export');
const { createProjects } = require('../../plugins/ai-director/projects');
const { reviewStoryboard } = require('../../plugins/ai-director/critic');
const { heuristicStoryboard } = require('../../plugins/ai-director/llm');

function board(shots) {
  return { title: '书店', cast: [{ name: '林默', voiceId: 'saved-voice', voiceDesign: '沉稳' }],
    shots: shots.map((shot, index) => ({
      id: randomUUID(), index: index + 1, text: '门开了。', speaker: '林默', instruction: '轻声',
      cfgScale: 1.7, pauseMs: 550, ...shot
    })) };
}

test('local storyboard extracts names before quoted speech and keeps every sentence in the same role', () => {
  const result = heuristicStoryboard(
    '雨停了。林夏问：“今天还营业吗？”店主答道：“留了门。你找的那本书，我放在窗边。”两人走进书店。',
    'audiobook', [{ id: 'saved-narrator' }, { id: 'saved-linxia' }]
  );
  assert.deepEqual(result.cast.map(role => [role.name, role.voiceId]), [
    ['旁白', 'saved-narrator'], ['林夏', 'saved-linxia'], ['店主', '']
  ]);
  assert.deepEqual(result.shots.map(({ speaker, text }) => [speaker, text]), [
    ['旁白', '雨停了。'], ['林夏', '今天还营业吗？'], ['店主', '留了门。'],
    ['店主', '你找的那本书，我放在窗边。'], ['旁白', '两人走进书店。']
  ]);
  assert.match(result.shots[1].instruction, /疑问/u);
});

test('local storyboard handles spoken cues around quote variants and retains explicit script labels', () => {
  const result = heuristicStoryboard(
    '林夏低声问道，「到了吗？」\n店主回答『快了！再等半分钟。』\n主持A："欢迎回来。"\n纪问：我来介绍。', 'podcast'
  );
  assert.deepEqual(result.shots.map(({ speaker, text }) => [speaker, text]), [
    ['林夏', '到了吗？'], ['店主', '快了！'], ['店主', '再等半分钟。'],
    ['主持A', '欢迎回来。'], ['纪问', '我来介绍。']
  ]);
});

test('projects preserve source, cast, Takes and undo audio after a restart', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'director-projects-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createProjects(dir);
  const draft = { title: '书店广播剧', article: '林默：门开了。', board: board([{}]) };
  const project = store.create(draft);
  const shot = project.board.shots[0];
  const wav = wavFromPcm(Buffer.alloc(48000, 3));
  const metadata = { text: shot.text, speaker: shot.speaker, voiceId: 'saved-voice', cfgScale: 2.1, instruction: '低沉' };
  const first = store.addTake(project.id, shot.id, wav, metadata).takes[0];
  store.lockTake(project.id, shot.id, first.id);
  for (let index = 0; index < 4; index++) store.addTake(project.id, shot.id, wav, { ...metadata, instruction: 'Take ' + index });
  const restarted = createProjects(dir);
  const restored = restarted.get(project.id);
  assert.equal(restored.article, draft.article);
  assert.deepEqual(restored.board.cast, draft.board.cast);
  const { locked, takes } = restored.media[shot.id];
  assert.equal(locked, first.id);
  assert.equal(takes.length, 3);
  assert.equal(takes[0].instruction, 'Take 3');
  assert.equal(takes.find(take => take.id === locked).cfgScale, 2.1);
  assert.deepEqual(fs.readFileSync(restarted.takeFile(project.id, shot.id, locked)), wav);
  const folder = path.dirname(restarted.takeFile(project.id, shot.id, locked));
  assert.equal(fs.readdirSync(folder).filter(name => name.endsWith('.wav')).length, 3);
  const applied = restarted.update(project.id, { ...restored, previous: restored.board, board: board([{}]) });
  assert.ok(applied.media[shot.id]);
  assert.throws(() => restarted.update(project.id, restored), { status: 409 });
  const undone = restarted.update(project.id, { ...applied, board: applied.previous, previous: null });
  assert.equal(undone.media[shot.id].locked, locked);
  assert.equal(restarted.lockTake(project.id, shot.id, '').locked, '');
  assert.throws(() => restarted.get('../project.json'), { status: 404 });
  restarted.remove(project.id);
  assert.deepEqual(restarted.list(), []);
});

test('Critic splits long turns, restores omissions, cleans directions and normalizes roles', () => {
  const intact = '上午，客人来到了。';
  const missing = '门外传来了三下敲门声。';
  const long = '远处下雪了，'.repeat(18) + '林默走过来。';
  const input = board([{ text: intact }, { text: '（镜头慢慢推近）' + long + '[笑]', speaker: '林 默' }]);
  const result = reviewStoryboard(intact + '\n' + missing + '\n' + long, input);
  assert.equal(result.summary.split, 1);
  assert.equal(result.summary.missing, 1);
  assert.equal(result.summary.directions, 1);
  assert.equal(result.summary.roles, 1);
  assert.equal(result.board.shots[0].id, input.shots[0].id);
  assert.equal(result.board.shots[1].text, missing);
  assert.ok(result.board.shots.slice(2).every(shot => shot.speaker === '林默' && Array.from(shot.text).length <= 75));
  assert.equal(result.board.shots.slice(2).map(shot => shot.text).join(''), long + '[笑]');
});

test('AI Director routes persist PCM, reject missing auth and optionally accept model corrections', async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'director-http-'));
  const token = 'director-test-desktop';
  const repoPluginsDir = path.resolve(__dirname, '../../plugins');
  const { createPluginManager } = require('../plugins');
  const manager = createPluginManager({ dataRoot, repoPluginsDir, registryBases: [] });
  await manager.install('ai-director');
  const getBackendHandler = manager.getBackendHandler;
  manager.getBackendHandler = (id, context) => getBackendHandler(id, {
    ...context,
    fetcher: async (url, request) => {
      assert.match(url, /chat\/completions$/);
      const content = JSON.parse(request.body).messages[1].content;
      const corrections = JSON.parse(content).shots.map(shot => ({ id: shot.id, speaker: '林默' }));
      return Response.json({ choices: [{ message: { content: JSON.stringify({ corrections }) } }] });
    }
  });
  const { server, port } = await start({
    port: 32296, desktopToken: token, pluginManager: manager, backend: { getPaths: () => ({ dataRoot }) }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  const host = 'http://127.0.0.1:' + port;
  const api = host + '/plugins/ai-director/api';
  const auth = { 'X-VoiceTrack-Desktop': token };
  const call = (route, method = 'GET', value) => fetch(api + route, {
    method, headers: value instanceof FormData ? auth : { ...auth, 'Content-Type': 'application/json' },
    body: value === undefined || value instanceof FormData ? value : JSON.stringify(value)
  });
  assert.equal((await fetch(api + '/projects')).status, 403);
  const storyboard = await call('/storyboard', 'POST', {
    article: '林夏问：“开门吗？”\n店主答道：“开了。”', mode: 'local'
  });
  assert.equal(storyboard.status, 200);
  assert.deepEqual((await storyboard.json()).storyboard.shots.map(shot => shot.speaker), ['林夏', '店主']);
  const layout = board([{}]);
  const res = await call('/projects', 'POST', { title: '项目', article: '门开了。', board: layout });
  assert.equal(res.status, 201);
  const { id } = await res.json();
  const route = '/projects/' + id + '/shots/' + layout.shots[0].id;
  const form = new FormData();
  const audio = wavFromPcm(Buffer.alloc(900));
  form.set('wav', new Blob([audio]), 'take.wav');
  form.set('settings', JSON.stringify({ text: '门开了。', speaker: '林默', voiceId: 'saved-voice', cfgScale: 1.6, instruction: 'test' }));
  const uploaded = await call(route + '/takes', 'POST', form);
  assert.equal(uploaded.status, 201);
  const { takes: [take] } = await uploaded.json();
  assert.deepEqual(Buffer.from(await (await call(route + '/takes/' + take.id)).arrayBuffer()), audio);
  assert.equal((await fetch(api + route + '/takes/' + take.id)).status, 403);
  assert.equal((await call(route + '/lock', 'PUT', { takeId: take.id })).status, 200);
  assert.equal((await call('/config', 'POST', { baseURL: 'https://example.invalid/v1', model: 'mock', apiKey: 'test-fixture' })).status, 200);
  const cfg = await (await call('/config')).json();
  assert.equal(cfg.hasKey, true);
  assert.equal((await fetch(host + '/plugins/ai-director/config.json', { headers: auth })).status, 404);
  const corrected = await (await call('/critic', 'POST', {
    article: '门开了。', board: board([{ speaker: '临时演员' }]), useModel: true
  })).json();
  assert.equal(corrected.summary.roles, 1);
  assert.equal(corrected.board.shots[0].speaker, '林默');
});
