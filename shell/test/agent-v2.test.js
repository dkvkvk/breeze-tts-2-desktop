'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { start } = require('../server');
const { createLexicon } = require('../lexicon');
const { createOutputsStore } = require('../outputs');
const { measureLoudness, pcm24kWav, wavFromPcm } = require('../audio-export');
const { zipEntries, readEntry } = require('../../src/ui/audio');

const token = 'fixture-only-agent-token-voicetrack-v2';
const auth = { Authorization: 'Bearer ' + token };
const pcm = Buffer.alloc(60000);
for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(1200 * Math.sin(2 * Math.PI * 440 * i / 24000)), i * 2);
const sampleSrt = '1\r\n00:00:00,000 --> 00:00:01,250\r\n现场示例\r\n';

async function fixture(t) {
  const temp = path.resolve(os.tmpdir());
  const dataRoot = fs.mkdtempSync(path.join(temp, 'voicetrack-v2-'));
  assert.equal(path.dirname(dataRoot), temp);
  assert.match(path.basename(dataRoot), /^voicetrack-v2-[a-zA-Z0-9]+$/);
  const upstream = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/audio/speech') {
      res.writeHead(404).end();
      return;
    }
    req.on('end', () => res.writeHead(200, { 'Content-Type': 'audio/pcm' }).end(pcm));
    req.resume();
  });
  const sockets = [upstream];
  t.after(async () => {
    for (const server of sockets) {
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const { port, server } = await start({
    port: 0, srvPort: upstream.address().port, agentToken: token,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    backend: {
      getPaths: () => ({ dataRoot, modelPath: 'fixture.gguf' }),
      status: () => ({ modelPresent: true, serverReady: true })
    }
  });
  sockets.push(server);
  const origin = 'http://127.0.0.1:' + port;
  const send = (url, init = {}) => fetch(new URL(url, origin), {
    ...init, headers: { ...auth, Connection: 'close', ...init.headers }
  });
  const call = (suffix, init) => send('/api/v1' + suffix, init);
  const post = (suffix, value) => call(suffix, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value)
  });
  return { dataRoot, origin, send, call, post };
}

test('Agent v2 exposes only enabled lexicon entries and preserves display and spoken text tracks', async t => {
  const { dataRoot, call, post } = await fixture(t);
  const lexicon = createLexicon(dataRoot);
  lexicon.add({ pattern: '行长', replacement: '航掌', scope: 'zh' });
  lexicon.add({ pattern: '开门', replacement: '开始营业', enabled: false });
  assert.equal((await call('/lexicon', { headers: { Authorization: '' } })).status, 401);
  const list = await call('/lexicon');
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json()).map(({ pattern, enabled }) => [pattern, enabled]), [['行长', true]]);
  const preview = await post('/lexicon/preview', { text: '行长来开门。' });
  assert.equal(preview.status, 200);
  assert.deepEqual(await preview.json(), { original: '行长来开门。', spoken: '航掌来开门。' });
  for (const value of [{ text: 2 }, { text: 'a'.repeat(65537) }, { text: '你好', unexpected: true }]) {
    assert.equal((await post('/lexicon/preview', value)).status, 400);
  }
});

test('Agent v2 combines output filters, paginates and provides bearer-only loopback audio and subtitle URLs', async t => {
  const { dataRoot, origin, call, send } = await fixture(t);
  const store = createOutputsStore({ dataRoot });
  const wav = wavFromPcm(pcm);
  const a = store.save({ title: '第一集交付', source: '工作台', tags: ['成片版'], audioBuffer: wav, srtText: sampleSrt });
  store.update(a.id, { favorite: true });
  const b = store.save({ title: '第二集交付', source: '工作台', audioBuffer: wav });
  store.save({ title: '第一集草样', source: '外景', audioBuffer: wav });
  assert.equal((await call('/outputs', { headers: { Authorization: '' } })).status, 401);
  const filters = new URLSearchParams({ keyword: '第一集', source: '工作台', favorite: 'true' });
  const result = await call('/outputs?' + filters);
  assert.equal(result.status, 200);
  const { items: [output], total } = await result.json();
  assert.equal(total, 1);
  assert.equal(output.id, a.id);
  assert.equal(output.title, '第一集交付');
  assert.equal(output.favorite, true);
  for (const field of ['audioUrl', 'srtUrl']) {
    assert.equal(new URL(output[field]).origin, origin);
    assert.equal((await fetch(output[field])).status, 401);
  }
  assert.deepEqual(Buffer.from(await (await send(output.audioUrl)).arrayBuffer()), wav);
  assert.equal(await (await send(output.srtUrl)).text(), sampleSrt);
  const pages = [];
  for (let offset = 0; offset < 2; offset++) {
    const query = new URLSearchParams({ source: '工作台', limit: '1', offset: String(offset) });
    const page = await (await call('/outputs?' + query)).json();
    assert.equal(page.total, 2);
    assert.equal(page.items.length, 1);
    pages.push(page.items[0].id);
  }
  assert.deepEqual(new Set(pages), new Set([a.id, b.id]));
  for (const query of ['limit=0', 'offset=-1', 'offset=10001', 'favorite=maybe', 'source=' + 's'.repeat(65), 'keyword=' + 'k'.repeat(101)]) {
    assert.equal((await call('/outputs?' + query)).status, 400);
  }
});

