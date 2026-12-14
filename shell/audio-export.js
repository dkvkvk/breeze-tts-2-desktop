'use strict';

const BATCH_SAMPLES = 11520;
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

function mixMaster(voice, music, options = {}, keepMusic = false, report) {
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
  const limitedPeak = target !== undefined || hasMusic || deEss || eq ? limit(mix, musicTrack) : undefined;
  return { mix, musicTrack, leading, limitedPeak };
}

function pcm24kWav(wav) {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('需要 PCM WAV 音频。');
  }
  let format = false;
  let data;
  for (let pos = 12; pos + 8 <= wav.length;) {
    const name = wav.toString('ascii', pos, pos + 4);
    const bytes = wav.readUInt32LE(pos + 4);
    const start = pos + 8;
    if (start + bytes > wav.length) throw new Error('WAV 数据不完整。');
    if (name === 'fmt ' && bytes >= 16) {
      format = wav.readUInt16LE(start) === 1 && wav.readUInt16LE(start + 2) === 1 &&
        wav.readUInt32LE(start + 4) === SAMPLE_RATE && wav.readUInt16LE(start + 14) === 16;
    }
    if (name === 'data') data = wav.subarray(start, start + bytes);
    pos = start + bytes + (bytes % 2);
  }
  if (!format || !data?.length || data.length % 2) throw new Error('需要 24 kHz 单声道 16 位 PCM WAV。');
  return data;
}

function allocateWav(bytes, channels, rate = SAMPLE_RATE) {
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2 * channels, 28);
  wav.writeUInt16LE(2 * channels, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  return wav;
}

function wavFromStereoPcm(left, right) {
  checkStereoPcm(left, right);
  const wav = allocateWav(left.length * 4, 2);
  for (let i = 0; i < left.length; i++) {
    wav.writeInt16LE(left[i], 44 + 4 * i);
    wav.writeInt16LE(right[i], 46 + 4 * i);
  }
  return wav;
}

function wavFromPcm(pcm, leading = 0) {
  const wav = allocateWav(pcm.length + 2 * leading, 1);
  pcm.copy(wav, 44 + leading * 2);
  return wav;
}

function decodeSamples(pcm) {
  const samples = new Float32Array(pcm.length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(2 * i) / 32768;
  return samples;
}

function audioMetrics(samples, cachedPeak, right) {
  const loudness = measureLoudness(samples, right);
  const peak = cachedPeak ?? truePeak(samples, right);
  return {
    measuredLufs: Number.isFinite(loudness) ? loudness : null,
    truePeakDbtp: Number.isFinite(peak) ? peak : null
  };
}

function measureWav(wav) {
  const { data, rate, channels } = readPcm16(wav);
  if (rate !== SAMPLE_RATE || channels > 2) throw new Error('需要 24 kHz 单声道或立体声 PCM16 WAV。');
  if (channels === 1) return audioMetrics(decodeSamples(data));
  const left = new Float32Array(data.length / 4);
  const right = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) {
    left[i] = data.readInt16LE(i * 4) / 32768;
    right[i] = data.readInt16LE(i * 4 + 2) / 32768;
  }
  return audioMetrics(left, undefined, right);
}

function encodeSamples(samples) {
  const pcm = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768))), 2 * i);
  }
  return pcm;
}

function readPcm16(wav) {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE' ||
      wav.readUInt32LE(4) + 8 !== wav.length) throw new Error('请选择有效的 PCM WAV 音频。');
  let fmt;
  let data;
  for (let pos = 12; pos + 8 <= wav.length;) {
    const name = wav.toString('ascii', pos, pos + 4);
    const bytes = wav.readUInt32LE(pos + 4);
    const start = pos + 8;
    const next = start + bytes + (bytes % 2);
    if (next > wav.length) throw new Error('WAV 数据不完整。');
    if (name === 'fmt ') {
      if (fmt || bytes < 16) throw new Error('WAV 格式无效。');
      const codec = wav.readUInt16LE(start);
      const channels = wav.readUInt16LE(start + 2);
      const rate = wav.readUInt32LE(start + 4);
      const bytesPerSecond = wav.readUInt32LE(start + 8);
      const frameBytes = wav.readUInt16LE(start + 12);
      const bits = wav.readUInt16LE(start + 14);
      if (codec !== 1 || channels < 1 || channels > 8 || rate < 8000 || rate > 192000 ||
          bits !== 16 || frameBytes !== channels * 2 || bytesPerSecond !== rate * frameBytes) {
        throw new Error('区间裁剪支持 16 位 PCM WAV，不重新编码。');
      }
      fmt = { rate, channels, frameBytes };
    }
    if (name === 'data') {
      if (data) throw new Error('WAV 包含重复音频块。');
      data = wav.subarray(start, start + bytes);
    }
    pos = next;
  }
  if (!fmt || !data?.length || data.length % fmt.frameBytes) throw new Error('WAV 不含完整的音频样本。');
  return { ...fmt, data };
}

