'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { crc32 } = require('node:zlib');
const { buildStemsZip, masterExport, wavFromPcm } = require('../audio-export');
const { wavHeader } = require('../../src/ui/longform');
const audio = require('../../src/ui/audio');

const srt = '1\r\n00:00:00,000 --> 00:00:00,001\r\n旁白：雨停了。\r\n';
const clips = [
  { speakerId: 'narrator', start: 0, chunks: [Buffer.from([1, 2]), Buffer.from([0, 3, 4]).subarray(1)] },
  { speakerId: 'guest', speakerName: '夏/雨', start: 2, chunks: [Buffer.from([5, 6, 7, 8])] },
  { speakerId: 'narrator', start: 4, chunks: [Buffer.from([9, 10])] }
];

function directZip(entries, join) {
  const result = audio.buildZip(entries, join);
  assert.ok(Buffer.isBuffer(result), 'Node exports must not create a staging ZIP Blob');
  return result;
}

async function compareWithBrowser(bytes, expected) {
  const blob = audio.buildZip(expected);
  assert.equal(blob.type, 'application/zip');
  const archive = await blob.arrayBuffer();
  assert.deepEqual(bytes, Buffer.from(archive));
  const entries = await audio.zipEntries(archive);
  assert.deepEqual(entries.map(entry => entry.name), expected.map(file => file.name));
  let pos = 0;
  for (const [i, entry] of entries.entries()) {
    assert.equal(entry.method, 0);
    assert.equal(bytes.readUInt32LE(pos + 14), crc32(expected[i].data));
    assert.deepEqual(Buffer.from(await audio.readEntry(archive, entry)), expected[i].data);
    pos = entry.dataStart + entry.csize;
  }
}

test('role ZIP directly emits a Buffer and preserves name order, gaps, clip offsets, CRC and SRT', async () => {
  const bytes = await buildStemsZip(clips, 5, srt, wavHeader, directZip);
  await compareWithBrowser(bytes, [
    { name: '01-旁白.wav', data: wavFromPcm(Buffer.from([1, 2, 3, 4, 0, 0, 0, 0, 9, 10])) },
    { name: '02-夏_雨.wav', data: wavFromPcm(Buffer.from([0, 0, 0, 0, 5, 6, 7, 8, 0, 0])) },
    { name: 'chapter.srt', data: Buffer.from(srt) }
  ]);
});

test('master ZIP uses the same direct path without changing WAV or subtitle bytes', async () => {
  const voiceWav = wavFromPcm(Buffer.from([0, 0, 23, 42, 128, 255]));
  const bytes = await masterExport({
    voiceWav, options: { preset: 'raw' }, format: 'zip', srt, zip: { buildZip: directZip }
  });
  await compareWithBrowser(bytes, [
    { name: '00-master.wav', data: voiceWav },
    { name: 'chapter.srt', data: Buffer.from(srt) },
    { name: '01-voice.wav', data: voiceWav }
  ]);
});

test('legacy Blob builders still work and archive failures propagate', async () => {
  const legacy = entries => audio.buildZip(entries);
  const fallback = await buildStemsZip(clips, 5, '', wavHeader, legacy);
  assert.deepEqual(fallback, await buildStemsZip(clips, 5, '', wavHeader, audio.buildZip));
  await assert.rejects(buildStemsZip(clips, 5, '', wavHeader, () => { throw new Error('fixture'); }), /fixture/);
});

test('128 MiB stem limit includes headers and accepts exactly the limit (metadata only)', async () => {
  const samples = (128 * 1024 * 1024 / 2 - 44) / 2; // Two distinct speakers.
  const reachedHeader = new Error('stop before track allocation');
  const stop = () => { throw reachedHeader; };
  await assert.rejects(buildStemsZip(clips, samples, '', stop, stop), error => error === reachedHeader);
  await assert.rejects(buildStemsZip(clips, samples + 1, '', stop, stop), { status: 413 });
});

test('a zero-sample role keeps its WAV header and omits an absent SRT', async () => {
  const bytes = await buildStemsZip([{ start: 0, chunks: [] }], 0, '', wavHeader, directZip);
  await compareWithBrowser(bytes, [{ name: '01-旁白.wav', data: wavFromPcm(Buffer.alloc(0)) }]);
});

test('empty ZIP and empty UTF-8 members keep valid central records and byte offsets', async () => {
  const empty = audio.buildZip([], parts => Buffer.concat(parts));
  assert.equal(empty.length, 22);
  assert.equal(empty.readUInt32LE(0), 0x06054b50);
  await compareWithBrowser(empty, []);
  const entries = [
    { name: '01-星河🎙.wav', data: Buffer.alloc(0) },
    { name: '02-山雨.wav', data: Buffer.from([11, 22, 33, 44]).subarray(1, 3) },
    { name: 'chapter.srt', data: Buffer.alloc(0) }
  ];
  const bytes = audio.buildZip(entries, parts => Buffer.concat(parts));
  await compareWithBrowser(bytes, entries);
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt16LE(end + 10), entries.length);
  let central = bytes.readUInt32LE(end + 16), local = 0;
  for (const { name, data } of entries) {
    const n = Buffer.byteLength(name);
    assert.equal(bytes.readUInt32LE(central), 0x02014b50);
    assert.equal(bytes.readUInt16LE(central + 8), 0x0800);
    assert.equal(bytes.readUInt16LE(central + 28), n);
    assert.equal(bytes.readUInt32LE(central + 42), local);
    assert.equal(bytes.readUInt32LE(central + 16), crc32(data));
    central += 46 + n;
    local += 30 + n + data.length;
  }
  assert.equal(central, end);
  assert.equal(local, bytes.readUInt32LE(end + 16));
});

test('ZIP32 checks actual UTF-8 name bytes and entry count before touching payloads', async () => {
  const limit = '音'.repeat(21845);
  const valid = audio.buildZip([{ name: limit, data: new Uint8Array(0) }]);
  const [entry] = await audio.zipEntries(await valid.arrayBuffer());
  assert.equal(entry.name, limit);
  const unused = () => assert.fail('metadata should fail before accessing content');
  assert.throws(() => audio.buildZip([{ name: limit + 'a', get data() { unused(); } }], unused),
    { name: 'RangeError', message: /文件名/ });
  assert.throws(() => audio.buildZip({ length: 65536, get 0() { unused(); } }, unused),
    { name: 'RangeError', message: /文件数/ });
});
