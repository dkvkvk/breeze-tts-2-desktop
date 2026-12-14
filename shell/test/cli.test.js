'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { desktop } = require('./watch-fixture');

const run = promisify(execFile);
const script = path.resolve(__dirname, '../agent/voicetrack-cli.cjs');
const invoke = ({ base, agentToken }, ...args) => run(process.execPath, [script, ...args, '--json'], {
  windowsHide: true, timeout: 20000, env: { ...process.env, VOICETRACK_API_BASE: base, VOICETRACK_AGENT_TOKEN: agentToken }
}).then(({ stdout, stderr }) => {
  assert.equal(stderr, '');
  return JSON.parse(stdout);
});
const fails = pattern => error => {
  assert.equal(error.code, 1);
  assert.equal(error.stdout, '');
  assert.match(JSON.parse(error.stderr).error, pattern);
  return true;
};

test('bundled CLI reads health, saved names, enabled lexicon, original and spoken text', async t => {
  assert.ok(fs.statSync(script).size < 40000);
  const fixture = await desktop(t);
  const cli = (...args) => invoke(fixture, ...args);
  assert.deepEqual(await cli('status'), { apiVersion: 1, serverReady: true, modelPresent: true });
  assert.deepEqual(await cli('voices'), [{ id: 'voicetrack-narrator', name: 'voicetrack-narrator' }, { id: 'rain', name: '小雨' }]);
  assert.deepEqual((await cli('lexicon')).map(x => x.pattern), ['行长']);
  assert.deepEqual(await cli('lexicon', '--preview', '行长'), { original: '行长', spoken: '航掌' });
  assert.equal((await cli('outputs', '--limit', '1')).total, 0);
  await assert.rejects(cli('outputs', '--limit', '101'), fails(/limit/));
  await assert.rejects(invoke({ ...fixture, agentToken: '' }, 'status'), fails(/TOKEN/));
  await assert.rejects(invoke({ ...fixture, agentToken: 'x'.repeat(48) }, 'status'), fails(/401/));
});

test('bundled CLI creates and polls real agent jobs; WAV, MP3, stems, SRT, search and no overwrite', async t => {
  const fixture = await desktop(t);
  const cli = (...args) => invoke(fixture, ...args);
  const file = path.join(fixture.inputDir, '测试.txt');
  fs.writeFileSync(file, '行长来了。');
  for (const format of ['wav', 'mp3', 'stems']) {
    const output = path.join(fixture.outputDir, 'test.' + (format === 'stems' ? 'zip' : format));
    const srt = output + '.srt';
    const command = ['synth', '--in', file, '--out', output, '--srt', srt, '--voice', 'rain', '--title', '示例' + format,
      '--format', format, '--preset', format === 'stems' ? 'raw' : 'audiobook'];
    const result = await cli(...command);
    assert.equal(result.state, 'complete');
    assert.equal(result.format, format);
    assert.match(fs.readFileSync(srt, 'utf8'), /行长来了/);
    assert.deepEqual(fixture.calls.at(-1), ['航掌来了。', 'rain']);
    const content = fs.readFileSync(output);
    if (format === 'wav') assert.equal(content.toString('ascii', 0, 4), 'RIFF');
    if (format === 'mp3') assert.ok(content.length > 256 && (content[0] === 255 || content.toString('ascii', 0, 3) === 'ID3'));
    if (format === 'stems') assert.equal(content.toString('ascii', 0, 2), 'PK');
    await assert.rejects(cli(...command), fails(/覆盖/));
    assert.deepEqual(fs.readFileSync(output), content);
  }
  const outputs = await cli('outputs', '--search', '示例wav', '--limit', '1');
  assert.equal(outputs.items[0].title, '示例wav');
  assert.equal(fs.readdirSync(fixture.outputDir).length, 6);
});

test('CLI rejects remote addresses, URL credentials, redirects and unrecognized options', async t => {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    res.writeHead(302, { Location: '/other' }).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const agentToken = 'fixture-token-should-not-appear';
  for (const invalid of ['http://example.invalid', 'http://localhost.example.invalid/', 'http://user@localhost',
    base + '/admin', base + '?other=1', 'http://127.0.0.1:65536/']) {
    await assert.rejects(invoke({ base: invalid, agentToken }, 'status'), fails(/回环/));
  }
  await assert.rejects(invoke({ base, agentToken }, 'status', '--token', agentToken), fails(/选项/));
  assert.equal(hits, 0);
  await assert.rejects(invoke({ base, agentToken }, 'status'), fails(/连接/));
  assert.equal(hits, 1);
});