const srtPair = /^(\d{1,6}:[0-5]\d:[0-5]\d[,.]\d{3})[ \t]+-->[ \t]+(\d{1,6}:[0-5]\d:[0-5]\d[,.]\d{3})([ \t]+.*)?$/;
const parseClock = time => time.split(/[:,.]/).map(Number).reduce((total, part, i) => total * (i === 3 ? 1000 : 60) + part, 0);
function srtClock(value) {
  return [Math.floor(value / 3600000), Math.floor(value / 60000) % 60, Math.floor(value / 1000) % 60]
    .map(part => String(part).padStart(2, '0')).join(':') + ',' + String(value % 1000).padStart(3, '0');
}

function parseSrtCues(text) {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!clean || clean.includes('\u0000')) throw new Error('字幕须为有效的 SRT 文本。');
  return clean.split(/\n[ \t]*\n+/).map(block => {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0].trim())) lines.shift();
    const match = srtPair.exec(lines.shift()?.trimStart() || '');
    const start = match && parseClock(match[1]);
    const end = match && parseClock(match[2]);
    if (!match || end <= start || !lines.some(line => line.trim())) throw new Error('字幕时间戳或文字无效。');
    return { start, end, settings: match[3] || '', text: lines.join('\n') };
  });
}

function trimWav(wav, start, end, srt = '') {
  const { data, rate, channels, frameBytes } = readPcm16(wav);
  const full = data.length / frameBytes;
  const first = Math.round(start * rate);
  const last = Math.round(end * rate);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > full / rate || first >= last) {
    throw new Error('裁剪起止必须在音频内，且终点在起点之后。');
  }
  const frames = last - first;
  const fade = Math.min(Math.ceil(rate * 0.015), Math.floor(frames / 2));
  const cut = Buffer.from(data.subarray(first * frameBytes, last * frameBytes));
  if (frames === 1) cut.fill(0);
  for (let frame = 0; frame < fade; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      for (const pos of [frame, frames - frame - 1]) {
        const offset = pos * frameBytes + ch * 2;
        cut.writeInt16LE(Math.round(cut.readInt16LE(offset) * frame / fade), offset);
      }
    }
  }
  const audioBuffer = allocateWav(cut.length, channels, rate);
  cut.copy(audioBuffer, 44);
  const srtText = srt.trim() ? parseSrtCues(srt).flatMap(cue => {
    const left = Math.round(Math.max(0, cue.start - first * 1000 / rate));
    const right = Math.round(Math.min(frames * 1000 / rate, cue.end - first * 1000 / rate));
    return right > left ? [srtClock(left) + ' --> ' + srtClock(right) + cue.settings + '\n' + cue.text] : [];
  }).map((cue, i) => (i + 1) + '\n' + cue + '\n').join('\n') : '';
  return { audioBuffer, durationSec: frames / rate, srtText };
}

function alignSrt(text, leading) {
  if (!leading) return text;
  const offset = Math.round(leading * 1000 / SAMPLE_RATE);
  return text.replace(/^(\d+:\d{2}:\d{2}[,.]\d{3})\s+-->\s+(\d+:\d{2}:\d{2}[,.]\d{3})(?=[ \t]|\r?$)/gm, (_, start, end) => {
    function shift(time) {
      const [h, m, s, ms] = time.split(/[:,.]/).map(Number);
      const value = ((h * 60 + m) * 60 + s) * 1000 + ms + offset;
      return [Math.floor(value / 3600000), Math.floor(value / 60000) % 60, Math.floor(value / 1000) % 60]
        .map(part => String(part).padStart(2, '0')).join(':') + ',' + String(value % 1000).padStart(3, '0');
    }
    return shift(start) + ' --> ' + shift(end);
  });
}

