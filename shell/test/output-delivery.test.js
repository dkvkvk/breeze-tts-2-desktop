'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { start } = require('../server');
const { createOutputsStore } = require('../outputs');
const { wavFromPcm } = require('../audio-export');

// Exercise the real two-request renderer and HTTP routes. Only the final
// handoff to the pending UI is intercepted. Electron tests cover IndexedDB.
for (const fault of ['.wav', 'index.json', '.srt', 'offline', 'none']) {
  test('renderer preserves paired downloads and reports accurate archive state on ' + fault, async t => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voicetrack-delivery-'));
    const uiDir = path.resolve(__dirname, '../../src/ui');
    const desktopToken = 'isolated-output-delivery';
    const { port, server } = await start({
      port: 0, desktopToken, uiDir, backend: { getPaths: () => ({ dataRoot }) }
    });
    t.after(async () => {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      fs.rmSync(dataRoot, { recursive: true, force: true });
    });
    const store = createOutputsStore({ dataRoot });
    const bytes = wavFromPcm(Buffer.alloc(24000, 3));
    const payload = { title: '测试录音', audioBlob: new Blob([bytes], { type: 'audio/wav' }),
      srtText: '1\n00:00:00,000 --> 00:00:00,500\n原字幕\n' };
    const saved = [], pending = [];
    const window = { VoiceTrackPending: { keep: (item, reason) => pending.push({ item, reason }) } };
    vm.runInNewContext(fs.readFileSync(path.join(uiDir, 'outputs-ui.js'), 'utf8'), {
      window, TextEncoder, btoa, document: { querySelector: () => null },
      VoiceTrackCore: { bus: { emit: (event, item) => saved.push([event, item.id]) } },
      fetch: async (route, init) => {
        if (fault === 'offline') throw new Error('connection lost');
        return fetch('http://127.0.0.1:' + port + route, {
          ...init, headers: { ...init.headers, 'X-VoiceTrack-Desktop': desktopToken }
        });
      }
    });
    const rename = fs.renameSync;
    const failure = t.mock.method(fs, 'renameSync', (from, to) => {
      if (path.dirname(to) === store.dir && to.endsWith(fault)) {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      }
      return rename(from, to);
    });
    let result;
    try { result = await window.VoiceTrackOutputs.save(payload); }
    finally { failure.mock.restore(); }
    const rows = store.list().items;
    assert.equal(pending.length, fault === 'none' ? 0 : 1);
    if (pending.length) {
      assert.deepEqual(Buffer.from(await pending[0].item.audioBlob.arrayBuffer()), bytes);
      assert.equal(pending[0].item.srtText, payload.srtText);
    }
    if (fault === '.srt' || fault === 'none') {
      assert.equal(rows.length, 1);
      assert.deepEqual(saved, [['outputs:saved', rows[0].id]]);
      assert.deepEqual(fs.readFileSync(store.resolveAudio(result.id).filePath), bytes);
      if (fault === '.srt') {
        assert.equal(result.srtFailed, true);
        assert.match(pending[0].reason, /音频已归档.*字幕保存失败/);
        assert.equal(store.resolveSrt(result.id), null);
      } else {
        assert.equal(result.srtFile, rows[0].srtFile);
        assert.equal(fs.readFileSync(store.resolveSrt(result.id).filePath, 'utf8'), payload.srtText);
      }
    } else {
      assert.equal(result, null);
      assert.deepEqual(saved, []);
      assert.deepEqual(rows, []);
      assert.deepEqual(fs.readdirSync(store.dir), []);
    }
  });
}