async function complete(call, id) {
  for (let i = 0; i < 150; i++) {
    const state = await (await call('/jobs/' + id)).json();
    if (state.state === 'complete') return;
    assert.notEqual(state.state, 'failed', JSON.stringify(state));
    await delay(20);
  }
  assert.fail('Fixture job did not complete');
}

test('legacy raw WAV/SRT still work and Agent jobs export mastered WAV, MP3 and aligned role stems', { timeout: 20000 }, async t => {
  const { call, post, send } = await fixture(t);
  for (const invalid of [{ format: 'flac' }, { masterPreset: false }, { masterPreset: 'studio' }, { unexpected: true }]) {
    assert.equal((await post('/jobs', { text: '测试台词。', ...invalid })).status, 400);
  }
  const { id: legacyId } = await (await post('/jobs', { text: '保留原行为。' })).json();
  await complete(call, legacyId);
  const base = '/jobs/' + legacyId + '/artifacts';
  const legacy = await (await call(base)).json();
  assert.deepEqual(legacy.map(asset => asset.name), ['chapter.wav', 'chapter.srt']);
  const raw = Buffer.from(await (await send(legacy[0].path)).arrayBuffer());
  assert.deepEqual(pcm24kWav(raw), pcm);
  assert.match(await (await send(legacy[1].path)).text(), /保留原行为。/u);

  const created = await post('/jobs', {
    format: 'mp3', masterPreset: 'podcast', pauseMs: 250, includeSpeakers: true,
    roles: [
      { id: 'narrator', name: '旁白', voiceId: '', instruction: '' },
      { id: 'guest', name: '来宾', voiceId: 'fixture-voice', instruction: '' }
    ],
    segments: [{ speakerId: 'narrator', text: '主持开场。' }, { speakerId: 'guest', text: '来宾接话。' }]
  });
  assert.equal(created.status, 202);
  const { id } = await created.json();
  await complete(call, id);
  const route = '/jobs/' + id + '/artifacts';
  assert.equal((await call(route + '?format=unknown')).status, 400);
  assert.equal((await call(route + '?masterPreset=invalid')).status, 400);

  const mp3List = await (await call(route)).json();
  assert.deepEqual(mp3List.map(x => x.name), ['chapter.mp3', 'chapter.srt']);
  const resp = await send(mp3List[0].path);
  assert.equal(resp.headers.get('content-type'), 'audio/mpeg');
  const mp3 = Buffer.from(await resp.arrayBuffer());
  assert.ok(mp3.byteLength > 1000);
  assert.equal(mp3[0], 0xff);
  assert.equal(mp3[1] & 0xe0, 0xe0);
  const info = mp3.indexOf('Info');
  assert.ok(info >= 0 && info <= 32, 'missing MP3 gapless tag');
  assert.equal(mp3.readUInt32BE(info + 12), mp3.length);
  const delayPadding = mp3.readUIntBE(info + 16 + 21, 3);
  assert.equal(mp3.readUInt32BE(info + 8) * 576 - (delayPadding >>> 12) - (delayPadding & 4095), 66000);

  const masteredList = await (await call(route + '?format=wav&masterPreset=audiobook')).json();
  const waveResponse = await send(masteredList[0].path);
  assert.equal(waveResponse.headers.get('content-type'), 'audio/wav');
  const wave = pcm24kWav(Buffer.from(await waveResponse.arrayBuffer()));
  assert.equal(wave.byteLength, 132000); // 1.25 + 0.25 + 1.25 s at 24 kHz mono.
  const waveform = Float32Array.from({ length: wave.length / 2 }, (_, n) => wave.readInt16LE(n * 2) / 32768);
  const loudness = measureLoudness(waveform);
  assert.ok(Math.abs(loudness + 18) < 1, 'Expected -18 LUFS; got ' + loudness);

  const stemsList = await (await call(route + '?format=stems&masterPreset=podcast')).json();
  assert.equal(stemsList[0].name, 'chapter-stems.zip');
  const zip = await send(stemsList[0].path);
  assert.equal(zip.headers.get('content-type'), 'application/zip');
  const bytes = await zip.arrayBuffer();
  const files = await zipEntries(bytes);
  assert.ok(files.find(file => file.name === '00-master.wav'));
  const tracks = files.filter(file => /^0[12]-.+\.wav$/u.test(file.name));
  assert.equal(tracks.length, 2);
  for (const track of tracks) {
    assert.equal(pcm24kWav(Buffer.from(await readEntry(bytes, track))).byteLength, wave.byteLength);
  }
  const subtitle = new TextDecoder().decode(await readEntry(bytes, files.find(file => file.name === 'chapter.srt')));
  assert.match(subtitle, /00:00:01,500 --> 00:00:02,750\r?\n来宾：来宾接话。/u);
});