// 为 Node 直接拼成最终 Buffer；兼容仅返回 Blob 的旧打包器。
async function zipBuffer(entries, buildZip) {
  const archive = buildZip(entries, parts => Buffer.concat(parts));
  return Buffer.isBuffer(archive) ? archive : Buffer.from(await archive.arrayBuffer());
}

async function masterExport({ voiceWav, musicWav, options = {}, format, srt, stems, zip, report, onMetrics }) {
  const voice = pcm24kWav(voiceWav);
  const music = musicWav && pcm24kWav(musicWav);
  const isRaw = !Object.hasOwn(TARGETS, options.preset) && !music && options.deEsser !== true &&
    options.tone !== 'warm' && options.tone !== 'clear';
  report?.(2);
  if (isRaw && format === 'wav') {
    if (onMetrics) onMetrics(audioMetrics(decodeSamples(voice)));
    return voiceWav;
  }
  const rendered = isRaw ? { leading: 0 } : mixMaster(decodeSamples(voice), music && decodeSamples(music), options, format === 'zip', report);
  report?.(6);
  const pcm = isRaw ? voice : encodeSamples(rendered.mix);
  // Measure the mastered signal before any lossy encoding. Reuse the
  // limiter's final true-peak bound when available, avoiding another oversampling pass.
  if (onMetrics) onMetrics(audioMetrics(isRaw ? decodeSamples(pcm) : rendered.mix, rendered.limitedPeak));
  if (format === 'mp3') {
    return encodeMp3FromTimeline([{ chunks: [pcm], samples: pcm.length / 2 }], 0, SAMPLE_RATE);
  }
  const full = wavFromPcm(pcm);
  if (format === 'wav') return full;
  const entries = [
    { name: '00-master.wav', data: full },
    { name: 'chapter.srt', data: Buffer.from(alignSrt(srt, rendered.leading)) }
  ];
  if (rendered.musicTrack) {
    entries.push({ name: 'music.wav', data: wavFromPcm(encodeSamples(rendered.musicTrack)) });
  }
  if (stems) {
    const archive = Uint8Array.from(stems).buffer;
    const tracks = (await zip.zipEntries(archive)).filter(entry => /^\d{2,3}-[^/\\]+\.wav$/i.test(entry.name));
    if (tracks.length > 100 || tracks.some(track => track.method !== 0)) throw new Error('分轨 ZIP 格式无效。');
    for (const [index, track] of tracks.entries()) {
      const content = Buffer.from(await zip.readEntry(archive, track));
      const original = pcm24kWav(content);
      if (original.length !== voice.length) throw new Error('分轨长度与人声时间轴不一致。');
      const name = String(index + 1).padStart(2, '0') + '-' + sanitizeTrackName(track.name.slice(track.name.indexOf('-') + 1), 'track.wav');
      entries.push({ name, data: rendered.leading ? wavFromPcm(original, rendered.leading) : content });
    }
  } else {
    entries.push({ name: '01-voice.wav', data: wavFromPcm(voice, rendered.leading) });
  }
  return zipBuffer(entries, zip.buildZip);
}

async function loadMp3Encoder() {
  const mod = await import('@breezystack/lamejs');
  const Mp3Encoder = mod.Mp3Encoder || mod.default?.Mp3Encoder;
  if (typeof Mp3Encoder !== 'function') throw new Error('MP3 编码器不可用');
  return Mp3Encoder;
}

async function encodeStereoMp3(left, right, kbps = 192) {
  checkStereoPcm(left, right);
  if (!Number.isInteger(kbps) || kbps < 64 || kbps > 320) throw new RangeError('MP3 码率无效。');
  const Mp3Encoder = await loadMp3Encoder();
  // At 24 kHz MPEG-2 Layer III, lamejs maps 192 to the supported 160 kb/s.
  // tagMp3 reads the actual stream rate rather than using the request.
  const encoder = new Mp3Encoder(2, SAMPLE_RATE, kbps);
  const out = [];
  for (let offset = 0; offset < left.length; offset += BATCH_SAMPLES) {
    const end = offset + BATCH_SAMPLES;
    const encoded = encoder.encodeBuffer(left.subarray(offset, end), right.subarray(offset, end));
    if (encoded.length) out.push(Buffer.from(encoded));
  }
  const tail = encoder.flush();
  if (tail.length) out.push(Buffer.from(tail));
  const bytes = Buffer.concat(out);
  const tagged = tagMp3(bytes, left.length, SAMPLE_RATE);
  if (tagged === bytes || (bytes[3] >>> 6) === 3) throw new Error('无法写入立体声 MP3 无缝对齐信息。');
  return tagged;
}

