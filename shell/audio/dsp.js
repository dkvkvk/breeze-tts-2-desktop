'use strict';

const SAMPLE_RATE = 24000;
const TARGETS = { audiobook: -18, podcast: -16 };
const amplitude = db => 10 ** (db / 20);
const db = value => 20 * Math.log10(value);

function biquad(b0, b1, b2, a1, a2) {
  let z1 = 0;
  let z2 = 0;
  return input => {
    const output = b0 * input + z1;
    z1 = b1 * input - a1 * output + z2;
    z2 = b2 * input - a2 * output;
    return output;
  };
}

function highPass(freq, q, normalize = true) {
  const k = Math.tan(Math.PI * freq / SAMPLE_RATE);
  const a0 = 1 + k / q + k * k;
  const b = normalize ? 1 / a0 : 1;
  return biquad(b, -2 * b, b, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0);
}

function sibilanceBand() {
  // Pre-warp both band edges before the bilinear transform. The sidechain
  // is a peak-normalized band-pass: only its band-limited signal is removed.
  const low = Math.tan(Math.PI * 6200 / SAMPLE_RATE);
  const high = Math.tan(Math.PI * 8800 / SAMPLE_RATE);
  const center = Math.sqrt(low * high);
  const bandwidth = high - low;
  const a0 = 1 + bandwidth + center * center;
  return biquad(bandwidth / a0, 0, -bandwidth / a0,
    2 * (center * center - 1) / a0, (1 - bandwidth + center * center) / a0);
}

function deEssGain() {
  const attack = 1 - Math.exp(-1 / (SAMPLE_RATE * 0.002));
  const release = 1 - Math.exp(-1 / (SAMPLE_RATE * 0.035));
  const threshold = amplitude(-27);
  const floor = amplitude(-6);
  let envelope = 0;
  return level => {
    envelope += (level - envelope) * (level > envelope ? attack : release);
    // 2:1 soft reduction, capped at 6 dB in the sibilant band.
    return envelope <= threshold ? 1 : Math.max(floor, Math.sqrt(threshold / envelope));
  };
}

function deEsserFilter() {
  const bandPass = sibilanceBand();
  const gain = deEssGain();
  return sample => {
    const band = bandPass(sample);
    return sample + band * (gain(Math.abs(band)) - 1);
  };
}

function peaking(freq, amount, q) {
  const w = 2 * Math.PI * freq / SAMPLE_RATE;
  const alpha = Math.sin(w) / (2 * q);
  const a = 10 ** (amount / 40);
  const a0 = 1 + alpha / a;
  const a1 = -2 * Math.cos(w) / a0;
  return biquad((1 + alpha * a) / a0, a1, (1 - alpha * a) / a0, a1, (1 - alpha / a) / a0);
}

function highShelf(freq, amount) {
  const w = 2 * Math.PI * freq / SAMPLE_RATE;
  const c = Math.cos(w);
  const a = 10 ** (amount / 40);
  const p = a + 1;
  const m = a - 1;
  const slope = Math.sin(w) * Math.sqrt(2 * a);
  const den = p - m * c + slope;
  return biquad(a * (p + m * c + slope) / den, -2 * a * (m + p * c) / den,
    a * (p + m * c - slope) / den, 2 * (m - p * c) / den, (p - m * c - slope) / den);
}

function toneFilter(tone) {
  if (tone === 'warm') {
    const near = peaking(180, 1.6, 0.8);
    const soft = highShelf(6300, -1.5);
    return value => soft(near(value));
  }
  if (tone === 'clear') return peaking(2800, 2.0, 0.85);
  return null;
}

