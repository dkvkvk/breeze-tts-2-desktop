'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { labelVoices, filterLibrary, createPreviewCache } = require('../../src/ui/voices-ui');
const voices = [
  { id: 'a', saved: true, library: { tags: ['英语'] } },
  { id: 'b', saved: true, metadata: { display_name: '林夏' }, library: { favorite: true, tags: ['女声', '英语'], note: '主角' } },
  { id: 'temp', saved: false }
];
test('voice filters combine favorites, tags and multiword search including notes', () => {
  assert.deepEqual(filterLibrary(voices, {}).map(v => v.id), ['b', 'a']);
  assert.deepEqual(filterLibrary(voices, { query: '林夏 主角', tag: '英语', favorites: true }), [voices[1]]);
  assert.deepEqual(filterLibrary(voices, { tag: '旁白' }), []);
});
test('preview cache distinguishes text, refreshes recency and releases evictions and invalidations', () => {
  const disposed = [];
  const cache = createPreviewCache(2, a => disposed.push(a));
  cache.set('a:短句', 1);
  cache.set('a:改写', 2);
  assert.equal(cache.get('a:短句'), 1);
  cache.set('b:短句', 3);
  assert.equal(cache.get('a:改写'), undefined);
  cache.clear();
  assert.deepEqual(disposed, [2, 1, 3]);
  assert.equal(cache.get('b:短句'), undefined);
});

test('same names have searchable short IDs, falling back to full IDs on collision', () => {
  const list = labelVoices(['voice-00000000-12345678', 'voice-11111111-12345678', 'voice-22222222-87654321']
    .map(id => ({ id, saved: true, metadata: { display_name: '清晨旁白' } })));
  assert.equal(new Set(list.map(v => v.label)).size, 3);
  assert.ok(list[0].label.endsWith(list[0].id));
  assert.equal(list[2].label, '清晨旁白 · #87654321');
  assert.deepEqual(filterLibrary(list, { query: '清晨 #87654321' }), [list[2]]);
});

test('duplicate voices survive reopening, renaming and removal without changing archived takes', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { createChapterJobs } = require('../chapter-jobs');
  const { createOutputsStore } = require('../outputs');
  const dataRoot = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'voice-history-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const names = new Map([['voice-a', '清晨旁白'], ['voice-b', '清晨旁白']]);
  const calls = [];
  const store = createOutputsStore({ dataRoot });
  const legacy = store.save({ title: '旧作品', voice: '清晨旁白', audioBuffer: Buffer.from('legacy') });
  const open = () => createChapterJobs({
    root: path.join(dataRoot, 'jobs'), chapter: require('../../src/ui/chapter'),
    audio: require('../../src/ui/longform'), modelPath: () => 'test',
    resolveVoices: async () => names, archiveOutput: output => store.save(output),
    request: async piece => {
      calls.push(piece.voiceId);
      names.set(piece.voiceId, '合成中改名');
      return new Response(Buffer.alloc(4800, calls.length), { headers: { 'Content-Type': 'audio/pcm' } });
    }
  });
  const jobs = open();
  const narrator = { id: 'narrator', name: '旁白', voiceId: 'voice-a', instruction: '' };
  const actor = { id: 'actor', name: '林夏', voiceId: 'voice-b', instruction: '' };
  const long = jobs.create({ pauseMs: 250, workspace: 'longform', roles: [narrator],
    segments: [{ speakerId: 'narrator', text: '天亮了。' }] });
  const script = { pauseMs: 250, roles: [narrator, actor],
    segments: ['天亮了。', '出发吧。'].map(text => ({ speakerId: 'actor', text })) };
  const multi = jobs.create(script);
  await t.waitFor(() => assert.equal(jobs.isBusy(), false));
  const reopened = open();
  assert.equal(reopened.project(long.id).chapter.roles[0].voiceId, 'voice-a');
  assert.equal(reopened.project(multi.id).chapter.roles[1].voiceId, 'voice-b');
  assert.deepEqual(calls, ['voice-a', 'voice-b', 'voice-b']);
  names.delete('voice-b');
  names.set('voice-a', '清晨旁白');
  reopened.revise(multi.id, { ...script, redoSegment: 0 });
  await t.waitFor(() => assert.equal(reopened.isBusy(), false));
  assert.match(reopened.status(multi.id).error, /林夏.*音色缺失/);
  assert.equal(calls.length, 3);
  const history = createOutputsStore({ dataRoot });
  const entries = history.list().items;
  assert.equal(entries.length, 3);
  const chapter = entries.find(row => row.source === '章节配音');
  assert.deepEqual(chapter.voiceRefs, [{ role: '林夏', voiceId: 'voice-b', displayName: '清晨旁白' }]);
  assert.equal(chapter.voice, '林夏 · 清晨旁白');
  const single = entries.find(row => row.source === '单音色长文');
  assert.equal(single.voice, '清晨旁白');
  assert.equal(single.voiceRefs[0].voiceId, 'voice-a');
  assert.equal(entries.find(row => row.id === legacy.id).voiceRefs, undefined);
  assert.equal(fs.readFileSync(history.resolveAudio(legacy.id).filePath, 'utf8'), 'legacy');
  assert.equal(fs.readFileSync(history.resolveAudio(chapter.id).filePath, 'ascii').slice(0, 4), 'RIFF');
});