function encodeInt16Chunks(encoder, pcm, out) {
  for (let offset = 0; offset < pcm.length; offset += BATCH_SAMPLES) {
    const slice = pcm.subarray(offset, Math.min(offset + BATCH_SAMPLES, pcm.length));
    const encoded = encoder.encodeBuffer(slice);
    if (encoded.length > 0) out.push(Buffer.from(encoded));
  }
}

function chunksToInt16(chunks, samples) {
  const raw = new Uint8Array(samples * 2);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Int16Array(raw.buffer, raw.byteOffset, samples);
}

const mp3CrcTable = Uint16Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xa001 : 0);
  return value;
});

function mp3Crc(bytes) {
  let crc = 0;
  for (const byte of bytes) crc = (crc >>> 8) ^ mp3CrcTable[(crc ^ byte) & 255];
  return crc;
}

function tagMp3(audio, samples, inputRate) {
  if (audio.length < 4) return audio;
  const version = (audio[1] >>> 3) & 3;
  const rateIndex = (audio[2] >>> 2) & 3;
  const bitrateIndex = audio[2] >>> 4;
  const mpeg1 = version === 3;
  const rate = [44100, 48000, 32000][rateIndex] / (mpeg1 ? 1 : version === 2 ? 2 : 4);
  const rates = mpeg1
    ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  if (audio[0] !== 0xff || (audio[1] & 0xe7) !== 0xe3 || version === 1 ||
      rate !== inputRate || !rates[bitrateIndex]) return audio;

  const frameSamples = mpeg1 ? 1152 : 576;
  const frameBytes = Math.floor(frameSamples * rates[bitrateIndex] * 125 / rate);
  let frames = 0;
  for (let offset = 0; offset < audio.length;) {
    if (audio[offset] !== 0xff || audio[offset + 1] !== audio[1] ||
        (audio[offset + 2] & 0xfc) !== (audio[2] & 0xfc)) return audio;
    offset += frameBytes + ((audio[offset + 2] >>> 1) & 1);
    if (offset > audio.length) return audio;
    frames++;
  }
  // lamejs disables its native tag writer. Record its encoder delay and the
  // padding derived from the actual frame count, excluding decoder delay.
  const delay = 576;
  const padding = frames * frameSamples - samples - delay;
  // Info follows the MPEG header and side information; MPEG-2 stereo
  // has 17 bytes of side information, not the mono stream's 9.
  const mono = (audio[3] >>> 6) === 3;
  const info = mpeg1 ? (mono ? 21 : 36) : (mono ? 13 : 21);
  const lame = info + 16;
  if (padding < 0 || padding > 4095 || frameBytes < lame + 36) return audio;
  const tag = Buffer.alloc(frameBytes);
  audio.copy(tag, 0, 0, 4);
  tag[2] &= ~2;
  tag.write('Info', info, 'ascii');
  tag.writeUInt32BE(3, info + 4); // Frame and byte counts follow.
  tag.writeUInt32BE(frames, info + 8);
  tag.writeUInt32BE(tag.length + audio.length, info + 12);
  tag.write('LAME3.98r', lame, 'ascii');
  tag[lame + 9] = 1; // Constant bit rate.
  tag[lame + 20] = rates[bitrateIndex];
  tag.writeUIntBE((delay << 12) | padding, lame + 21, 3);
  tag.writeUInt32BE(tag.length + audio.length, lame + 28);
  tag.writeUInt16BE(mp3Crc(audio), lame + 32);
  tag.writeUInt16BE(mp3Crc(tag.subarray(0, lame + 34)), lame + 34);
  return Buffer.concat([tag, audio]);
}

