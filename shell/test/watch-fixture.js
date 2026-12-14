'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { start } = require('../server');
const { createLexicon } = require('../lexicon');

function directories(t) {
  const root = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), 'voicetrack-watch-test-'));
  const dirs = { root };
  for (const name of ['dataRoot', 'installDir', 'inputDir', 'outputDir']) {
    dirs[name] = path.join(root, name);
    fs.mkdirSync(dirs[name]);
  }
  dirs.rules = { enabled: true, inputDir: dirs.inputDir, outputDir: dirs.outputDir };
  dirs.cleanup = () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^voicetrack-watch-test-[a-zA-Z0-9]+$/);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };
  if (t) t.after(dirs.cleanup);
  return dirs;
}

async function until(predicate, limit = 12000) {
  const deadline = Date.now() + limit;
  do {
    const result = await predicate();
    if (result) return result;
    await sleep(50);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for fixture');
}

async function desktop(t, { busyResponses = 0 } = {}) {
  const dirs = directories();
  const calls = [], events = [];
  const agentToken = 'agent-test-' + require('node:crypto').randomUUID();
  const desktopToken = 'desktop-test-' + require('node:crypto').randomUUID();
  const voices = [{ id: 'voicetrack-narrator', saved: true }, { id: 'rain', saved: true, metadata: {
    display_name: '小雨', private: 'do-not-expose'
  } }, { id: 'transient', saved: false }];
  const engine = http.createServer(async (req, res) => {
    if (req.url === '/v1/voices') return res.end(JSON.stringify(voices));
    if (req.url !== '/v1/audio/speech' || req.method !== 'POST') return res.writeHead(404).end();
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const form = await new Request('http://localhost/', {
        method: 'POST', headers: req.headers, body: Buffer.concat(chunks)
      }).formData();
      if (busyResponses-- > 0) return res.writeHead(409).end();
      calls.push([form.get('text'), form.get('voice_id')]);
      res.writeHead(200, { 'Content-Type': 'audio/pcm' });
      res.end(Buffer.alloc(24000, 4));
    } catch { res.writeHead(500).end(); }
  });
  const servers = [engine];
  t.after(async () => {
    for (const server of servers) {
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
    dirs.cleanup();
  });
  engine.listen(0, '127.0.0.1');
  await once(engine, 'listening');
  createLexicon(dirs.dataRoot).replace([
    { pattern: '行长', replacement: '航掌', enabled: true }, { pattern: '跳过', replacement: '无', enabled: false }
  ]);
  const service = await start({
    port: 0, srvPort: engine.address().port, agentToken, desktopToken, installDir: dirs.installDir,
    uiDir: path.resolve(__dirname, '../../src/ui'),
    hooks: { pickWatchFolder: async () => dirs.inputDir },
    backend: {
      getPaths: () => ({ dataRoot: dirs.dataRoot, modelPath: 'fixture.gguf' }),
      status: () => ({ modelPresent: true, serverReady: true }),
      recordDiagnostic: (event, fields) => events.push({ event, fields })
    }
  });
  servers.unshift(service.server);
  const base = 'http://127.0.0.1:' + service.port;
  const request = (route, method = 'GET', body, headers = {}) => fetch(base + '/local/' + route, {
    method, headers: { 'X-VoiceTrack-Desktop': desktopToken, 'Content-Type': 'application/json', ...headers },
    body: body && JSON.stringify(body)
  });
  return { ...dirs, base, request, agentToken, events, calls, service };
}

module.exports = { desktop, directories, until };
