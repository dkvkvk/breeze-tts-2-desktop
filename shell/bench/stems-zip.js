'use strict';

// See shell/bench/stems-zip.md. One fresh Node process per measured export.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { buildStemsZip } = require('../audio-export');
const { sampleRate, srt, wavHeader } = require('../../src/ui/longform');
const { timeline } = require('../../src/ui/chapter');
const { buildZip } = require('../../src/ui/audio');

function fixture(long) {
  const speakers = long ? ['旁白', '林夏', '安娜·李'] : Array.from({ length: 10 }, (_, i) => '角色' + i);
  const count = long ? 60 : 10;
  const clips = new Map();
  const pieces = Array.from({ length: count }, (_, i) => {
    const speaker = i % speakers.length;
    const samples = sampleRate * (long ? (i === count - 1 ? 7 : 6.75) : 12);
    const pcm = Buffer.alloc(samples * 2);
    for (let j = 0; j < samples; j++) pcm.writeInt16LE((j % (120 + i) - 60) * 200, j * 2);
    clips.set(i, { samples, chunks: [pcm.subarray(0, 2048), pcm.subarray(2048)] });
    return { key: i, speakerId: 'role' + speaker, speakerName: speakers[speaker], text: '第' + (i + 1) + '段。' };
  });
  const time = timeline(pieces, clips, long ? 250 : 0, long);
  return { ...time, speakers: speakers.length, subtitles: srt(time.completed) };
}

async function measure(mode, long, emit) {
  const { completed, samples, speakers, subtitles } = fixture(long);
  // Omitting joinParts exercises the old Blob-to-Buffer path in the same checkout.
  const writer = (entries, join) => {
    const archive = buildZip(entries, mode === 'blob' ? undefined : join);
    assert.equal(Buffer.isBuffer(archive), mode === 'direct', 'unexpected ZIP assembly path');
    return archive;
  };
  const initialPeakKiB = process.resourceUsage().maxRSS;
  const start = performance.now();
  const bytes = await buildStemsZip(completed, samples, subtitles, wavHeader, writer);
  const elapsedMs = performance.now() - start;
  const peakKiB = process.resourceUsage().maxRSS;
  assert.ok(Buffer.isBuffer(bytes));
  if (emit) {
    if (process.stdout.isTTY) throw new Error('Redirect binary ZIP output to a file.');
    process.stdout.write(bytes);
    return;
  }
  console.log(JSON.stringify({
    node: process.version, platform: process.platform, mode, speakers, seconds: samples / sampleRate,
    initialPeakKiB, peakKiB, elapsedMs, zipBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')
  }));
}

function compare(long) {
  const measurements = [];
  for (let round = 0; round < 6; round++) {
    for (const mode of round % 2 ? ['direct', 'blob'] : ['blob', 'direct']) {
      const args = [__filename, '--' + mode, ...(long ? ['--long'] : [])];
      const sample = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8', timeout: 60000 }));
      if (measurements.length) {
        assert.equal(sample.sha256, measurements[0].sha256);
        assert.equal(sample.zipBytes, measurements[0].zipBytes);
      }
      measurements.push({ round: round + 1, ...sample });
    }
  }
  function median(mode, key) {
    const values = measurements.filter(row => row.mode === mode).map(row => row[key]).sort((a, b) => a - b);
    const middle = values.length / 2;
    return (values[middle - 1] + values[middle]) / 2;
  }
  const summary = ['blob', 'direct'].map(mode => ({
    mode, medianPeakMiB: median(mode, 'peakKiB') / 1024, medianMs: median(mode, 'elapsedMs')
  }));
  console.log(JSON.stringify({ summary, measurements }, null, 2));
}

const args = process.argv.slice(2);
if (args.includes('--compare')) compare(args.includes('--long'));
else measure(args.includes('--blob') ? 'blob' : 'direct', args.includes('--long'), args.includes('--emit'))
  .catch(error => { console.error(error); process.exitCode = 1; });