async function encodeMp3FromTimeline(completed, gapSamples, sampleRate = 24000, kbps = 128) {
  const Mp3Encoder = await loadMp3Encoder();
  const encoder = new Mp3Encoder(1, sampleRate, kbps);
  const out = [];
  const gapCache = new Map();
  let samples = 0;

  for (let i = 0; i < completed.length; i++) {
    const clip = completed[i];
    if (i > 0) {
      const g = clip.gapBefore ?? gapSamples;
      if (g > 0) {
        let silence = gapCache.get(g);
        if (!silence) {
          silence = new Int16Array(g);
          gapCache.set(g, silence);
        }
        encodeInt16Chunks(encoder, silence, out);
        samples += g;
      }
    }
    encodeInt16Chunks(encoder, chunksToInt16(clip.chunks, clip.samples), out);
    samples += clip.samples;
  }
  const tail = encoder.flush();
  if (tail.length > 0) out.push(Buffer.from(tail));
  return tagMp3(Buffer.concat(out), samples, sampleRate);
}

function sanitizeTrackName(name, fallback) {
  const cleaned = String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return cleaned || fallback;
}

async function buildStemsZip(completed, totalSamples, srtText, wavHeader, buildZip) {
  const tracks = new Map();
  for (const clip of completed) {
    const id = clip.speakerId || 'narrator';
    if (!tracks.has(id)) {
      tracks.set(id, {
        id,
        name: clip.speakerName || (id === 'narrator' ? '旁白' : id),
        clips: []
      });
    }
    tracks.get(id).clips.push(clip);
  }

  const totalBytes = totalSamples * 2;
  if (tracks.size * (44 + totalBytes) > 128 * 1024 * 1024) {
    throw Object.assign(new Error('分轨超过 128 MiB，请分章或减少分轨数量后导出。'), { status: 413 });
  }
  const header = wavHeader(totalBytes);
  const entries = [];
  let index = 0;
  for (const track of tracks.values()) {
    index++;
    const wav = new Uint8Array(44 + totalBytes);
    wav.set(header, 0);
    for (const clip of track.clips) {
      let pos = 44 + clip.start * 2;
      for (const chunk of clip.chunks) {
        const len = Math.min(chunk.byteLength, wav.length - pos);
        if (len > 0) {
          wav.set(chunk.subarray(0, len), pos);
          pos += len;
        }
      }
    }
    const prefix = String(index).padStart(2, '0');
    entries.push({
      name: prefix + '-' + sanitizeTrackName(track.name, track.id) + '.wav',
      data: wav
    });
  }
  if (srtText) {
    entries.push({ name: 'chapter.srt', data: Buffer.from(srtText, 'utf8') });
  }
  return zipBuffer(entries, buildZip);
}

module.exports = {
  encodeMp3FromTimeline, buildStemsZip, measureLoudness, truePeak, mixMaster, masterExport, measureWav,
  alignSrt, pcm24kWav, wavFromPcm, trimWav, parseSrtCues,
  wavFromStereoPcm, encodeStereoMp3, equalPowerPan, masterStereo
};

const { isMainThread, parentPort, workerData } = require('node:worker_threads');
if (!isMainThread && workerData?.measureAudio !== undefined) {
  try {
    const wav = workerData.measureAudio;
    if (!(wav instanceof ArrayBuffer) || wav.byteLength > 120 * 1024 * 1024) {
      throw new Error('测量音频须为 120 MiB 以内的 24 kHz 单声道或立体声 WAV。');
    }
    parentPort.postMessage(measureWav(Buffer.from(wav)));
  } catch (error) { parentPort.postMessage({ error: error.message }); }
} else if (!isMainThread && workerData?.audioExport) {
  const { voiceWav, musicWav, stems, zipPath, ...options } = workerData.audioExport;
  let metrics;
  masterExport({
    ...options,
    onMetrics: value => { metrics = value; },
    voiceWav: Buffer.from(voiceWav),
    musicWav: musicWav && Buffer.from(musicWav),
    stems: stems && Buffer.from(stems),
    report: workerData.reportStages ? stage => parentPort.postMessage({ stage }) : undefined,
    zip: require(zipPath)
  }).then(buffer => {
    const bytes = Uint8Array.from(buffer);
    parentPort.postMessage({ bytes, ...metrics }, [bytes.buffer]);
  }).catch(error => parentPort.postMessage({ error: error.message }));
}