function kWeighting() {
  // ITU-R BS.1770 K weighting adapted to 24 kHz; each channel has its own state.
  const k = Math.tan(Math.PI * 1681.974450955533 / SAMPLE_RATE);
  const q = 0.7071752369554196;
  const vh = amplitude(3.999843853973347);
  const vb = vh ** 0.4996667741545416;
  const a0 = 1 + k / q + k * k;
  const shelf = biquad((vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0,
    (vh - vb * k / q + k * k) / a0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0);
  const rlb = highPass(38.13547087602444, 0.5003270373238773, false);
  return sample => rlb(shelf(sample));
}

function measureLoudness(samples, right) {
  if (right && samples.length !== right.length) throw new RangeError('左右声道长度不一致。');
  const kLeft = kWeighting();
  const kRight = right && kWeighting();
  const step = SAMPLE_RATE / 10;
  const blocks = [];
  const recent = new Float64Array(4);
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const weighted = kLeft(samples[i]);
    sum += weighted * weighted;
    // Gate the sum of channel energies (not a downmix or a mean of dB).
    if (kRight) {
      const other = kRight(right[i]);
      sum += other * other;
    }
    if ((i + 1) % step === 0) {
      const hop = (i + 1) / step - 1;
      recent[hop % 4] = sum;
      if (hop >= 3) blocks.push((recent[0] + recent[1] + recent[2] + recent[3]) / (4 * step));
      sum = 0;
    }
  }
  if (!blocks.length && samples.length) {
    blocks.push((sum + recent[0] + recent[1] + recent[2]) / samples.length);
  }
  const absolute = blocks.filter(power => power > 10 ** ((-70 + 0.691) / 10));
  if (!absolute.length) return -Infinity;
  const mean = values => values.reduce((total, value) => total + value, 0) / values.length;
  const relative = mean(absolute) / 10;
  return -0.691 + 10 * Math.log10(mean(absolute.filter(power => power >= relative)));
}

function interpolationPhases(factor, radius) {
  return Array.from({ length: factor - 1 }, (_, index) => {
    const taps = Float64Array.from({ length: 2 * radius }, (_, tap) => {
      const x = (index + 1) / factor - (tap - radius + 1);
      return Math.sin(Math.PI * x) / (Math.PI * x) * (0.5 + 0.5 * Math.cos(Math.PI * x / radius));
    });
    const sum = taps.reduce((total, tap) => total + tap, 0);
    return taps.map(tap => tap / sum);
  });
}

const limiterPhases = interpolationPhases(4, 6);
const verificationRadius = 32;
const verificationPhases = interpolationPhases(8, verificationRadius);
const verificationGainBound = Math.max(...verificationPhases.map(
  phase => phase.reduce((sum, tap) => sum + Math.abs(tap), 0)));

function peakAt(samples, i, phases, left) {
  let peak = Math.abs(samples[i]);
  const start = i - left;
  const interior = start >= 0 && start + phases[0].length <= samples.length;
  for (const phase of phases) {
    let value = 0;
    if (interior) {
      for (let j = 0; j < phase.length; j++) value += samples[start + j] * phase[j];
    } else {
      for (let j = 0; j < phase.length; j++) value += (samples[start + j] || 0) * phase[j];
    }
    peak = Math.max(peak, Math.abs(value));
  }
  return peak;
}

function truePeak(samples, right) {
  if (right) {
    if (samples.length !== right.length) throw new RangeError('左右声道长度不一致。');
    return Math.max(truePeak(samples), truePeak(right));
  }
  let peak = 0;
  for (let start = 0; start < samples.length; start += 128) {
    const end = Math.min(start + 128, samples.length);
    let local = 0;
    for (let i = Math.max(0, start - verificationRadius + 1); i < Math.min(end + verificationRadius, samples.length); i++) {
      local = Math.max(local, Math.abs(samples[i]));
    }
    // The sum of absolute taps bounds every interpolated value in this block.
    if (local * verificationGainBound <= peak) continue;
    for (let i = start; i < end; i++) peak = Math.max(peak, peakAt(samples, i, verificationPhases, verificationRadius - 1));
  }
  return db(peak);
}

