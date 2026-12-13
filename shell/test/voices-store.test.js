'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { authorize, json } = require('../routes/http-utils');
const createRoutes = require('../routes/voices');
const { wavFromPcm } = require('../audio-export');

async function setup(t) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voices-meta-fixture-'));
  const token = 'local-voice-test';
  // Create the test route with the same outer desktop-token boundary as server.js.
  const route = createRoutes({ backend: { getPaths: () => ({ dataRoot }) } });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const denied = authorize(req, url.pathname, Buffer.from(token));
    if (denied) return json(res, { error: denied }, 403);
    return route(req, res, url);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  const request = (suffix, method = 'GET', body, headers = {}) =>
    fetch('http://127.0.0.1:' + server.address().port + '/local/voices-meta' + suffix,
      { method, body, headers: { 'x-voicetrack-desktop': token, ...headers } });
  return { request, dataRoot };
}

test('voice metadata is persisted and updated per field with normalized tags', async t => {
  const { request, dataRoot } = await setup(t);
  const patch = (id, value) => request('/' + id, 'PATCH', JSON.stringify(value));
  assert.deepEqual(await (await request('')).json(), {});
  assert.equal((await patch('fixture', { displayName: '  旁白  ', tags: [' 男声', '男声', '', '演示'], favorite: true })).status, 200);
  assert.equal((await patch('fixture', { note: '第一章' })).status, 200);
  assert.deepEqual((await (await request('')).json()).fixture, {
    displayName: '旁白', tags: ['男声', '演示'], favorite: true, note: '第一章', hasReference: false
  });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataRoot, 'voices-meta.json'), 'utf8')).fixture.note, '第一章');
  assert.equal((await patch('fixture', { favorite: 1 })).status, 400);
  assert.equal((await patch('fixture', { hasReference: true })).status, 400);
  assert.equal((await patch('fixture%2fextra', { note: 'unknown' })).status, 400);
  assert.equal((await request('', 'GET', undefined, { 'x-voicetrack-desktop': 'incorrect' })).status, 403);
});

test('reference is optional, accepts bounded PCM, supports Range, and is removed with voice metadata', async t => {
  const { request, dataRoot } = await setup(t);
  const ref = '/narrator/reference';
  assert.equal((await request(ref)).status, 404);
  assert.equal((await request(ref, 'PUT', Buffer.from('not a WAV'))).status, 400);
  const incorrect = wavFromPcm(Buffer.alloc(16));
  incorrect.writeUInt32LE(16000, 24);
  assert.equal((await request(ref, 'PUT', incorrect)).status, 400);
  assert.equal((await request(ref, 'PUT', wavFromPcm(Buffer.alloc(1440002)))).status, 400);
  assert.equal((await request(ref, 'PUT', Buffer.alloc(1500000))).status, 413);
  const wave = wavFromPcm(Buffer.from([2, 1, 4, 3]));
  const put = await request(ref, 'PUT', wave);
  assert.equal(put.status, 200);
  assert.equal((await put.json()).hasReference, true);
  assert.deepEqual(fs.readdirSync(path.join(dataRoot, 'voices')).map(name => /^[0-9a-f]{64}\.ref\.wav$/.test(name)), [true]);
  const get = await request(ref, 'GET', undefined, { Range: 'bytes=44-47' });
  assert.equal(get.status, 206);
  assert.deepEqual(Buffer.from(await get.arrayBuffer()), wave.subarray(44));
  assert.equal((await (await request('')).json()).narrator.hasReference, true);
  createRoutes.remove(dataRoot, 'narrator');
  assert.deepEqual(await (await request('')).json(), {});
  assert.equal((await request(ref)).status, 404);
});
