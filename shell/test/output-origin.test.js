'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const chapter = require('../../src/ui/chapter');
const audio = require('../../src/ui/longform');
const { createChapterJobs } = require('../chapter-jobs');
const { createOutputsStore } = require('../outputs');

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'output-origin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createOutputsStore({ dataRoot: root });
  const calls = [];
  const open = () => createChapterJobs({
    ...options, root: path.join(root, 'jobs'), chapter, audio, modelPath: () => 'fixture',
    request: async piece => {
      calls.push(piece);
      return new Response(new Uint8Array(4800).fill(calls.length),
        { headers: { 'Content-Type': 'audio/pcm; rate=24000' } });
    },
    archiveOutput: (entry, ref) => store.save(entry, undefined, ref)
  });
  const complete = async (jobs, id) => {
    await t.waitFor(() => assert.equal(jobs.isBusy(), false));
    const record = jobs.status(id);
    assert.equal(record.state, 'complete', record.error);
    assert.equal(record.archiveWarning, '');
    return store.list().items[0];
  };
  return { open, complete, store, calls };
}

const role = { id: 'narrator', name: '旁白', instruction: '', voiceId: '' };

test('chapter cues in one split turn return to its original range after restart, even for repeated text', async t => {
  const { open, complete, store, calls } = fixture(t);
  let jobs = open();
  const line = '好'.repeat(110);
  const source = '甲：' + line + '\n乙：' + line + '\n结束。';
  const { id } = jobs.create({
    source, pauseMs: 250, includeSpeakers: true,
    roles: [role, { id: 'a', name: '甲', voiceId: 'first', instruction: '' },
      { id: 'b', name: '乙', voiceId: 'second', instruction: '轻声' }],
    ranges: [[2, 112], [115, 225], [226, 229]],
    segments: [{ text: line, speakerId: 'a' },
      { text: line, speakerId: 'b', slot: 9, instruction: '慢读', cfgScale: 1.5 },
      { text: '结束。', speakerId: 'narrator' }]
  }, null, { origin: 'desktop' });
  const first = await complete(jobs, id);
  jobs = open();
  const { renderId } = first.projectRef;
  const find = (start, end) => jobs.project(id, new URLSearchParams({ renderId, start, end })).segmentIndex;
  assert.equal(find(350, 450), 0);
  assert.equal(find(700, 800), 1);
  assert.equal(find(1050, 1080), 1);
  assert.equal(find(1080, 1150), 1);
  assert.throws(() => find(800, 1060), /不匹配/);
  const edit = { renderId, segmentIndex: 1, text: '好的。' };
  assert.throws(() => jobs.retake(id, { ...edit, text: ' ' }), /台词/);
  const next = jobs.retake(id, edit);
  assert.equal(next.editor.source, '甲：' + line + '\n乙：好的。\n结束。');
  assert.deepEqual(next.editor.ranges, [[2, 112], [115, 118], [119, 122]]);
  assert.equal(next.chapter.segments[1].slot, 9);
  const second = await complete(jobs, id);
  assert.equal(calls.length, 6);
  assert.equal(calls[5].voiceId, 'second');
  assert.equal(calls[5].instruction, '轻声；慢读');
  assert.equal(calls[5].cfgScale, 1.5);
  assert.match((await store.editingSource(second.id)).srtText, /乙：好的。/);
  assert.notEqual(second.projectRef.renderId, renderId);
  assert.throws(() => jobs.retake(id, edit), /已变更/);
  jobs.remove(id);
  assert.throws(() => jobs.project(id, new URLSearchParams(second.projectRef)), /找不到/);
  assert.equal(store.list().items.length, 2);
  assert.match((await store.editingSource(first.id)).srtText, /乙：好{100}/);
});

test('longform retakes preserve repeated lines and refuse unexpected resplitting or stale submissions', async t => {
  const { open, complete, calls } = fixture(t);
  const jobs = open();
  const { id } = jobs.create({
    source: ' 好。\n\n  好。  ', workspace: 'longform', pauseMs: 0, roles: [role],
    segments: [0, 1].map(() => ({ text: '好。', speakerId: 'narrator' }))
  }, null, { origin: 'desktop' });
  const { projectRef } = await complete(jobs, id);
  const edit = { ...projectRef, segmentIndex: 1, text: '走吧。' };
  assert.throws(() => jobs.retake(id, { ...edit, text: '走吧。\n再见。' }), /分段/);
  assert.equal(jobs.retake(id, edit).editor.source, ' 好。\n\n  走吧。  ');
  assert.throws(() => jobs.retake(id, edit), /已变更/);
  await complete(jobs, id);
  assert.deepEqual(calls.map(c => c.text), ['好。', '好。', '走吧。']);
});

test('a queued single retake stops if a dictionary edit invalidates another recorded line', async t => {
  let changed = false;
  const { open, complete, calls } = fixture(t, {
    spokenSnapshot: () => changed ? text => text.replace('行长', '航掌') : text => text
  });
  const jobs = open();
  const { id } = jobs.create({
    source: '行长。\n再见。', workspace: 'longform', pauseMs: 0, roles: [role],
    segments: ['行长。', '再见。'].map(text => ({ text, speakerId: 'narrator' }))
  }, null, { origin: 'desktop' });
  const { projectRef } = await complete(jobs, id);
  const edit = { ...projectRef, segmentIndex: 1, text: '明天见。' };
  changed = true;
  assert.throws(() => jobs.retake(id, edit), /其他段落/);
  changed = false;
  jobs.retake(id, edit);
  changed = true;
  await t.waitFor(() => assert.equal(jobs.isBusy(), false));
  assert.equal(jobs.status(id).state, 'failed');
  assert.match(jobs.status(id).error, /其他段落/);
  assert.equal(calls.length, 2);
});

test('legacy, client-supplied and derived outputs cannot inherit a project link', t => {
  const { store } = fixture(t);
  const data = { title: '测试', audioBuffer: Buffer.alloc(48), projectRef: { id: 'fake' } };
  assert.equal(store.save(data).projectRef, undefined);
  const linked = store.save(data, undefined, { id: 'internal' });
  assert.equal(store.saveDerived(linked, '裁剪', data).projectRef, undefined);
});
