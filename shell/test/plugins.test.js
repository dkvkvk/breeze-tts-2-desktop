'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createPluginManager, sha256, validateManifest } = require('../plugins');
const { start } = require('../server');

const repoPluginsDir = path.resolve(__dirname, '../../plugins');

test('plugins/registry.json lists valid manifests and exact SHA-256 checksums for every file', () => {
  const regPath = path.join(repoPluginsDir, 'registry.json');
  const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  assert.equal(reg.schemaVersion, 1);
  assert.ok(Array.isArray(reg.plugins) && reg.plugins.length === 6);

  const ids = new Set(reg.plugins.map(p => p.id));
  assert.ok(ids.has('ai-director'));
  assert.ok(ids.has('voice-director-pro'));
  assert.ok(ids.has('english-listening-studio'));
  assert.ok(ids.has('text-normalizer'));
  assert.ok(ids.has('soundscape-mixer'));
  assert.ok(ids.has('video-dubbing-studio'));
  const bundled = require('../package.json').build.extraResources.find(entry => entry.to === 'bundled-plugins');
  assert.deepEqual(new Set(bundled.filter), new Set(['registry.json', ...[...ids].map(id => id + '/**/*')]));

  for (const item of reg.plugins) {
    validateManifest(item);
    assert.ok(Array.isArray(item.files) && item.files.length > 0);
    for (const fileSpec of item.files) {
      const full = path.join(repoPluginsDir, item.id, fileSpec.path);
      assert.ok(fs.existsSync(full), 'missing plugin file: ' + full);
      const buf = fs.readFileSync(full);
      assert.equal(buf.length, fileSpec.bytes, 'size mismatch for ' + item.id + '/' + fileSpec.path);
      assert.equal(sha256(buf), fileSpec.sha256, 'sha256 mismatch for ' + item.id + '/' + fileSpec.path);
    }
  }
});

test('plugin manager falls back across mirrors, enforces SHA-256, and rejects path traversal', async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-pm-test-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));

  assert.throws(() => validateManifest({ id: '../evil', name: 'x', version: '1.0.0' }));
  assert.throws(() => validateManifest({ id: 'bad-entry', name: 'x', version: '1.0.0', entry: { js: '../a.js' } }));

  // Serve repo plugins/ over a local mock HTTP server to simulate GitHub/jsDelivr mirrors
  const mirror = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.replace(/^\/+/, ''));
    const full = path.resolve(repoPluginsDir, rel);
    if (!full.startsWith(repoPluginsDir) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200);
    res.end(fs.readFileSync(full));
  });
  mirror.listen(0, '127.0.0.1');
  await once(mirror, 'listening');
  t.after(() => new Promise(resolve => { mirror.closeAllConnections(); mirror.close(resolve); }));
  const mirrorBase = 'http://127.0.0.1:' + mirror.address().port + '/';

  // Primary mirror fails (500), secondary succeeds
  let primaryHits = 0;
  const pm = createPluginManager({
    dataRoot,
    repoPluginsDir: path.join(dataRoot, 'non-existent'),
    registryBases: [
      { name: 'PrimaryFail', base: 'http://primary.invalid/' },
      { name: 'MirrorOK', base: mirrorBase }
    ],
    fetcher: (url, opts) => {
      if (url.startsWith('http://primary.invalid/')) {
        primaryHits++;
        return Promise.resolve({ ok: false, status: 500 });
      }
      return fetch(url, opts);
    }
  });

  const cat = await pm.fetchCatalog({ force: true });
  assert.equal(cat.source, 'MirrorOK');
  assert.ok(primaryHits >= 1);
  assert.ok(cat.plugins.some(p => p.id === 'text-normalizer'));

  const res = await pm.install('text-normalizer');
  assert.equal(res.ok, true);
  assert.equal(res.plugin.id, 'text-normalizer');
  assert.equal(pm.listInstalled().length, 1);

  for (const plugin of cat.plugins.filter(plugin => plugin.id !== res.plugin.id)) {
    const result = await pm.install(plugin.id);
    assert.equal(result.plugin.version, plugin.version, plugin.id);
  }
  assert.equal(pm.listInstalled().length, 6);

  // Tampered SHA-256 must fail cleanly and leave no broken state
  const badPm = createPluginManager({
    dataRoot,
    repoPluginsDir: path.join(dataRoot, 'non-existent'),
    registryBases: [{ name: 'Tampered', base: 'http://tampered.invalid/' }],
    fetcher: async (url) => {
      if (url.endsWith('registry.json')) {
        const body = JSON.stringify({
          schemaVersion: 1,
          plugins: [{
            id: 'evil-plug',
            name: 'Evil',
            version: '1.0.0',
            files: [{ path: 'plugin.json', sha256: '0'.repeat(64) }]
          }]
        });
        return { ok: true, status: 200, arrayBuffer: async () => Buffer.from(body) };
      }
      return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('{"id":"evil-plug"}') };
    }
  });
  await assert.rejects(() => badPm.install('evil-plug'), /SHA-256/);
  assert.equal(fs.existsSync(path.join(dataRoot, 'plugins', 'evil-plug')), false);
});

