'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const longform = require('../../src/ui/longform');
const chapter = require('../../src/ui/chapter');
const audioTool = require('../../src/ui/audio');
const updater = require('../updater');
const { start: startServer } = require('../server');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTonePcm(samples, amplitude = 8000, freq = 440) {
  const out = new Int16Array(samples);
  for (let i = 0; i < samples; i++) {
    out[i] = Math.round(amplitude * Math.sin(2 * Math.PI * freq * i / longform.sampleRate));
  }
  return new Uint8Array(out.buffer);
}

test('smartPacing tightens colon cue-to-dialogue gap and relaxes regular speaker switches', () => {
  const sr = longform.sampleRate;
  const gap500 = Math.round(sr * 0.5);
  const c1 = { chunks: [makeTonePcm(sr * 0.5)], samples: Math.floor(sr * 0.5), text: '旁白：林夏问道：', speakerId: 'narrator' };
  const c2 = { chunks: [makeTonePcm(sr * 0.5)], samples: Math.floor(sr * 0.5), text: '林夏：你在吗？', speakerId: 'role-1' };
  const c3 = { chunks: [makeTonePcm(sr * 0.5)], samples: Math.floor(sr * 0.5), text: '周明：我在。', speakerId: 'role-2' };
  const c4 = { chunks: [makeTonePcm(sr * 0.5)], samples: Math.floor(sr * 0.5), text: '周明：别急。', speakerId: 'role-2' };

  const res = longform.processTimeline([c1, c2, c3, c4], gap500, { smartPacing: true });
  // Colon cue -> dialogue tightened to 200ms
  assert.equal(res.completed[1].gapBefore, Math.round(sr * 0.2));
  // Regular speaker switch -> 1.15x = 575ms
  assert.equal(res.completed[2].gapBefore, Math.round(gap500 * 1.15));
  // Same speaker -> unchanged 500ms
  assert.equal(res.completed[3].gapBefore, gap500);
});