function limit(samples, musicTrack, right) {
  // Leave room for maxima between interpolation phases and PCM rounding.
  const ceiling = -1.25;
  const knee = 2;
  const lookahead = Math.round(SAMPLE_RATE * 0.005);
  const recovery = Math.exp(-1 / (SAMPLE_RATE * 0.08));
  const ring = lookahead + 2;
  const indexes = new Int32Array(ring);
  const levels = new Float32Array(ring);
  let head = 0;
  let tail = 0;
  let gainDb = 0;
  let scanned = 0;
  for (let i = 0; i < samples.length; i++) {
    if (head !== tail && indexes[head % ring] < i) head++;
    for (; scanned < Math.min(samples.length, i + lookahead + 1); scanned++) {
      let peak = peakAt(samples, scanned, limiterPhases, 5);
      if (right) peak = Math.max(peak, peakAt(right, scanned, limiterPhases, 5));
      while (tail > head && levels[(tail - 1) % ring] <= peak) tail--;
      indexes[tail % ring] = scanned;
      levels[tail % ring] = peak;
      tail++;
    }
    const over = db(levels[head % ring]) - ceiling;
    const reduction = over >= knee / 2 ? over : over <= -knee / 2 ? 0 : (over + knee / 2) ** 2 / (2 * knee);
    gainDb = Math.min(-reduction, gainDb * recovery);
    const gain = amplitude(gainDb);
    samples[i] *= gain;
    if (right) right[i] *= gain;
    if (musicTrack) musicTrack[i] *= gain;
  }
  const truePeakDbtp = truePeak(samples, right);
  const excess = truePeakDbtp - ceiling;
  if (excess > 0) {
    const gain = amplitude(-excess);
    for (let i = 0; i < samples.length; i++) {
      samples[i] *= gain;
      if (right) right[i] *= gain;
      if (musicTrack) musicTrack[i] *= gain;
    }
  }
  return Math.min(truePeakDbtp, ceiling);
}

function bounded(value, fallback, min, max) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function equalPowerPan(pan) {
  const angle = (bounded(pan, 0, -1, 1) + 1) * Math.PI / 4;
  return [angle === Math.PI / 2 ? 0 : Math.cos(angle), Math.sin(angle)];
}

function checkStereoPcm(left, right) {
  if (!(left instanceof Int16Array) || !(right instanceof Int16Array)) {
    throw new TypeError('左右声道需要 Int16Array。');
  }
  if (!left.length || left.length !== right.length || left.length > (0xffffffff - 36) / 4) {
    throw new RangeError('左右声道须非空、等长，且不超过 WAV 容量限制。');
  }
}

// Float input is nominally ±1, with headroom for summed, unquantized tracks.
// Linked sidechains preserve the stereo image, even when one channel peaks.
function masterStereo(left, right, options = {}) {
  const isFloat = value => value instanceof Float32Array || value instanceof Float64Array;
  if (!isFloat(left) || !isFloat(right) || !left.length || left.length !== right.length) {
    throw new TypeError('立体声母带需要两个等长、非空的浮点声道。');
  }
  const l = new Float32Array(left);
  const r = new Float32Array(right);
  const target = Object.hasOwn(TARGETS, options.preset) ? TARGETS[options.preset] : undefined;
  const hpL = target !== undefined && highPass(80, Math.SQRT1_2);
  const hpR = target !== undefined && highPass(80, Math.SQRT1_2);
  const gain = (options.deEsser === true || options.deEss === true) && deEssGain();
  const bandL = gain && sibilanceBand();
  const bandR = gain && sibilanceBand();
  for (let i = 0; i < l.length; i++) {
    if (!Number.isFinite(l[i]) || !Number.isFinite(r[i])) throw new RangeError('声道包含非有限数值。');
    if (hpL) {
      l[i] = hpL(l[i]);
      r[i] = hpR(r[i]);
    }
    if (gain) {
      const a = bandL(l[i]);
      const b = bandR(r[i]);
      const reduction = gain(Math.max(Math.abs(a), Math.abs(b))) - 1;
      l[i] += a * reduction;
      r[i] += b * reduction;
    }
  }
  if (target !== undefined) {
    const scale = amplitude(bounded(target - measureLoudness(l, r), 0, -48, 24));
    for (let i = 0; i < l.length; i++) {
      l[i] *= scale;
      r[i] *= scale;
    }
  }
  const peak = limit(l, null, r);
  const loudness = measureLoudness(l, r);
  const quantize = v => Math.max(-32768, Math.min(32767, Math.round(v * 32768)));
  return {
    left: Int16Array.from(l, quantize), right: Int16Array.from(r, quantize),
    measuredLufs: Number.isFinite(loudness) ? loudness : null,
    truePeakDbtp: Number.isFinite(peak) ? peak : null
  };
}

