'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createProjects } = require('../../plugins/ai-director/projects');
const { wavFromPcm } = require('../audio-export');
const { validateProject } = require('../backup-project');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-test-project-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createProjects(root);
  const shot = { id: randomUUID(), text: '一条试听。', speaker: '旁白' };
  const project = store.create({ title: '回声', article: shot.text, board: { title: '回声', cast: [], shots: [shot] } });
  return { store, project, shot };
}

test('canonical AI board and draft survive, without stale Take or lock references', t => {
  const { store, project, shot } = fixture(t);
  const group = store.addTake(project.id, shot.id, wavFromPcm(Buffer.alloc(4800)), shot);
  store.lockTake(project.id, shot.id, group.takes[0].id);
  const record = store.get(project.id);
  const exported = validateProject(record, project.id);
  assert.deepEqual(exported, { ...project, updatedAt: record.updatedAt });
  assert.ok(record.media[shot.id].locked);
  assert.ok(fs.existsSync(store.takeFile(project.id, shot.id, group.takes[0].id)));
});

test('project validation rejects mismatched identities, non-canonical boards and unknown fields', t => {
  const { project } = fixture(t);
  assert.throws(() => validateProject(project, randomUUID()));
  for (const patch of [{ revision: -1 }, { article: 42 }, { extra: true }, { media: [] },
    { board: { ...project.board, shots: [{ ...project.board.shots[0], pauseMs: 3100 }] } },
    { previous: { ...project.board, unknown: 'not a board field' } }]) {
    assert.throws(() => validateProject({ ...project, ...patch }, project.id));
  }
});
