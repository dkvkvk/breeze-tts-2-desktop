'use strict';

// 24 kHz mono PCM16. Two 20 ms halves overlap with complementary Hann
// weights. The input clock follows absolute output time, not the previous
// match, so repeatedly picking a pitch-period neighbour cannot drift.
const HOP = 480;
const SEARCH = 288; // ±12 ms covers one period of an 84 Hz voice.
const fade = Float64Array.from({ length: HOP }, (_, i) =>
  0.5 - 0.5 * Math.cos(Math.PI * i / (HOP - 1)));

function bestMatch(source, output, pos, expected, previous, available) {
  const lo = Math.max(previous + 1, expected - SEARCH);
  const hi = Math.min(available, expected + SEARCH);
  const center = Math.max(lo, Math.min(hi, expected));
  if (hi <= lo) return hi;
  let refPower = 0;
  for (let j = 0; j < HOP; j++) refPower += output[pos + j] ** 2;
  if (refPower === 0) return center;
  let best = center;
  let bestScore = -Infinity;
  // Normalized correlation is invariant to level. Slide the candidate's
  // power rather than recomputing it at every lag.
  let energy = 0;
  for (let j = 0; j < HOP; j++) energy += source[lo + j] ** 2;
  for (let at = lo; at <= hi; at++) {
    if (at !== lo) energy += source[at + HOP - 1] ** 2 - source[at - 1] ** 2;
    if (!energy) continue;
    let dot = 0;
    for (let j = 0; j < HOP; j++) dot += output[pos + j] * source[at + j];
    const score = dot / Math.sqrt(energy * refPower) - 0.002 * ((at - center) / SEARCH) ** 2;
    if (score > bestScore) { bestScore = score; best = at; }
  }
  return best;
}

function timeStretchPcm(pcm16, rate) {
  if (!(pcm16 instanceof Int16Array)) throw new TypeError('WSOLA 需要单声道 Int16Array。');
  if (!Number.isFinite(rate) || rate < 0.8 || rate > 1.35) {
    throw new RangeError('WSOLA 变速倍率须在 0.80–1.35 之间。');
  }
  if (pcm16.length < 3600 || Math.abs(rate - 1) < 0.02) return pcm16;
  const size = Math.round(pcm16.length / rate);
  const output = new Int16Array(size);
  output.set(pcm16.subarray(0, 2 * HOP));
  let previous = 0;
  for (let pos = HOP; pos + HOP < size; pos += HOP) {
    const length = Math.min(2 * HOP, size - pos);
    const expected = Math.round(pos * rate);
    const at = bestMatch(pcm16, output, pos, expected, previous, pcm16.length - length);
    for (let j = 0; j < HOP; j++) {
      const old = output[pos + j];
      // A convex crossfade cannot introduce clipping or overflow.
      output[pos + j] = Math.round(old + (pcm16[at + j] - old) * fade[j]);
    }
    output.set(pcm16.subarray(at + HOP, at + length), pos + HOP);
    previous = at;
  }
  // The final match may end inside a cycle. Ease to silence for a clean
  // boundary when concatenating with the next subtitle's leading silence.
  const tail = 72; // 3 ms
  for (let j = 0; j < tail; j++) {
    const index = size - 1 - j;
    output[index] = Math.round(output[index] * (0.5 - 0.5 * Math.cos(Math.PI * j / (tail - 1))));
  }
  return output;
}

module.exports = { timeStretchPcm };
