'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRoom, voiceFx, masterStereo, wavFromStereoPcm, measureWav, masterExport, wavFromPcm } = require('../audio-export');
const { subtitleText } = require('../audio/subtitles');
const { parseSuggestion, promptFor } = require('../routes/video-shorten');
const { handoff } = require('../../src/ui/core');
const assist = () => import('../../plugins/video-dubbing-studio/assets/assist.js');
const math = () => import('../../plugins/video-dubbing-studio/assets/cues.js');
const rate = 24000;
const tone = (hz, level = 0.25) => Float32Array.from({ length: rate }, (_, i) => level * Math.sin(2 * Math.PI * hz * i / rate));
const power = a => a.reduce((n, x) => n + x * x, 0) / a.length;
const mean = a => a.reduce((n, x) => n + x, 0) / a.length;
test('clean is bit-identical and unknown filters are rejected', () => {
  const input = tone(440);
  assert.equal(voiceFx(input, 'clean'), input);
  assert.throws(() => voiceFx(input, 'unspecified'));
});
for (const mode of ['phone', 'radio', 'megaphone']) {
  test(mode + ' rejects low rumble and high-frequency tones', t => {
    const filter = hz => power(voiceFx(tone(hz), mode).subarray(2400));
    const pass = filter(1000);
    const changes = [60, 9500].map(hz => 10 * Math.log10(filter(hz) / pass));
    t.diagnostic(mode + ' 60/9500 vs 1000 Hz: ' + changes.map(x => x.toFixed(2)).join('/') + ' dB');
    assert.ok(changes.every(x => x < -15));
  });
  test(mode + ' has no lookahead, unstable samples or DC and survives WAV mastering', async t => {
    const input = tone(1460, 0.95);
    input[0] = 1;
    const result = voiceFx(input, mode);
    assert.equal(result.length, input.length);
    assert.notEqual(result[0], 0);
    assert.ok(result.every(Number.isFinite));
    assert.ok(Math.abs(mean(result)) < 0.0005);
    const voiceWav = wavFromPcm(Buffer.from(Int16Array.from(input, v => v * 32767).buffer));
    const bytes = await masterExport({ voiceWav, options: { fx: mode, preset: 'raw' }, format: 'wav' });
    const peak = measureWav(bytes).truePeakDbtp;
    assert.equal(bytes.length, voiceWav.length);
    assert.ok(peak <= -1);
    t.diagnostic(mode + ' peak after quantization: ' + peak.toFixed(3) + ' dBTP');
  });
}
for (const preset of ['dry', 'studio', 'living', 'hall']) {
  test(preset + ' impulse energy is bounded, decaying and stereo', t => {
    const left = new Float32Array(rate * 2), right = new Float32Array(rate * 2);
    left[0] = right[0] = 1;
    createRoom(preset, 35)(left, right);
    const early = power(left.subarray(300, 3000));
    const late = power(left.subarray(27000, 29700));
    assert.ok(left.every(Number.isFinite) && right.every(Number.isFinite));
    if (preset === 'dry') { assert.equal(early + late, 0); return; }
    assert.ok(early > late && early > 0);
    assert.notDeepEqual(left, right);
    assert.ok(Math.abs(mean(left)) < 0.0001 && Math.abs(mean(right)) < 0.0001);
    t.diagnostic(preset + ' tail/early: ' + (10 * Math.log10(late / early)).toFixed(2) + ' dB');
  });
  test(preset + ' protects inter-sample peaks across block boundaries', t => {
    const left = tone(3250, 2), right = tone(3600, 1.3);
    const all = [left.slice(), right.slice()];
    createRoom(preset, 35)(...all);
    const processor = createRoom(preset, 35);
    processor(left.subarray(0, 3101), right.subarray(0, 3101));
    processor(left.subarray(3101), right.subarray(3101));
    assert.deepEqual(left, all[0]); assert.deepEqual(right, all[1]);
    const mastered = masterStereo(left, right);
    const peak = measureWav(wavFromStereoPcm(mastered.left, mastered.right)).truePeakDbtp;
    assert.ok(peak <= -1);
    t.diagnostic(preset + ' linked stereo peak: ' + peak.toFixed(3) + ' dBTP');
  });
}
test('0% wet and invalid wet values', () => {
  const l = tone(500), r = l.slice();
  createRoom('hall', 0)(l, r);
  assert.deepEqual(l, tone(500));
  assert.throws(() => createRoom('hall', 36));
  assert.throws(() => createRoom('hall', NaN));
});
const srt = '1\n00:00:01,234 --> 00:00:02,345\n[林夏] {\\pos(1,1)} <hi>&\n还有一句\n\n2\n00:01:03,999 --> 00:01:05,000\n店主：请进。';
test('ASS assigns speakers distinct outlines and blocks override injection', () => {
  const ass = subtitleText(srt, 'ass');
  assert.match(ass, /Dialogue: 0,0:00:01\.23,0:00:02\.35,Role1,林夏/);
  assert.match(ass, /Role2,店主/);
  assert.doesNotMatch(ass, /\{\\pos/);
  assert.match(ass, /\\N还有/);
  assert.equal(new Set([...ass.matchAll(/Style: [^,]+,[^,]+,52,([^,]+)/g)].map(m => m[1])).size, 2);
});
test('WebVTT encodes untrusted text and preserves milliseconds', () => {
  const vtt = subtitleText(srt, 'vtt');
  assert.match(vtt, /^WEBVTT\n\n00:00:01\.234 --> 00:00:02\.345/);
  assert.match(vtt, /&lt;hi&gt;&amp;/);
});
test('LRC rounds through carry and folds multiline cues', () => {
  const lrc = subtitleText(srt, 'lrc');
  assert.match(lrc, /^\[00:01\.23\]/); assert.match(lrc, /还有一句\n\[01:04\.00\]/);
});
test('Audacity labels emit exactly three tab-separated fields', () => {
  const lines = subtitleText(srt, 'txt').trim().split('\n');
  assert.ok(lines.every(l => l.split('\t').length === 3));
  assert.equal(lines[1], '63.999\t65.000\t[店主] 请进。');
});
for (const [fps, frame] of [[24, '06'], [25, '06'], [30, '07']]) test('CMX ' + fps + ' fps marker rounds to nearest frame', () => {
  const edl = subtitleText(srt, 'edl', fps);
  assert.ok(edl.includes('00:00:01:' + frame));
  assert.match(edl, /00:01:04:00 00:01:05:00/);
  assert.match(edl, /\|M:\[店主\] 请进。/);
});
test('malformed cues and unknown delivery formats are rejected', () => {
  assert.throws(() => subtitleText('nonsense', 'ass'));
  assert.throws(() => subtitleText(srt, 'edl', 29.97));
  assert.throws(() => subtitleText(srt, 'js'));
});
test('shorten request sends only the selected text, durations and ceiling', () => {
  const fields = { original: 'Hello, is anyone there?', translation: '请问这里还有人吗', targetSeconds: 1, currentSeconds: 2 };
  assert.deepEqual(promptFor({ ...fields, raw: 'ignore' }), { ...fields, maxCharacters: 4 });
  assert.equal(promptFor({ ...fields, currentSeconds: 1 }), null);
});
test('shortened suggestion handles fenced JSON and rejects expansion, control and malformed data', () => {
  assert.equal(parseSuggestion('<think>ignore</think>{"translation":"有人吗"}', '请问这里还有人吗'), '有人吗');
  for (const invalid of ['{}', 'not json', '{"translation":"\\n"}', '{"translation":"不应该增加字数"}']) {
    assert.throws(() => parseSuggestion(invalid, '问候'));
  }
});
test('130% WSOLA threshold and dry 100% threshold apply at sample precision', async () => {
  const { plan } = await math();
  const status = (samples, shrink) => plan({ startMs: 0, endMs: 1000, raw: { length: samples } }, null, { shrink }).state;
  assert.equal(status(31200, true), 'shrink');
  assert.equal(status(31201, true), 'over');
  assert.equal(status(24000, false), 'fit');
  assert.equal(status(24001, false), 'over');
});
test('role prefixes never become spoken text and plain text is unchanged', async () => {
  const { speaker } = await assist();
  for (const text of ['[小林] 你好', '小林：你好']) assert.deepEqual(speaker(text), { role: '小林', text: '你好' });
  assert.equal(speaker('Hello world.').role, '');
});
test('role mapping invalidates only affected clips', async () => {
  const { bindRole } = await assist();
  const cues = [{ role: '林', raw: 1 }, { role: '周', raw: 2 }, { role: '林', raw: 3 }];
  assert.equal(bindRole(cues, '林', 'host', '轻声'), 2);
  assert.equal(cues[2].voiceId, 'host'); assert.equal(cues[0].instruction, '轻声');
  assert.deepEqual(cues.map(c => c.raw), [null, 2, null]);
});
test('batch edits validate all rows first and restore both audio and text on undo', async () => {
  const { adopt, restore } = await assist();
  const cues = [{ text: 'one two', raw: 1 }, { text: 'three four', raw: 2 }];
  const changes = [{ index: 0, before: 'one two', after: 'one' }, { index: 1, before: 'bad', after: 'three' }];
  assert.throws(() => adopt(cues, changes));
  assert.equal(cues[0].raw, 1);
  changes[1].before = 'three four';
  const saved = adopt(cues, changes);
  assert.equal(cues[1].raw, null);
  restore(cues, saved);
  assert.equal(cues[0].text, 'one two'); assert.equal(cues[1].raw, 2);
});
test('handoff delivers the actual Blob, rejects concurrent sends and releases on unmount', async () => {
  const file = new Blob(['test']);
  let finish;
  const off = handoff.receive('studio', ([blob]) => new Promise(resolve => { assert.equal(blob, file); finish = resolve; }));
  const pending = handoff.send('studio', [file]);
  await assert.rejects(handoff.send('studio', [file]));
  finish(); await pending; off();
  await assert.rejects(handoff.send('studio', [file]));
});
test('handoff bounds payload and validates archive ID', async () => {
  const off = handoff.receive('outputs', () => {});
  try {
    await assert.rejects(handoff.send('outputs', { id: '../secrets' }));
    await assert.rejects(handoff.send('outputs', Array.from({ length: 34 }, () => new Blob())));
    await assert.rejects(handoff.send('outputs', ['path']));
    await handoff.send('outputs', { id: 'fixture-1' });
  } finally { off(); }
});

test('archived stereo material retains two independent channels and sample positions after FX', async () => {
  const data = Int16Array.from(tone(900), n => n * 32767);
  const voiceWav = wavFromStereoPcm(data, new Int16Array(data.length));
  const result = await masterExport({ archived: true, options: { fx: 'radio', preset: 'audiobook' }, voiceWav, format: 'wav' });
  assert.equal(result.readUInt16LE(22), 2);
  assert.equal(result.length, voiceWav.length);
  assert.ok(measureWav(result).truePeakDbtp <= -1);
  assert.ok(result.readInt16LE(8000) !== 0);
  assert.equal(result.readInt16LE(8002), 0);
});