test('all six official extensions install offline and match the packaged file hashes', async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-offline-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const pm = createPluginManager({ dataRoot, repoPluginsDir, registryBases: [] });
  const registry = JSON.parse(fs.readFileSync(path.join(repoPluginsDir, 'registry.json'), 'utf8'));
  for (const plugin of registry.plugins) {
    assert.equal((await pm.install(plugin.id)).plugin.version, plugin.version);
    for (const file of plugin.files) {
      assert.equal(sha256(fs.readFileSync(path.join(dataRoot, 'plugins', plugin.id, file.path))), file.sha256);
    }
  }
  assert.equal(pm.listInstalled().length, 6);
});

test('packaged AI Director installs offline and takes precedence over an older catalog version', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-bundled-plugin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bundled = path.join(root, 'bundled-plugins');
  fs.mkdirSync(bundled);
  fs.copyFileSync(path.join(repoPluginsDir, 'registry.json'), path.join(bundled, 'registry.json'));
  fs.cpSync(path.join(repoPluginsDir, 'ai-director'), path.join(bundled, 'ai-director'), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(bundled, 'ai-director', 'plugin.json'), 'utf8'));
  const offline = createPluginManager({ dataRoot: path.join(root, 'offline'), repoPluginsDir: bundled, registryBases: [] });
  assert.deepEqual((await offline.fetchCatalog()).plugins.map(item => item.id), ['ai-director']);
  assert.equal((await offline.install('ai-director')).plugin.version, manifest.version);

  const online = createPluginManager({
    dataRoot: path.join(root, 'online'), repoPluginsDir: bundled, registryBases: [{ name: 'test', base: 'https://example.invalid/' }],
    fetcher: async url => {
      assert.match(url, /registry\.json$/);
      return Response.json({ plugins: [{ id: 'ai-director', version: '2.0.2', files: [] }] });
    }
  });
  assert.equal((await online.install('ai-director')).plugin.version, manifest.version);
});

