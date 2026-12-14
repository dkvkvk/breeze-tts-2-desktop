'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { metrics } = require('../../src/ui/tasks');
const { start } = require('../server');

test('task estimates use real units or transfer speed, never invented queue ETAs', () => {
  const task = { start: 5000, done: 3, total: 12 };
  assert.deepEqual(metrics(task, 10000), { percent: 25, remaining: 15 });
  assert.equal(metrics({ ...task, speed: 3 }, 10000).remaining, 3);
  assert.equal(metrics({ ...task, queued: true }, 10000).remaining, null);
  assert.equal(metrics({ ...task, done: 0 }, 10000).remaining, null);
  assert.equal(metrics({ ...task, done: 14 }, 10000).percent, 100);
});
test('task monitor and notifications never expose a public unauthenticated channel', async t => {
  const download = { running: true, bytes: 5, total: 10 };
  const desktopToken = 'test-button-channel';
  const { server, port } = await start({
    port: 0, uiDir: __dirname, desktopToken, backend: { status: () => ({ download }) }
  });
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + port + '/local/';
  for (const route of ['tasks', 'task-notification']) assert.equal((await fetch(base + route)).status, 403);
  const response = await fetch(base + 'tasks', { headers: { 'X-VoiceTrack-Desktop': desktopToken } });
  assert.deepEqual(await response.json(), {
    jobs: [], download, masterStage: 0, watch: { task: null, queued: 0 }
  });
});
