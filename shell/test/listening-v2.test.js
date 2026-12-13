'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const longform = require('../../src/ui/longform');
const modulePath = '../../plugins/english-listening-studio/assets/listening.js';

test('reading script retains unique ordered names, repeated speakers, and both text tracks', async () => {
  const { parseInput, speakerOrder } = await import(modulePath);
  const parsed = parseInput('Receptionist: Room 304. || Room three oh four.\nCaller：Thank you!\nReceptionist: Goodbye.');
  assert.deepEqual(speakerOrder(parsed.segments), ['Receptionist', 'Caller']);
  assert.deepEqual(parsed.segments.map(({ speaker, display, spoken }) => [speaker, display, spoken]), [
    ['Receptionist', 'Room 304.', 'Room three oh four.'], ['Caller', 'Thank you!', 'Thank you!'],
    ['Receptionist', 'Goodbye.', 'Goodbye.']
  ]);
});

test('each speaker gets its own selected reference across a repeated turn; unassigned voices stay independent', async () => {
  const { parseInput, createSpeakerPlan } = await import(modulePath);
  const { segments } = parseInput('Ann: Hello.\nBob: Hello there.\nAnn: Come in.\nCaller: Thanks.');
  assert.deepEqual(createSpeakerPlan(segments, new Map([['Ann', 'voice-a'], ['Bob', 'voice-b']])), [
    { index: 0, voiceId: 'voice-a' }, { index: 1, voiceId: 'voice-b' },
    { index: 0, voiceId: 'voice-a' }, { index: 2, voiceId: '' }
  ]);
});

test('JSON import accepts saved timelines and preserves explicit alternate spoken text', async () => {
  const { parseInput } = await import(modulePath);
  const raw = JSON.stringify({
    title: 'Synthetic conversation', segments: [{ speaker: 'Ann', display: 'No. 22', spoken: 'Number twenty-two', startMs: 5 }],
    questions: [{ text: 'Which number?' }]
  });
  const parsed = parseInput(raw, true);
  assert.equal(parsed.title, 'Synthetic conversation');
  assert.deepEqual(parsed.segments, [{ index: 1, speaker: 'Ann', display: 'No. 22', spoken: 'Number twenty-two' }]);
  assert.deepEqual(parsed.questions, [{ text: 'Which number?' }]);
  assert.equal(parseInput('[laughter] Keep going.').segments[0].spoken, '[laughter] Keep going.');
  assert.throws(() => parseInput('{}', true), /segments/u);
  assert.throws(() => parseInput(Array.from({ length: 201 }, () => 'Example.').join('\n')), /200 句/u);
});

function clips() {
  return [
    { samples: 24000, speaker: 'Ann', text: 'Room 304.', spoken: 'Room three oh four.', chunks: [new Uint8Array(48000)] },
    { samples: 12000, speaker: 'Bob', text: 'Thank you.', spoken: 'Thank you.', chunks: [new Uint8Array(24000)] }
  ];
}

test('legacy listening pauses stay unchanged and add no unnecessary audio tail', async () => {
  const { positionClips } = await import(modulePath);
  const pos = positionClips(clips(), { rate: 24000, pauseMs: 700, shadow: 'off' });
  assert.deepEqual(pos.entries.map(cue => [cue.startMs, cue.endMs, cue.gapAfterMs]), [[0, 1000, 700], [1700, 2200, 0]]);
  assert.equal(pos.tailSamples, 0);
  assert.equal((longform.wav(pos.completed, 0).size - 44) / 2, pos.samples);
});

test('all three shadowing settings align WAV length, SRT speech, and final practice silence', async () => {
  const { positionClips } = await import(modulePath);
  for (const [shadow, between, tail] of [['one', 1000, 500], ['long', 1500, 750], ['fixed', 2000, 2000]]) {
    const pos = positionClips(clips(), { rate: 24000, pauseMs: 700, shadow });
    assert.equal(pos.entries[1].startMs, 1000 + between);
    assert.equal(pos.entries[1].endMs, 1500 + between);
    assert.equal(pos.entries[1].practiceEndMs, 1500 + between + tail);
    assert.equal(pos.tailSamples, 24 * tail);
    const appended = [{ samples: pos.tailSamples, gapBefore: 0, chunks: [new Uint8Array(2 * pos.tailSamples)] }];
    assert.equal((longform.wav(pos.completed.concat(appended), 0).size - 44) / 48, 1500 + between + tail);
    assert.match(longform.srt(pos.completed), /00:00:00,000 --> 00:00:01,000\r\nRoom 304\./u);
    assert.throws(() => positionClips(clips(), { rate: 24000, pauseMs: 700, shadow, maxSamples: 24000 }), /超过 20 分钟/u);
  }
});

test('dictation blanks favor meaningful names and numbers and preserve exact text offsets', async () => {
  const { makeBlanks } = await import(modulePath);
  const sentence = 'The ticket to London costs 304 pounds today.';
  const blanks = makeBlanks(sentence);
  assert.deepEqual(blanks.map(blank => blank.value), ['London', '304']);
  assert.deepEqual(blanks.map(({ from, to }) => sentence.slice(from, to)), ['London', '304']);
  assert.deepEqual(makeBlanks('This is a test.').map(blank => blank.value), ['test']);
});

test('grading capitalizations and punctuation fairly queues each wrong sentence once', async () => {
  const { gradeBlankAnswers } = await import(modulePath);
  assert.deepEqual(gradeBlankAnswers([
    { index: 0, answer: 'London', value: ' london! ' }, { index: 0, answer: '304', value: '３０４' },
    { index: 1, answer: "don't", value: 'don’t' }, { index: 1, answer: 'morning', value: 'mornin' },
    { index: 2, answer: '1,000', value: '1000' }, { index: 2, answer: 'station', value: '' },
    { index: 2, answer: 'train', value: 'trian' }
  ]), { correct: 4, total: 7, percent: 57, results: [true, true, true, false, true, false, false], wrongSegments: [1, 2] });
});