test('chapter exports valid MP3 and time-aligned per-role stems ZIP', { timeout: 10000 }, async t => {
  const dataRoot = makeTempDir('voicetrack-stems-mp3-');
  const sr = longform.sampleRate;
  const desktopToken = 'desktop-roadmap-token-0000000000';
  const toneA = Buffer.from(makeTonePcm(sr * 0.5, 9000, 330));
  const toneB = Buffer.from(makeTonePcm(sr * 0.5, 9000, 660));
  let call = 0;

  const upstream = http.createServer((req, res) => {
    req.resume();
    if (req.url === '/v1/voices') return res.end(JSON.stringify([{ id: 'v-linxia', saved: true }]));
    call++;
    res.writeHead(200, { 'Content-Type': 'audio/pcm' });
    res.end(call === 1 ? toneA : toneB);
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));

  const { server, port } = await startServer({
    port: 32610,
    srvPort: upstream.address().port,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    desktopToken,
    backend: {
      getPaths: () => ({ dataRoot, modelPath: 'demo.gguf', srvPort: upstream.address().port }),
      status: () => ({ modelPresent: true, serverReady: true, downloading: false })
    }
  });
  t.after(async () => {
    for (const s of [server, upstream]) {
      s.closeAllConnections();
      if (s.listening) await new Promise(resolve => s.close(resolve));
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const headers = { 'X-VoiceTrack-Desktop': desktopToken, 'Content-Type': 'application/json' };
  const base = 'http://127.0.0.1:' + port;
  const created = await (await fetch(base + '/api/v1/jobs', {
    method: 'POST', headers,
    body: JSON.stringify({
      title: '分轨测试', pauseMs: 500, includeSpeakers: true,
      roles: [
        { id: 'narrator', name: '旁白', voiceId: '', instruction: '' },
        { id: 'role-1', name: '林夏', voiceId: 'v-linxia', instruction: '' }
      ],
      segments: [
        { speakerId: 'narrator', text: '林夏问道：' },
        { speakerId: 'role-1', text: '船来了吗？' }
      ]
    })
  })).json();

  for (let i = 0; i < 100; i++) {
    const j = await (await fetch(base + '/api/v1/jobs/' + created.id, { headers })).json();
    if (j.state === 'complete') break;
    await new Promise(r => setTimeout(r, 25));
  }

  // 1. MP3 export
  const mp3Res = await fetch(base + '/api/v1/jobs/' + created.id + '/partial/chapter.mp3?polish=1', { headers });
  assert.equal(mp3Res.status, 200);
  assert.equal(mp3Res.headers.get('content-type'), 'audio/mpeg');
  const mp3Buf = Buffer.from(await mp3Res.arrayBuffer());
  assert.ok(mp3Buf.length > 500 && mp3Buf.length < 40000, 'MP3 should be compact and non-empty');
  assert.equal(mp3Buf[0], 0xff);

  // 2. Stems ZIP export
  const stemsRes = await fetch(base + '/api/v1/jobs/' + created.id + '/stems?polish=1&speakers=1', { headers });
  assert.equal(stemsRes.status, 200);
  assert.equal(stemsRes.headers.get('content-type'), 'application/zip');
  const zipAb = await stemsRes.arrayBuffer();
  const entries = await audioTool.zipEntries(zipAb);
  assert.deepEqual(entries.map(e => e.name), ['01-旁白.wav', '02-林夏.wav', 'chapter.srt']);

  const stem0 = await audioTool.readEntry(zipAb, entries[0]);
  const stem1 = await audioTool.readEntry(zipAb, entries[1]);
  assert.equal(stem0.length, stem1.length, 'both role stems must share exact aligned total length');

  // Stem 0 (旁白) is active at start and silent at end; Stem 1 (林夏) is silent at start and active at end
  const view0 = new DataView(stem0.buffer, stem0.byteOffset, stem0.byteLength);
  const view1 = new DataView(stem1.buffer, stem1.byteOffset, stem1.byteLength);
  let startEnergy0 = 0, startEnergy1 = 0, endEnergy0 = 0, endEnergy1 = 0;
  for (let i = 0; i < 2000; i++) {
    startEnergy0 += Math.abs(view0.getInt16(44 + 4000 + i * 2, true));
    startEnergy1 += Math.abs(view1.getInt16(44 + 4000 + i * 2, true));
    const tailPos = stem0.length - 6000 + i * 2;
    endEnergy0 += Math.abs(view0.getInt16(tailPos, true));
    endEnergy1 += Math.abs(view1.getInt16(tailPos, true));
  }
  assert.ok(startEnergy0 > 10000 && startEnergy1 === 0);
  assert.ok(endEnergy1 > 10000 && endEnergy0 === 0);
});

test('cast sheet CRUD endpoints and applyCastSheet work end-to-end', { timeout: 5000 }, async t => {
  const dataRoot = makeTempDir('voicetrack-cast-');
  const desktopToken = 'desktop-cast-token-000000000000';
  const { server, port } = await startServer({
    port: 32640, srvPort: 1,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    desktopToken,
    backend: { getPaths: () => ({ dataRoot, srvPort: 1 }), status: () => ({ serverReady: true, downloading: false }) }
  });
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const headers = { 'X-VoiceTrack-Desktop': desktopToken, 'Content-Type': 'application/json' };
  const base = 'http://127.0.0.1:' + port + '/local/cast-sheets';

  assert.deepEqual(await (await fetch(base, { headers })).json(), []);

  const saved = await fetch(base, {
    method: 'POST', headers,
    body: JSON.stringify({
      name: '末班渡船剧组',
      roles: [
        { name: '旁白', voiceId: 'voicetrack-narrator', instruction: '从容平稳' },
        { name: '林夏', voiceId: 'voicetrack-young-woman', instruction: '清亮自然' }
      ]
    })
  });
  assert.equal(saved.status, 201);
  const sheets = await saved.json();
  assert.equal(sheets.length, 1);

  // Apply cast sheet onto a new chapter's roles
  const nextRoles = [
    { id: 'narrator', name: '旁白', voiceId: '', instruction: '' },
    { id: 'role-1', name: '林夏', voiceId: '', instruction: '' },
    { id: 'role-2', name: '路人', voiceId: '', instruction: '' }
  ];
  const matched = chapter.applyCastSheet(nextRoles, sheets[0].roles, ['voicetrack-narrator', 'voicetrack-young-woman']);
  assert.equal(matched, 2);
  assert.equal(nextRoles[0].voiceId, 'voicetrack-narrator');
  assert.equal(nextRoles[1].voiceId, 'voicetrack-young-woman');
  assert.equal(nextRoles[1].instruction, '清亮自然');
  assert.equal(nextRoles[2].voiceId, '');

  // Delete cast sheet
  const del = await fetch(base + '?name=' + encodeURIComponent('末班渡船剧组'), { method: 'DELETE', headers });
  assert.equal(del.status, 200);
  assert.deepEqual(await del.json(), []);
});

test('updater compares semver accurately and parses GitHub release responses', async () => {
  assert.equal(updater.compareSemver('2.8.0', '2.7.0'), 1);
  assert.equal(updater.compareSemver('v2.10.0', '2.9.5'), 1);
  assert.equal(updater.compareSemver('2.7.0', 'v2.7.0'), 0);
  assert.equal(updater.compareSemver('2.6.9', '2.7.0'), -1);

  const infoNew = await updater.checkForUpdates('2.7.0', async () => new Response(JSON.stringify({
    tag_name: 'v2.8.0',
    html_url: 'https://github.com/dkvkvk/breeze-tts-2-desktop/releases/tag/v2.8.0',
    body: '新增分轨与 MP3 导出'
  }), { status: 200 }));
  assert.equal(infoNew.hasUpdate, true);
  assert.equal(infoNew.latestVersion, '2.8.0');

  const infoSame = await updater.checkForUpdates('2.8.0', async () => new Response(JSON.stringify({
    tag_name: 'v2.8.0',
    html_url: 'https://evil.example/redirect'
  }), { status: 200 }));
  assert.equal(infoSame.hasUpdate, false);
  assert.equal(infoSame.releaseUrl, updater.RELEASES_PAGE);

  // HTTP 403 rate limit on api.github.com falls back to releases/latest redirect
  const viaRedirect = await updater.checkForUpdates('2.7.0', async (url) => {
    if (url.includes('api.github.com')) return new Response('rate limited', { status: 403 });
    if (url.includes('/releases/latest')) {
      return { ok: false, status: 302, headers: new Headers({ location: 'https://github.com/dkvkvk/breeze-tts-2-desktop/releases/tag/v2.8.1' }) };
    }
    return new Response('not found', { status: 404 });
  });
  assert.equal(viaRedirect.ok, true);
  assert.equal(viaRedirect.source, 'GitHub Releases');
  assert.equal(viaRedirect.latestVersion, '2.8.1');
  assert.equal(viaRedirect.hasUpdate, true);

  const queries = [];
  await assert.rejects(updater.checkForUpdates('3.1.0', async url => {
    queries.push(url);
    if (url.endsWith('package.json')) return Response.json({ version: '3.1.1' });
    return new Response('blocked', { status: 403 });
  }), /无法获取最新版本/);
  assert.equal(queries.length, 2);
  assert.ok(queries.every(url => url.endsWith('/releases/latest')));
});

test('desktop buttons report openPath errors, rejected launches and absent hooks', async t => {
  const desktopToken = 'desktop-open-test-token-000000';
  const { server, port } = await startServer({
    port: 0, srvPort: 1, uiDir: path.resolve(__dirname, '../../src/ui'), desktopToken,
    backend: { getPaths: () => ({ dataRoot: os.tmpdir(), srvPort: 1 }) },
    hooks: {
      openLogs: async () => 'private path',
      openExternal: async () => { throw new Error('private path'); }
    }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  for (const [name, status] of [['logs-dir', 500], ['open-release', 500], ['voices-dir', 501]]) {
    const response = await fetch('http://127.0.0.1:' + port + '/local/' + name, {
      method: 'POST', headers: { 'X-VoiceTrack-Desktop': desktopToken }, body: '{}'
    });
    assert.equal(response.status, status);
    const detail = await response.json();
    assert.equal(detail.ok, false);
    assert.doesNotMatch(detail.error, /private path/);
  }
});

test('/local/update and /local/open-release require desktopToken and restrict external URLs', { timeout: 5000 }, async t => {
  const desktopToken = 'desktop-update-token-0000000000';
  let openedUrl = '';
  let lastForce = null;
  const { server, port } = await startServer({
    port: 32670,
    srvPort: 1,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    desktopToken,
    backend: { VERSION: '2.7.0', getPaths: () => ({ dataRoot: os.tmpdir(), srvPort: 1 }), status: () => ({ version: '2.7.0', serverReady: true, downloading: false }) },
    checkForUpdates: async (ver, opt) => {
      lastForce = Boolean(opt?.force);
      return {
        ok: true, hasUpdate: true, currentVersion: ver, latestVersion: '2.8.0',
        releaseUrl: 'https://github.com/dkvkvk/breeze-tts-2-desktop/releases/tag/v2.8.0',
        notes: '新版本说明'
      };
    },
    hooks: { openExternal: url => { openedUrl = url; } }
  });
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });

  const base = 'http://127.0.0.1:' + port;
  const headers = { 'X-VoiceTrack-Desktop': desktopToken, 'Content-Type': 'application/json' };

  // Unauthenticated -> 403
  assert.equal((await fetch(base + '/local/update')).status, 403);
  assert.equal((await fetch(base + '/local/open-release', { method: 'POST', body: '{}' })).status, 403);

  // Authenticated GET /local/update?force=1
  const res = await fetch(base + '/local/update?force=1', { headers });
  assert.equal(res.status, 200);
  const info = await res.json();
  assert.equal(info.hasUpdate, true);
  assert.equal(info.latestVersion, '2.8.0');
  assert.equal(lastForce, true);

  // Disallowed external URL falls back to official releases page
  await fetch(base + '/local/open-release', {
    method: 'POST', headers,
    body: JSON.stringify({ url: 'https://evil.example/phish' })
  });
  assert.equal(openedUrl, updater.RELEASES_PAGE);

  // Official GitHub release URL is allowed
  await fetch(base + '/local/open-release', {
    method: 'POST', headers,
    body: JSON.stringify({ url: 'https://github.com/dkvkvk/breeze-tts-2-desktop/releases/tag/v2.8.0' })
  });
  assert.equal(openedUrl, 'https://github.com/dkvkvk/breeze-tts-2-desktop/releases/tag/v2.8.0');
});

test('splitScript keeps full English sentences intact up to 240 chars and chapter passes cfgScale and seed', () => {
  const english = 'Today we are going to examine how urban trees significantly reduce summer temperatures across dense metropolitan neighborhoods. A 1998 field study proved that shaded streets stay up to four degrees cooler than exposed asphalt roads.';
  // 231 chars -> should stay as 1 intact piece instead of being chopped mid-sentence at 100 chars!
  assert.deepEqual(longform.splitScript(english), [english]);

  const longEnglish = english + ' Furthermore, increasing canopy coverage by thirty-five percent lowers peak afternoon electricity demand during severe heat waves.';
  const split = longform.splitScript(longEnglish);
  assert.equal(split.length, 2);
  assert.ok(split[0].endsWith('.'), 'should split cleanly at sentence period: ' + split[0]);

  const pieces = chapter.prepare({
    pauseMs: 500,
    roles: [{ id: 'narrator', name: '旁白', voiceId: '', instruction: '' }],
    segments: [
      { speakerId: 'narrator', text: '[叹气] 没事的。', cfgScale: 2.2, seed: 777 },
      { speakerId: 'narrator', text: '走吧。' }
    ]
  });
  assert.equal(pieces[0].cfgScale, 2.2);
  assert.equal(pieces[0].seed, 777);
  assert.equal(pieces[1].cfgScale, undefined);
  assert.equal(pieces[1].seed, undefined);
  assert.throws(() => chapter.validate({
    pauseMs: 500,
    roles: [{ id: 'narrator', name: '旁白', voiceId: '', instruction: '' }],
    segments: [{ speakerId: 'narrator', text: '测试', cfgScale: 5.0 }]
  }), /引导强度/);
});
