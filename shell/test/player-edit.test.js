'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseSrt, replaceCue, trimRange } = require('../../src/ui/outputs-player');

test('SRT edit preserves BOM, timings, positions, and unedited CRLF cues', () => {
  const first = '\uFEFF7\r\n00:00:00,000 --> 00:00:01,981 X1:0 X2:100\r\n待校对\r\n第二行\r\n\r\n';
  const second = '19\r\n00:00:02,000 --> 00:00:02,825\r\n不修改\r\n';
  const updated = replaceCue(first + second, 0, '已校对\n<新行>');
  assert.equal(updated, first.replace('待校对\r\n第二行', '已校对\r\n<新行>') + second);
  assert.deepEqual(parseSrt(updated)[0], { start: 0, end: 1.981, text: '已校对\n<新行>' });
});

test('SRT edits target the displayed chronological cue even when file order differs', () => {
  const late = '1\n00:00:03,000 --> 00:00:04,000\n第三秒\n\n';
  const early = '2\n00:00:00,125 --> 00:00:01,000\n第一秒';
  assert.equal(replaceCue(late + early, 0, '第一秒校对'), late + early + '校对');
  assert.throws(() => replaceCue(late, 0, 'A\n \nB'), /空白行/u);
  assert.throws(() => replaceCue(late, 0, '  '), /不能为空/u);
});

test('selection permits exact bounds and rejects blank, reversed, nonfinite, or oversized times', () => {
  assert.deepEqual(trimRange('0', '0.999999', 0.999999), { start: 0, end: 0.999999 });
  for (const [a,b] of [['','1'], ['0',''], ['a','1'], ['-1','0'], ['1','0'], ['1','1'], ['0','Infinity'], ['0','1.001']]) assert.equal(trimRange(a,b,1), null);
});