test('local server enforces desktop token, installs plugin, mounts static + backend API, toggles modules and unloads on disable', { timeout: 10000 }, async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-srv-plugin-'));
  const desktopToken = 'plugin-desktop-token-1234567890';

  const { port, server } = await start({
    port: 32290,
    srvPort: 19999,
    desktopToken,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    repoPluginsDir,
    pluginRegistryBases: [], // Force immediate local registry fallback (offline deterministic)
    backend: {
      getPaths: () => ({ dataRoot, voicesDir: path.join(dataRoot, 'voices') }),
      status: () => ({ modelPresent: true, serverReady: false })
    }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + port;
  const auth = { 'X-VoiceTrack-Desktop': desktopToken, Connection: 'close' };

  // Missing desktop token -> 403
  const unauthLocal = await fetch(base + '/local/plugins', { headers: { Connection: 'close' } });
  assert.equal(unauthLocal.status, 403);
  const unauthPlugin = await fetch(base + '/plugins/text-normalizer/panel.html', { headers: { Connection: 'close' } });
  assert.equal(unauthPlugin.status, 403);

  for (const endpoint of ['/plugins/soundscape-mixer/api/mix', '/plugins/video-dubbing-studio/api/fit', '/local/watch']) {
    const denied = await fetch(base + endpoint, { method: 'POST', headers: { Connection: 'close' } });
    assert.equal(denied.status, 403, endpoint);
  }

  // List catalog via local fallback
  const listRes = await fetch(base + '/local/plugins?catalog=1', { headers: auth });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.source, '本地内置索引');
  assert.equal(listBody.installed.length, 0);
  assert.ok(listBody.catalog.some(p => p.id === 'text-normalizer'));
  assert.equal(listBody.modules.length, 3);

  // Toggle a built-in module off and verify persistence
  const modOff = await fetch(base + '/local/plugins/toggle', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'module', id: 'convert', enabled: false })
  });
  assert.equal(modOff.status, 200);
  const modBody = await modOff.json();
  assert.equal(modBody.modules.find(m => m.id === 'convert').enabled, false);

  // Install text-normalizer plugin
  const instRes = await fetch(base + '/local/plugins/install', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'text-normalizer' })
  });
  assert.equal(instRes.status, 201);
  const instBody = await instRes.json();
  assert.equal(instBody.ok, true);

  // Serve plugin static asset
  const htmlRes = await fetch(base + '/plugins/text-normalizer/panel.html', { headers: auth });
  assert.equal(htmlRes.status, 200);
  const htmlText = await htmlRes.text();
  assert.match(htmlText, /tn-run/);

  // Call mounted plugin backend API (ZH + EN)
  const zhRes = await fetch(base + '/plugins/text-normalizer/api/normalize', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '2026-04-18 08:30 价格¥12.5，上涨15%', mode: 'zh' })
  });
  assert.equal(zhRes.status, 200);
  const zhJson = await zhRes.json();
  assert.equal(zhJson.ok, true);
  assert.match(zhJson.output, /二零二六年四月十八日/);
  assert.match(zhJson.output, /八点半/);
  assert.match(zhJson.output, /十二点五元/);
  assert.match(zhJson.output, /百分之十五/);

  const enRes = await fetch(base + '/plugins/text-normalizer/api/normalize', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Dr. Smith in Room 304 at 10:05 in 1998 paid £12.50.', mode: 'en' })
  });
  assert.equal(enRes.status, 200);
  const enJson = await enRes.json();
  assert.match(enJson.output, /Doctor Smith/);
  assert.match(enJson.output, /Room three zero four/);
  assert.match(enJson.output, /ten oh five/);
  assert.match(enJson.output, /nineteen ninety-eight/);
  assert.match(enJson.output, /twelve pounds fifty/);

  // Unknown plugin sub-route -> 404
  const notFoundApi = await fetch(base + '/plugins/text-normalizer/api/nope', { headers: auth });
  assert.equal(notFoundApi.status, 404);

  // Disable plugin -> static and backend routes immediately become 404
  const disRes = await fetch(base + '/local/plugins/toggle', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'plugin', id: 'text-normalizer', enabled: false })
  });
  assert.equal(disRes.status, 200);
  const afterDisableStatic = await fetch(base + '/plugins/text-normalizer/panel.html', { headers: auth });
  assert.equal(afterDisableStatic.status, 404);
  const afterDisableApi = await fetch(base + '/plugins/text-normalizer/api/normalize', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'hi' })
  });
  assert.equal(afterDisableApi.status, 404);

  // Uninstall plugin
  const delRes = await fetch(base + '/local/plugins/text-normalizer', { method: 'DELETE', headers: auth });
  assert.equal(delRes.status, 200);
  assert.equal(fs.existsSync(path.join(dataRoot, 'plugins', 'text-normalizer')), false);
});

