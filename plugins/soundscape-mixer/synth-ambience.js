'use strict';

// All synthesis takes place in the mixing worker. No samples or network sources.
const RATE = 24000;
const TAU = 2 * Math.PI;
const AMBIENCE = ['rain', 'fireplace', 'night-wind', 'warm-room'];
const EFFECTS = ['bell', 'knock', 'thunder'];
function random(seed) {
  let s = (seed >>> 0) || 0x243f6a88;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

function channel(kind, rng, phase) {
  let low = 0, band = 0, mid = 0, slow = 0, smooth = 0;
  let drop = 0, angle = 0, freq = 0;
  return (t, shared) => {
    const n = 0.74 * (2 * rng() - 1) + 0.26 * shared;
    // Three octaves of leaky noise for the rain and background air.
    low += 0.006 * (n - low);
    mid += 0.056 * (n - mid);
    slow += 0.0015 * (n - slow);
    if (kind === 'rain') {
      if (rng() < 15 / RATE) {
        drop = 0.05 + 0.18 * rng();
        freq = TAU * (800 + 1800 * rng()) / RATE;
        angle = 0;
      }
      angle += freq;
      drop *= 0.995;
      smooth += 0.47 * (0.26 * n + 0.6 * mid + 1.7 * low - smooth);
      return smooth + Math.sin(angle) * drop;
    }
    if (kind === 'fireplace') {
      if (rng() < 4.3 / RATE) drop = 0.22 + 0.55 * rng();
      drop *= 0.988;
      return (1 + 0.35 * Math.sin(TAU * 1.31 * t + phase)) * (2.1 * low + slow) + (0.07 + drop) * n;
    }
    if (kind === 'night-wind') {
      const lfo = Math.sin(TAU * 0.18 * t + phase);
      const k = 2 * Math.sin(Math.PI * (370 + 195 * lfo) / RATE);
      // Chamberlin band-pass with a slowly moving centre frequency.
      smooth += k * band;
      band += k * (n - smooth - 0.46 * band);
      return (0.6 + 0.18 * lfo) * band;
    }
    return 0.13 * mid + 0.38 * low + 0.1 * slow;
  };
}

function ambienceLoop(kind, seed = 42, frames = 7 * RATE) {
  if (!AMBIENCE.includes(kind) || !Number.isSafeInteger(frames) || frames < 16 || frames > RATE * 10) {
    throw new Error('环境声参数无效。');
  }
  const rng = random(seed);
  const sides = [channel(kind, rng, 0), channel(kind, rng, 1.6)];
  const cross = Math.min(Math.floor(frames / 4), 4200);
  const channels = sides.map(() => new Float32Array(frames + cross));
  for (let i = 0; i < frames + cross; i++) {
    const shared = 2 * rng() - 1;
    for (let s = 0; s < 2; s++) channels[s][i] = Math.tanh(sides[s](i / RATE, shared));
  }
  // Fold the warm-up into the tail using an equal-power crossfade. The last
  // result is adjacent to the first sample in the original (uncut) stream.
  return channels.map(data => {
    for (let i = 0; i < cross; i++) {
      const angle = i * Math.PI / (2 * (cross - 1));
      data[frames + i] = Math.max(-0.97, Math.min(0.97,
        data[frames + i] * Math.cos(angle) + data[i] * Math.sin(angle)));
    }
    return data.subarray(cross);
  });
}

function synthEffect(kind, seed = 42) {
  if (!EFFECTS.includes(kind)) throw new Error('音效类型无效。');
  const rng = random(seed);
  const duration = { bell: 1.45, knock: 0.48, thunder: 2.5 }[kind];
  const pcm = new Float32Array(Math.round(duration * RATE));
  let low = 0, mid = 0;
  for (let i = 0; i < pcm.length; i++) {
    const t = i / RATE;
    const noise = 2 * rng() - 1;
    let sample;
    if (kind === 'bell') {
      const chime = (x, hz) => x < 0 ? 0 : Math.min(1, x * 450) * Math.exp(-4.9 * x) *
        (0.58 * Math.sin(TAU * hz * x) + 0.15 * Math.sin(TAU * hz * 2.02 * x));
      sample = chime(t, 987.77) + chime(t - 0.29, 783.99);
    } else if (kind === 'knock') {
      const x = t >= 0.185 ? t - 0.185 : t;
      sample = Math.min(1, 1400 * x) * Math.exp(-30 * x) *
        (0.56 * Math.sin(TAU * 196 * x) + 0.27 * Math.sin(TAU * 346 * x) + noise * 0.19);
    } else {
      low += 0.024 * (noise - low);
      mid += 0.07 * (noise - mid);
      sample = (3.2 * low + mid) * (0.68 + 0.26 * Math.sin(24 * t)) *
        Math.min(1, t * 12) * Math.exp(-1.16 * t);
    }
    pcm[i] = Math.tanh(sample) * Math.min(1, (pcm.length - i - 1) / 640);
  }
  return pcm;
}

module.exports = { RATE, AMBIENCE, EFFECTS, ambienceLoop, synthEffect };
