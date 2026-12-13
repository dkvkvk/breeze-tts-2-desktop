'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const createNotifications = require('../routes/notifications');
const { authorize, json, respondError } = require('../routes/http-utils');

async function startFixture(t, hooks, now) {
  const token = 'fake-notification-test-token';
  const route = createNotifications({ hooks, now });
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const error = authorize(req, pathname, Buffer.from(token));
    if (error) return json(res, { error }, 403);
    try { await route(req, res); } catch (error) { respondError(res, error); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return function request(body, { auth = token, method = 'POST', type = 'application/json' } = {}) {
    return fetch('http://127.0.0.1:' + server.address().port + '/local/task-notification', {
      method, body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'X-VoiceTrack-Desktop': auth, 'Content-Type': type }
    });
  };
}

test('task notifications validate schema and desktop authorization before invoking the hook', async t => {
  let invocations = 0;
  const request = await startFixture(t, { notifyTask: () => { invocations++; return true; } });
  const body = { kind: 'chapter', elapsedMs: 15000, failed: false };
  assert.equal((await request(body, { auth: 'wrong' })).status, 403);
  assert.equal((await request(undefined, { method: 'GET' })).status, 405);
  assert.equal((await request(body, { type: 'text/plain' })).status, 415);
  assert.equal((await request('a'.repeat(513))).status, 413);
  assert.equal((await request({ ...body, message: 'unexpected override' })).status, 400);
  assert.equal((await request({ ...body, kind: 'model' })).status, 400);
  assert.equal((await request({ ...body, elapsedMs: '15000' })).status, 400);
  assert.equal((await request({ ...body, failed: 0 })).status, 400);
  assert.equal((await request({ ...body, elapsedMs: -1 })).status, 400);
  assert.equal(invocations, 0);
});

test('only long jobs dispatch, and a native toast cooldown does not consume foreground attempts', async t => {
  let clock = 10000;
  let foreground = true;
  const calls = [];
  const request = await startFixture(t, {
    notifyTask(details) { calls.push(details); return !foreground; }
  }, () => clock);
  const body = { kind: 'longform', elapsedMs: 10000, failed: true };
  let response = await request(body);
  assert.deepEqual(await response.json(), { shown: false });
  assert.equal(calls.length, 0);
  body.elapsedMs++;
  response = await request(body);
  assert.deepEqual(await response.json(), { shown: false });
  assert.equal(calls.length, 1);
  foreground = false;
  response = await request(body);
  assert.deepEqual(await response.json(), { shown: true });
  assert.deepEqual(calls[1], body);
  clock += 19999;
  response = await request({ ...body, kind: 'director', failed: false });
  assert.deepEqual(await response.json(), { shown: false });
  assert.equal(calls.length, 2);
  clock++;
  response = await request({ ...body, kind: 'director', failed: false });
  assert.deepEqual(await response.json(), { shown: true });
  assert.equal(calls.length, 3);
});