test('ai-director plugin handles config persistence, local heuristic storyboard, and LLM storyboard with <think> blocks', { timeout: 10000 }, async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-aid-test-'));
  const desktopToken = 'aid-desktop-token-9876543210';

  // Mock OpenAI-compatible LLM server
  let receivedAuth = '';
  const mockLlm = http.createServer(async (req, res) => {
    if (req.url === '/v1/models' && req.method === 'GET') {
      receivedAuth = req.headers.authorization || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        data: [
          { id: 'paid/model-a', created: 200, context_length: 128000, pricing: { prompt: '0.001', completion: '0.002' } },
          { id: 'vendor/new-free:free', created: 300, context_length: 262144, pricing: { prompt: '0', completion: '0' } }
        ]
      }));
    }
    if (req.url !== '/v1/chat/completions') { res.writeHead(404); return res.end(); }
    receivedAuth = req.headers.authorization || '';
    const payload = {
      choices: [{
        message: {
          content: '<think>分析文章结构...</think>\n```json\n' + JSON.stringify({
            title: '旧书店的秘密',
            cast: [
              { name: '旁白', voiceId: 'v_narrator', voiceDesign: '沉稳旁白' },
              { name: '苏晴', voiceId: '', voiceDesign: '清亮急切的年轻女声' }
            ],
            shots: [
              { scene: '雨夜开场', speaker: '旁白', text: '旧书店里只剩挂钟滴答作响。', instruction: '语速放慢，低沉克制', cfgScale: 1.5, pauseMs: 800 },
              { scene: '推门闯入', speaker: '苏晴', text: '[叹气] 老板，十年前那盒磁带还在吗？', instruction: '急切带喘息', cfgScale: 2.2, pauseMs: 600 }
            ]
          }) + '\n```'
        }
      }]
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  mockLlm.listen(0, '127.0.0.1');
  await once(mockLlm, 'listening');

  const { port, server } = await start({
    port: 32295,
    srvPort: 19999,
    desktopToken,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    repoPluginsDir,
    pluginRegistryBases: [],
    backend: {
      getPaths: () => ({ dataRoot, voicesDir: path.join(dataRoot, 'voices') }),
      status: () => ({ modelPresent: true, serverReady: false })
    }
  });
  t.after(async () => {
    for (const s of [server, mockLlm]) {
      s.closeAllConnections();
      await new Promise(resolve => s.close(resolve));
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + port;
  const auth = { 'X-VoiceTrack-Desktop': desktopToken, 'Content-Type': 'application/json', Connection: 'close' };

  const inst = await fetch(base + '/local/plugins/install', {
    method: 'POST', headers: auth, body: JSON.stringify({ id: 'ai-director' })
  });
  assert.equal(inst.status, 201);

  // Save LLM config & ensure key is masked on GET
  const llmUrl = 'http://127.0.0.1:' + mockLlm.address().port + '/v1';
  const cfgPost = await fetch(base + '/plugins/ai-director/api/config', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ baseURL: llmUrl, model: 'deepseek-chat', apiKey: 'sk-test-secret' })
  });
  assert.equal(cfgPost.status, 200);
  const cfgGet = await (await fetch(base + '/plugins/ai-director/api/config', { headers: auth })).json();
  assert.equal(cfgGet.baseURL, llmUrl);
  assert.equal(cfgGet.hasKey, true);
  assert.equal('apiKey' in cfgGet, false);

  // Scan models endpoint sorts free models first and forwards saved Bearer key
  const scanRes = await (await fetch(base + '/plugins/ai-director/api/models', {
    method: 'POST', headers: auth, body: JSON.stringify({})
  })).json();
  assert.equal(receivedAuth, 'Bearer sk-test-secret');
  assert.equal(scanRes.ok, true);
  assert.equal(scanRes.total, 2);
  assert.equal(scanRes.freeCount, 1);
  assert.equal(scanRes.models[0].id, 'vendor/new-free:free');
  assert.equal(scanRes.models[0].isFree, true);

  // Local heuristic mode
  const localSb = await (await fetch(base + '/plugins/ai-director/api/storyboard', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ article: '夜深了。\n苏晴问：“磁带还在吗？”', style: 'audiobook', mode: 'local', voices: [] })
  })).json();
  assert.equal(localSb.ok, true);
  assert.equal(localSb.mode, 'local');
  assert.ok(localSb.storyboard.shots.length >= 2);

  // LLM mode with <think> block stripping & voice binding
  const llmSb = await (await fetch(base + '/plugins/ai-director/api/storyboard', {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      article: '旧书店里只剩挂钟滴答作响。苏晴推门问磁带还在吗。',
      style: 'audiobook',
      mode: 'llm',
      voices: [{ id: 'v_narrator', displayName: '沉稳男声' }]
    })
  })).json();
  assert.equal(receivedAuth, 'Bearer sk-test-secret');
  assert.equal(llmSb.ok, true);
  assert.equal(llmSb.storyboard.title, '旧书店的秘密');
  assert.equal(llmSb.storyboard.cast[0].voiceId, 'v_narrator');
  assert.equal(llmSb.storyboard.shots[1].cfgScale, 2.2);
  assert.equal(llmSb.storyboard.shots[1].pauseMs, 600);

  // Upgrading / reinstalling ai-director must preserve the saved API key and config
  const reinstall = await fetch(base + '/local/plugins/install', {
    method: 'POST', headers: auth, body: JSON.stringify({ id: 'ai-director' })
  });
  assert.equal(reinstall.status, 201);
  const cfgAfterUpgrade = await (await fetch(base + '/plugins/ai-director/api/config', { headers: auth })).json();
  assert.equal(cfgAfterUpgrade.baseURL, llmUrl);
  assert.equal(cfgAfterUpgrade.model, 'deepseek-chat');
  assert.equal(cfgAfterUpgrade.hasKey, true);

  // Universal document extraction (Markdown, SRT, HTML, and real zipped DOCX)
  const mdRes = await (await fetch(base + '/plugins/ai-director/api/extract', {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      filename: 'chapter.md',
      contentBase64: Buffer.from('# 第一章\n\n**雨停了**，详情见[链接](https://example.com)。', 'utf8').toString('base64')
    })
  })).json();
  assert.equal(mdRes.ok, true);
  assert.equal(mdRes.format, 'Markdown');
  assert.match(mdRes.text, /第一章/);
  assert.match(mdRes.text, /雨停了/);
  assert.equal(mdRes.text.includes('https://'), false);

  const srtRes = await (await fetch(base + '/plugins/ai-director/api/extract', {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      filename: 'sub.srt',
      contentBase64: Buffer.from('1\r\n00:00:01,000 --> 00:00:03,000\r\n你好世界。\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\n欢迎来到声轨工坊。\r\n', 'utf8').toString('base64')
    })
  })).json();
  assert.equal(srtRes.ok, true);
  assert.equal(srtRes.format, 'SRT');
  assert.equal(srtRes.text, '你好世界。\n欢迎来到声轨工坊。');

  // Build minimal valid ZIP (.docx) containing word/document.xml using BreezeAudio.buildZip
  const { buildZip } = require('../../src/ui/audio');
  const docXml = Buffer.from('<w:document><w:body><w:p><w:r><w:t>Word 第一段。</w:t></w:r></w:p><w:p><w:r><w:t>第二段内容。</w:t></w:r></w:p></w:body></w:document>', 'utf8');
  const docxBlob = buildZip([{ name: 'word/document.xml', data: new Uint8Array(docXml) }]);
  const docxBuf = Buffer.from(await docxBlob.arrayBuffer());
  const docxRes = await (await fetch(base + '/plugins/ai-director/api/extract', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ filename: 'story.docx', contentBase64: docxBuf.toString('base64') })
  })).json();
  assert.equal(docxRes.ok, true);
  assert.equal(docxRes.format, 'DOCX');
  assert.equal(docxRes.text, 'Word 第一段。\n第二段内容。');
});
