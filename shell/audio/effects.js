'use strict';
const { SAMPLE_RATE: RATE, highPass, biquad, peaking } = require('./dsp');
const bands = { phone: [300, 3400], radio: [420, 2800], megaphone: [500, 3600] };
const rooms = { studio: 0.35, living: 0.65, hall: 1.3 };
function lowPass(hz) {
  const k = Math.tan(Math.PI * hz / RATE), d = 1 + Math.SQRT2 * k + k * k, b = k * k / d;
  return biquad(b, 2 * b, b, 2 * (k * k - 1) / d, (1 - Math.SQRT2 * k + k * k) / d);
}
// One stateful chain per strip. The two second-order sections have no lookahead.
function voiceFx(input, mode = 'clean') {
  if (mode === 'clean') return input;
  if (!Object.hasOwn(bands, mode)) throw Error('未知戏剧滤镜。');
  const [lo, hi] = bands[mode];
  const hp = highPass(lo, Math.SQRT1_2), lp = lowPass(hi), dc = highPass(24, Math.SQRT1_2);
  const resonator = peaking(1550, 6, 1.7), echo = new Float32Array(941);
  const scale = input instanceof Int16Array ? 1 / 32768 : 1;
  const out = new Float32Array(input.length);
  let rng = 917, envelope = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i] * scale;
    if (!Number.isFinite(x)) throw Error('输入信号异常。');
    let y = lp(hp(x));
    if (mode === 'phone') {
      rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
      y = Math.tanh(y * 1.5) * 0.8 + (rng / 4294967296 - 0.5) * 0.0003;
    } else if (mode === 'radio') {
      const level = Math.abs(y);
      envelope += (level - envelope) * (level > envelope ? 0.012 : 0.0006);
      y = Math.round(1024 * y * 1.8 / Math.sqrt(1 + 10 * envelope)) / 1024;
    } else {
      y = Math.tanh(resonator(y) * 1.3);
      const pos = i % echo.length, reflection = echo[pos];
      echo[pos] = y;
      y += reflection * 0.14;
    }
    out[i] = dc(y);
  }
  return out;
}

// Parallel combs decay by 60 dB after RT60, followed by two serial allpasses.
// Different prime delays decorrelate the channels; state survives block boundaries.
function channel(rt, lengths) {
  const combs = lengths.map(n => {
    const ring = new Float32Array(n);
    const feedback = 10 ** (-3 * n / (RATE * rt));
    let i = 0, last = 0;
    return x => {
      const y = ring[i];
      last = 0.82 * y + 0.18 * last;
      ring[i] = x + feedback * last;
      if (++i === n) i = 0;
      return y;
    };
  });
  function diffuse(n) {
    const ring = new Float32Array(n);
    let i = 0;
    return x => {
      const y = ring[i] - 0.5 * x;
      ring[i] = x + 0.5 * y;
      if (++i === n) i = 0;
      return y;
    };
  }
  const a = diffuse(127), b = diffuse(223), dc = highPass(24, Math.SQRT1_2);
  return x => dc(a(b((combs[0](x) + combs[1](x) + combs[2](x) + combs[3](x)) * 0.38)));
}
function createRoom(room = 'dry', wet = 0) {
  if (!Number.isFinite(wet) || wet < 0 || wet > 35) throw Error('湿声应为 0–35%。');
  if (room === 'dry' || !wet) return () => {};
  if (!Object.hasOwn(rooms, room)) throw Error('未知空间。');
  const l = channel(rooms[room], [647, 751, 863, 947]);
  const r = channel(rooms[room], [673, 773, 883, 977]);
  const mix = wet / 100;
  return (left, right) => {
    for (let i = 0; i < left.length; i++) {
      const x = left[i], y = right[i];
      left[i] = (1 - mix) * x + mix * l(0.75 * x + 0.25 * y);
      right[i] = (1 - mix) * y + mix * r(0.75 * y + 0.25 * x);
    }
  };
}
module.exports = { voiceFx, createRoom };
