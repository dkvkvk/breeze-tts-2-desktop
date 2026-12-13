'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const token = 'synthetic-mcp-bearer-24-characters';
const id = '00000000-0000-0000-0000-000000000001';
const artifact = '/api/v1/jobs/' + id + '/artifacts';

async function connect(t, agentToken = token) {
  const calls = [];
  let sabotageUrl = false;
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const addr = 'http://127.0.0.1:' + server.address().port;
    const url = new URL(req.url, addr);
    calls.push({ url, method: req.method, body: body ? JSON.parse(body) : null,
      auth: req.headers.authorization, key: req.headers['idempotency-key'] });
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.statusCode = 401;
      return res.end(JSON.stringify({ error: 'Unauthorized' }));
    }
    const data = {
      '/api/v1/outputs': { total: 1, items: [{ id, title: '音轨', audioUrl: sabotageUrl ? 'https://example.invalid/download' :
        addr + '/api/v1/outputs/' + id + '/audio', srtUrl: null }] },
      '/api/v1/health': { serverReady: true, apiVersion: 1 },
      '/api/v1/lexicon': [{ term: '重读', enabled: true }],
      '/api/v1/lexicon/preview': { original: '重读', spoken: 'chóng读' },
      '/api/v1/jobs': { id, state: 'queued' },
      [artifact]: [{ name: 'chapter-stems.zip', path: artifact + '/chapter-stems.zip?format=stems&masterPreset=audiobook' }]
    };
    res.end(JSON.stringify(data[url.pathname] || {}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = 'http://127.0.0.1:' + server.address().port;
  const mcp = new Client({ name: 'voice-stdio-test', version: '1.0.0' });
  t.after(async () => {
    await mcp.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  await mcp.connect(new StdioClientTransport({
    command: process.execPath, args: [path.resolve(__dirname, '../mcp.cjs')],
    env: { VOICETRACK_AGENT_TOKEN: agentToken, VOICETRACK_API_BASE: addr + '/' }
  }));
  return { mcp, addr, calls, call: (name, args = {}) => mcp.callTool({ name: 'breeze_' + name, arguments: args }),
    outside: () => { sabotageUrl = true; } };
}

const result = payload => {
  assert.equal(payload.isError, undefined, JSON.stringify(payload));
  return payload.structuredContent.result;
};

test('MCP v2 advertises lexicon, archive, and export options and preserves v1 tools', async t => {
  const { mcp, call, calls, addr } = await connect(t);
  assert.equal(mcp.getServerVersion().version, '2.0.0');
  const tools = (await mcp.listTools()).tools;
  for (const tool of ['get_status', 'list_voices', 'read_chapter_review', 'submit_chapter_review', 'create_job', 'get_job',
    'cancel_job', 'resume_job', 'get_artifacts', 'list_lexicon', 'preview_lexicon', 'list_outputs']) {
    assert.equal(tools.find(item => item.name === 'breeze_' + tool).inputSchema.additionalProperties, false);
  }
  assert.equal(result(await call('get_status')).apiVersion, 1);
  assert.deepEqual(result(await call('list_lexicon')), [{ term: '重读', enabled: true }]);
  assert.deepEqual(result(await call('preview_lexicon', { text: '重读' })), { original: '重读', spoken: 'chóng读' });
  assert.deepEqual(calls.at(-1).body, { text: '重读' });
  const query = { keyword: 'A & B', source: '快速配音', favorite: false, limit: 10, offset: 0 };
  const list = result(await call('list_outputs', query));
  assert.deepEqual(Object.fromEntries(calls.at(-1).url.searchParams),
    Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])));
  assert.equal(list.items[0].audioUrl, addr + '/api/v1/outputs/' + id + '/audio');
  assert.equal(list.items[0].srtUrl, null);
  const queued = result(await call('create_job', { text: '示例', requestId: 'job-1', format: 'mp3', masterPreset: 'podcast' }));
  assert.equal(queued.id, id);
  assert.equal(calls.at(-1).method, 'POST');
  assert.equal(calls.at(-1).key, 'job-1');
  assert.deepEqual(calls.at(-1).body, { text: '示例', format: 'mp3', masterPreset: 'podcast' });
  const rows = result(await call('get_artifacts', { id, format: 'stems', masterPreset: 'audiobook' }));
  assert.equal(calls.at(-1).url.searchParams.get('masterPreset'), 'audiobook');
  assert.deepEqual(rows, [{ name: 'chapter-stems.zip', url: addr + artifact + '/chapter-stems.zip?format=stems&masterPreset=audiobook' }]);
  assert.ok(calls.every(call => call.auth === 'Bearer ' + token));
});

test('MCP v2 rejects extra properties, malformed ranges and nested fields before HTTP', async t => {
  const { call, calls } = await connect(t);
  assert.equal((await call('list_outputs', { favorite: 'false' })).isError, true);
  assert.equal((await call('list_outputs', { limit: 0 })).isError, true);
  assert.equal((await call('list_outputs', { offset: 1.5 })).isError, true);
  assert.equal((await call('list_outputs', { keyword: '长'.repeat(101) })).isError, true);
  assert.equal((await call('preview_lexicon', { text: '读', unexpected: true })).isError, true);
  assert.equal((await call('create_job', { text: '示例', format: 'ogg' })).isError, true);
  const segments = [{ speakerId: 'narrator', text: '示例', extra: 'not allowed' }];
  const roles = [{ id: 'narrator', name: '旁白', voiceId: '', instruction: '' }];
  assert.equal((await call('create_job', { pauseMs: 500, roles, segments })).isError, true);
  assert.equal((await call('get_artifacts', { id, masterPreset: 'custom' })).isError, true);
  assert.equal(calls.length, 0);
});

test('MCP v2 preserves bearer isolation and refuses unexpected non-loopback result URLs', async t => {
  const denied = await connect(t, 'incorrect-test-bearer-24-characters');
  assert.equal((await denied.call('list_lexicon')).isError, true);
  assert.equal(denied.calls.length, 1);
  const trusted = await connect(t);
  trusted.outside();
  assert.equal((await trusted.call('list_outputs')).isError, true);
});