function mixMaster(voice, music, options = {}, keepMusic = false, report, stereoStage = false) {
  const hasMusic = Boolean(music?.length);
  const leading = hasMusic ? Math.round(bounded(options.introSec, 0, 0, 15) * SAMPLE_RATE) : 0;
  const mix = new Float32Array(leading + voice.length);
  const target = Object.hasOwn(TARGETS, options.preset) ? TARGETS[options.preset] : undefined;
  const highpass = target !== undefined || options.tone === 'clear' ? highPass(80, Math.SQRT1_2) : null;
  const deEss = options.deEsser === true ? deEsserFilter() : null;
  const eq = toneFilter(options.tone);
  let gate = 1;
  for (let i = 0; i < voice.length; i++) {
    let value = highpass ? highpass(voice[i]) : voice[i];
    if (deEss) value = deEss(value);
    if (eq) value = eq(value);
    if (options.roomGate && target !== undefined) {
      const open = Math.abs(value) > amplitude(-49) ? 1 : 0.25;
      gate += (open - gate) * (open > gate ? 0.005 : 0.00013);
    }
    mix[leading + i] = value * gate;
  }
  report?.(3);
  if (target !== undefined) {
    const measured = measureLoudness(mix);
    if (Number.isFinite(measured)) {
      const gain = amplitude(bounded(target - measured, 0, -48, 24));
      for (let i = leading; i < mix.length; i++) mix[i] *= gain;
    }
  }
  report?.(4);
  const musicTrack = hasMusic && keepMusic ? new Float32Array(mix.length) : null;
  if (hasMusic) {
    const level = amplitude(bounded(options.musicDb, -18, -42, 0));
    const duck = amplitude(bounded(options.duckDb, -12, -36, 0));
    const fade = Math.round(bounded(options.fadeSec, 2, 0, 15) * SAMPLE_RATE);
    const attack = 1 - Math.exp(-1000 / (SAMPLE_RATE * bounded(options.attackMs, 35, 5, 1000)));
    const release = 1 - Math.exp(-1000 / (SAMPLE_RATE * bounded(options.releaseMs, 330, 30, 5000)));
    const threshold = amplitude(-42);
    let envelope = 0;
    for (let i = 0; i < mix.length; i++) {
      const detector = Math.min(1, Math.abs(mix[i]) / threshold);
      envelope += (detector - envelope) * (detector > envelope ? attack : release);
      const fadeGain = fade ? Math.min(1, (mix.length - i - 1) / fade) : 1;
      // Crossfade the wrap to avoid discontinuities in short music loops.
      const crossfade = Math.min(Math.round(SAMPLE_RATE * 0.03), Math.floor(music.length / 4));
      const period = music.length - crossfade;
      const pos = i < music.length ? i : crossfade + (i - music.length) % period;
      let source = music[pos];
      if (crossfade && pos >= period) {
        const balance = (pos - period + 1) / crossfade;
        source += (music[pos - period] - source) * balance;
      }
      const sample = source * level * (1 - envelope * (1 - duck)) * fadeGain;
      if (musicTrack) musicTrack[i] = sample;
      mix[i] += sample;
    }
  }
  report?.(5);
  if (stereoStage) return { mix, leading };
  const limitedPeak = target !== undefined || hasMusic || deEss || eq || (options.fx && options.fx !== 'clean') ? limit(mix, musicTrack) : undefined;
  return { mix, musicTrack, leading, limitedPeak };
}

module.exports = { SAMPLE_RATE, TARGETS, checkStereoPcm, equalPowerPan, masterStereo, measureLoudness, truePeak, mixMaster, biquad, highPass, peaking };
