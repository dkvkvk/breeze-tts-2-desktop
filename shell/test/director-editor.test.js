'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { heuristicStoryboard } = require('../../plugins/ai-director/llm');
const parse = s => heuristicStoryboard(s, 'audiobook').shots.map(({ speaker, text }) => [speaker, text]);

test('short multi-sentence dialogue remains a single shot, including across lines', () => {
  assert.deepEqual(parse('林夏问：“今天还营业吗？”\n店主答道：“留了门。\n你找的那本书，我放在窗边。”'),
    [['林夏', '今天还营业吗？'], ['店主', '留了门。\n你找的那本书，我放在窗边。']]);
});
test('strip speech verbs and modifiers before quoted speech, never from plain labels', () => {
  for (const verb of ['问', '回答', '答', '答道', '说', '说道', '笑道', '低声说', '急切地问', '冷冷道', '轻声叹道']) {
    assert.deepEqual(parse('林夏' + verb + '：「来吧！」'), [['林夏', '来吧！']]);
  }
  assert.deepEqual(parse('纪问：来了。'), [['纪问', '来了。']]);
});
test('trailing cues, mixed quotes and unmarked turns alternate after two named speakers', () => {
  assert.deepEqual(parse('「几点？」林夏问。\n"三点。"店主答道。\n『真晚。』“是啊。”'),
    [['林夏', '几点？'], ['店主', '三点。'], ['林夏', '真晚。'], ['店主', '是啊。']]);
});
test('length splitting never leaks a dialogue tail into narration', () => {
  const text = '翻开这本书。'.repeat(85);
  const shots = parse('雨停了。店主低声说：“' + text + '”门关了。');
  assert.equal(shots[0][0], '旁白');
  assert.equal(shots.at(-1)[0], '旁白');
  const dialogue = shots.slice(1, -1);
  assert.ok(dialogue.length > 1 && dialogue.every(([name, s]) => name === '店主' && s.endsWith('。')));
  assert.equal(dialogue.map(s => s[1]).join(''), text);
});
const shots = [{ id: 'a', speaker: '林夏', text: '甲乙' }, { id: 'b', speaker: '店主', text: '丙丁' }];
test('reordering keeps stable IDs and clip identity while renumbering', async () => {
  const { arrange } = await import('../../plugins/ai-director/assets/shots.js');
  assert.deepEqual(arrange(shots, 0, 'down').map(s => [s.id, s.index]), [['b', 1], ['a', 2]]);
  assert.deepEqual(arrange(shots, 1, 'up').map(s => s.id), ['b', 'a']);
});
test('insert, split and merge preserve speaker, content and unique IDs', async () => {
  const { arrange } = await import('../../plugins/ai-director/assets/shots.js');
  const split = arrange(shots, 0, 'split', 1);
  assert.equal(new Set(split.map(s => s.id)).size, 3);
  assert.deepEqual(split.map(s => s.text), ['甲', '乙', '丙丁']);
  assert.equal(arrange(split, 0, 'merge')[0].text, '甲乙');
  assert.equal(arrange(shots, 1, 'insert')[2].speaker, '店主');
  assert.throws(() => arrange(shots, 0, 'merge'));
  assert.throws(() => arrange(shots, 0, 'split', 0));
});

test('unresolved speech cues never create adverb or pronoun voices and keep complete quoted text', () => {
  const result = heuristicStoryboard('苏晴冲进门来，急切地问：“你好。还营业吗？”\n“先看看。”她轻声说。', 'audiobook');
  assert.deepEqual(result.cast.map(role => role.name), ['旁白']);
  assert.ok(result.shots.some(shot => shot.text === '你好。还营业吗？'));
  assert.ok(result.shots.some(shot => shot.text === '先看看。'));
});

test('a matching trailing speech cue is consumed but does not split or alter a named quote', () => {
  assert.deepEqual(parse('店主说：“开了。进来吧。”店主说道。'),
    [['店主', '开了。进来吧。']]);
});
