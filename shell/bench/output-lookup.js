'use strict';

// Opt-in: node shell/bench/output-lookup.js. No model, credentials or existing library.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');
const { wavFromPcm } = require('../audio-export');

async function run(count) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-lookup-'));
  let server;
  try {
    const dir = path.join(dataRoot, 'outputs');
    fs.mkdirSync(dir);
    const rows = Array.from({ length: count }, (_, i) => {
      const id = randomUUID();
      const wav = wavFromPcm(Buffer.alloc(4800, i));
      const title = '章节 ' + i;
      fs.writeFileSync(path.join(dir, id + '.wav'), wav);
      fs.writeFileSync(path.join(dir, id + '.srt'), '1\n00:00:00,000 --> 00:00:00,100\n' + title);
      return { id, title, format: 'wav', audioFile: id + '.wav', srtFile: id + '.srt',
        bytes: wav.length, durationSec: 0.1, tags: ['旁白'], createdAt: i };
    });
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(rows, null, 2));
    const token = randomUUID();
    const app = await start({ port: 0, desktopToken: token, agentToken: '',
      uiDir: path.resolve(__dirname, '../../src/ui'), backend: { getPaths: () => ({ dataRoot }) } });
    server = app.server;
    const base = 'http://127.0.0.1:' + app.port + '/local/outputs/';
    const headers = { 'X-VoiceTrack-Desktop': token };
    const times = [];
    for (let n = 0; n < 38; n++) {
      const i = n * 137 % count;
      const row = rows[i];
      const url = base + row.id;
      const t = performance.now();
      const [audio, srt] = await Promise.all([
        fetch(url + '/audio', { headers: { ...headers, Range: 'bytes=44-1067' } }),
        fetch(url + '/srt', { headers })
      ]);
      const [bytes, text] = await Promise.all([audio.arrayBuffer(), srt.text()]);
      if (n >= 7) times.push(performance.now() - t);
      assert.equal(audio.status, 206);
      assert.equal(srt.status, 200);
      assert.deepEqual(Buffer.from(bytes), Buffer.alloc(1024, i));
      assert.equal(text, '1\n00:00:00,000 --> 00:00:00,100\n' + row.title);
    }
    times.sort((a, b) => a - b);
    const ms = p => +times[Math.ceil(times.length * p) - 1].toFixed(2);
    console.log(JSON.stringify({ count, pairs: times.length, medianMs: ms(0.5), p90Ms: ms(0.9) }));
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
}

run(1).then(() => run(500)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
