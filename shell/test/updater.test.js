'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { start } = require('../server');
const { checkForUpdates, createUpdateManager, RELEASES_PAGE } = require('../updater');

const assetName = 'VoiceTrackStudio-Setup-2.9.0.exe';
const base = RELEASES_PAGE + '/download/v2.9.0/';
const bytes = Buffer.from('MZfixture!');
const digest = createHash('sha256').update(bytes).digest('hex');
const info = { ok: true, hasUpdate: true, currentVersion: '2.8.0', latestVersion: '2.9.0',
  assetName, assetSize: bytes.length, downloadUrl: base + assetName, sha256Url: base + 'SHA256SUMS.txt' };
const checksum = () => new Response('0'.repeat(64) + '  other.exe\r\n' + digest.toUpperCase() + ' *' + assetName + '\r\n');
const redirect = location => new Response(null, { status: 302, headers: { location } });

function fixture(t, fetcher) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-update-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, file: path.join(directory, assetName), manager: createUpdateManager({ directory, fetcher }) };
}

async function waitFor(predicate) {
  for (let i = 0; i < 300; i++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail('更新状态未在预期时间内变化');
}

test('Release assets match exact version and checksum, including API URL parameters', async () => {
  const result = await checkForUpdates('2.8.0', async () => Response.json({
    tag_name: 'v2.9.0',
    assets: [
      { name: 'VoiceTrackStudio-Setup-2.8.0.exe', size: 1 },
      { name: assetName, size: 123, browser_download_url: info.downloadUrl + '?download=1' },
      { name: 'SHA256SUMS.txt', browser_download_url: info.sha256Url + '?raw=1' }
    ]
  }));
  assert.equal(result.assetName, assetName);
  assert.equal(result.assetSize, 123);
  assert.equal(result.downloadUrl, info.downloadUrl + '?download=1');
  assert.equal(result.sha256Url, info.sha256Url + '?raw=1');
});

test('API without assets and release redirects build official download links', async () => {
  for (const source of ['api.github.com', '/releases/latest']) {
    const result = await checkForUpdates('2.8.0', async url => {
      if (source === '/releases/latest' && url === RELEASES_PAGE + '/latest') return redirect(RELEASES_PAGE + '/tag/v2.9.0');
      if (source !== '/releases/latest' && url.includes(source)) return Response.json({ tag_name: 'v2.9.0', version: '2.9.0' });
      return new Response(null, { status: 403 });
    });
    assert.equal(result.hasUpdate, true);
    assert.equal(result.downloadUrl, info.downloadUrl);
    assert.equal(result.sha256Url, info.sha256Url);
    assert.equal(result.assetSize, 0);
  }
});

test('rejects draft, preview and unrelated release redirects', async () => {
  for (const flags of [{ draft: true }, { prerelease: true }, { tag_name: 'v4.0.0-rc1' }]) {
    for (const url of [RELEASES_PAGE + '/tag/v4.0.0-rc1', 'https://github.com/other/repo/releases/tag/v4.0.0']) {
      await assert.rejects(checkForUpdates('3.1.0', async u => u.includes('api.github.com')
        ? Response.json({ tag_name: 'v4.0.0', ...flags }) : redirect(url)), /无法获取最新版本/);
    }
  }
});

test('streaming reports progress and cancellation waits for .part removal', async t => {
  let signal;
  const { manager, file, directory } = fixture(t, async (_url, options) => {
    signal = options.signal;
    return new Response(new ReadableStream({ start(c) { c.enqueue(bytes.subarray(0, 5)); } }),
      { headers: { 'content-length': String(bytes.length) } });
  });
  const download = manager.startDownload({ ...info, assetSize: 0 });
  assert.equal(manager.startDownload(info), download);
  await waitFor(() => manager.getStatus().downloadedBytes === 5 && fs.existsSync(file + '.part'));
  const progress = manager.getStatus();
  assert.equal(progress.state, 'downloading');
  assert.equal(progress.percent, 50);
  assert.equal(progress.totalBytes, bytes.length);
  assert.ok(progress.speedBps > 0);
  assert.equal((await manager.cancelDownload()).state, 'idle');
  assert.ok(signal.aborted);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('cancelling checksum retrieval removes the partial file and permits retry', async t => {
  let waiting = false;
  const { manager, directory } = fixture(t, async (url, { signal }) => {
    if (url === info.downloadUrl) return new Response(bytes);
    if (waiting) return checksum();
    waiting = true;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  manager.startDownload(info);
  await waitFor(() => waiting);
  assert.equal(manager.getStatus().state, 'verifying');
  assert.equal((await manager.cancelDownload()).state, 'idle');
  assert.deepEqual(fs.readdirSync(directory), []);
  assert.equal((await manager.startDownload(info)).state, 'ready');
});

test('verified downloads follow GitHub CDN redirects, reuse cache and reject changes before launch', async t => {
  let downloads = 0;
  const cdn = 'https://release-assets.githubusercontent.com/file?signature=example';
  const { manager, file } = fixture(t, async (url, options) => {
    assert.equal(options.redirect, 'manual');
    if (url === info.downloadUrl) return redirect(cdn);
    if (url === cdn) { downloads++; return new Response(bytes); }
    assert.equal(manager.getStatus().state, 'verifying');
    return checksum();
  });
  const done = await manager.startDownload(info);
  assert.equal(done.state, 'ready', done.error);
  assert.equal(done.percent, 100);
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.ok(!fs.existsSync(file + '.part'));
  assert.equal((await manager.startDownload(info)).state, 'ready');
  assert.equal(downloads, 1);
  fs.writeFileSync(file, 'MZchanged!');
  const result = await manager.installUpdate(() => assert.fail('must not launch'));
  assert.match(result.error, /已被修改/);
  assert.ok(!fs.existsSync(file));
  await manager.startDownload(info);
  fs.unlinkSync(file);
  assert.match((await manager.installUpdate(() => assert.fail('must not launch'))).error, /不存在/);
});

test('incorrect, malformed or unavailable SHA-256 blocks installation and removes temporary files', async t => {
  for (const sums of [new Response('0'.repeat(64) + '  ' + assetName), new Response('bad'), new Response(null, { status: 503 })]) {
    const { manager, directory } = fixture(t, async url => url === info.sha256Url ? sums : new Response(bytes));
    const result = await manager.startDownload(info);
    assert.equal(result.state, 'error');
    assert.match(result.error, /SHA-?256/);
    assert.deepEqual(fs.readdirSync(directory), []);
    await assert.rejects(manager.installUpdate(() => {}), /尚未就绪/);
  }
});

test('missing checksum warns and still requires nonempty MZ executable of expected size', async t => {
  for (const data of [bytes, Buffer.alloc(0), Buffer.from('html'), Buffer.from('MZ')]) {
    const { manager, file } = fixture(t, async url => url === info.sha256Url ?
      new Response(null, { status: 404 }) : new Response(data));
    const ok = data === bytes;
    const status = await manager.startDownload({ ...info, assetSize: data.length === 2 ? bytes.length : 0 });
    assert.equal(status.state, ok ? 'ready' : 'error');
    assert.equal(fs.existsSync(file), ok);
    if (ok) assert.match(status.warning, /缺少 SHA256SUMS.txt/);
  }
});

test('rejects unsafe hosts, non-HTTPS, repository substitution and redirect escapes before network access', async t => {
  let calls = 0;
  const { manager } = fixture(t, async () => { calls++; return redirect('https://github.com.evil.invalid/asset'); });
  for (const url of ['https://github.com@evil.invalid/', 'http://github.com/', 'https://github.com:8080/',
    'https://github.com/other/repository/releases/download/v2.9.0/' + assetName]) {
    for (const key of ['downloadUrl', 'sha256Url']) {
      assert.equal((await manager.startDownload({ ...info, [key]: url })).state, 'error');
    }
  }
  assert.equal(calls, 0);
  assert.match((await manager.startDownload(info)).error, /拦截/);
  assert.equal(calls, 1);
});

test('desktop routes authenticate, check on demand and install only the verified local file once', async t => {
  const { manager, file } = fixture(t, async url => url === info.sha256Url ? checksum() : new Response(bytes));
  const installed = [];
  const desktopToken = 'test-update-token';
  const { server, port } = await start({ port: 0, srvPort: 1, desktopToken, backend: { VERSION: '2.8.0' },
    uiDir: __dirname, updateManager: manager, checkForUpdates: async () => info,
    hooks: { installUpdate: installer => installed.push(installer) } });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const request = (action, auth = true) => fetch('http://127.0.0.1:' + port + '/local/update/' + action, {
    headers: auth ? { 'X-VoiceTrack-Desktop': desktopToken } : {},
    ...(action === 'status' ? {} : { method: 'POST', body: JSON.stringify({ installerPath: 'other.exe', downloadUrl: 'https://evil.invalid' }) })
  });
  for (const action of ['status', 'download', 'cancel', 'install']) assert.equal((await request(action, false)).status, 403);
  assert.equal((await request('install')).status, 409);
  assert.equal((await request('download')).status, 202);
  await waitFor(() => manager.getStatus().state === 'ready');
  assert.equal((await (await request('status')).json()).state, 'ready');
  assert.equal((await (await request('install')).json()).state, 'installing');
  assert.equal((await request('install')).status, 409);
  assert.deepEqual(installed, [file]);
});
