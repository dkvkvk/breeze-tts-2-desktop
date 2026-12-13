'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const experiments = import('../../plugins/voice-director-pro/assets/experiments.js');
const settings = { cfgLow: 1.15, cfgHigh: 2.25, tempLow: 0.05, tempHigh: 1.25, matrixSeed: 2147483647 };

test('voice lab keeps the default three comparisons and expands a reproducible 2×2 with fixed seed', async () => {
  const { buildVariants } = await experiments;
  assert.deepEqual(buildVariants('cfg', '原稿').map(row => row.opts.cfgScale), [1, 1.8, 2.4]);
  const matrix = buildVariants('matrix', '原稿', settings, () => 0);
  assert.equal(matrix.length, 4);
  assert.deepEqual(new Set(matrix.map(v => [v.opts.cfgScale, v.opts.temperature].join('/'))),
    new Set(['1.15/0.05', '1.15/1.25', '2.25/0.05', '2.25/1.25']));
  assert.ok(matrix.every(item => item.opts.seed === settings.matrixSeed && item.inst === '原稿'));
  assert.notEqual(matrix[0].opts.temperature, settings.tempLow);
  assert.throws(() => buildVariants('matrix', '', { ...settings, tempLow: 0 }));
  assert.throws(() => buildVariants('matrix', '', { ...settings, cfgHigh: settings.cfgLow }));
});

test('voice lab accepts bounded custom seed lists and rejects duplicate or malformed values', async () => {
  const { parseSeeds, buildVariants } = await experiments;
  assert.deepEqual(parseSeeds('0，7、 2147483647'), [0, 7, 2147483647]);
  const custom = buildVariants('seeds', '原稿', { seeds: '11,13,17,19' });
  assert.deepEqual(custom.map(item => item.opts.seed), [11, 13, 17, 19]);
  assert.deepEqual(buildVariants('seeds', '', {}, () => 0).map(item => item.opts.seed), [1000, 1007, 1019]);
  for (const value of ['3', '3,3', '3,4.5', '2e2,4', '-2,8', '1,2147483648', '1,2,3,4,5']) {
    assert.throws(() => parseSeeds(value), value);
  }
});

test('voice lab waveform uses 16-bit sample peaks without losing high transients', async () => {
  const { samplePeaks } = await experiments;
  const view = new DataView(new ArrayBuffer(52));
  view.setInt16(44, 8192, true);
  view.setInt16(46, -16384, true);
  view.setInt16(48, -32768, true);
  assert.deepEqual([...samplePeaks(view.buffer, 2)], [0.5, 1]);
});

test('preset save requests deliberate text and never saves on cancel; quick payload keeps original settings', async () => {
  const { savePreset, quickPayload } = await experiments;
  const saved = [];
  const ask = prompts => async () => prompts.shift();
  const opts = { cfgScale: 2, temperature: 0.5, seed: 4321 };
  assert.equal(await savePreset({ ask: ask(['']), save: body => saved.push(body) }, { inst: '', opts }), false);
  assert.equal(await savePreset({ ask: ask([' 暖音 ', ' 近讲样片 ']), save: body => saved.push(body) }, { inst: '', opts }), true);
  assert.deepEqual(saved, [{ name: '近讲样片', instruction: '暖音', ...opts }]);
  assert.deepEqual(quickPayload('保持原句', 'voice-fixture', { inst: '暖音', opts }),
    { text: '保持原句', voiceId: 'voice-fixture', instruction: '暖音', ...opts });
});
