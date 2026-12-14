'use strict';
const { RATE, AMBIENCE, EFFECTS, ambienceLoop, synthEffect } = require('./synth-ambience');
const MAX_FRAMES = 1200 * RATE;
const MAX_TRACKS = 32;
const MAX_MARKERS = 64;
const MB = 1048576;
const db = gain => 10 ** (gain / 20);

function check(condition, message = '混音参数无效。') {
  if (!condition) throw new Error(message);
}
function fields(obj, names) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).every(key => names.includes(key)));
}
function range(value, min, max) {
  check(Number.isFinite(value) && value >= min && value <= max);
}
function validateOptions(o) {
  fields(o, ['tracks', 'markers', 'ambience', 'seed', 'level', 'duck', 'fadeIn', 'fadeOut',
    'room', 'wet', 'format', 'preset', 'deEsser', 'title', 'preview']);
  check(['dry', 'studio', 'living', 'hall'].includes(o.room ?? 'dry'));
  range(o.wet ?? 0, 0, 35);
  const validFx = fx => ['clean', 'phone', 'radio', 'megaphone'].includes(fx ?? 'clean');
  check(typeof o.preview === 'boolean' && typeof o.deEsser === 'boolean');
  check(typeof o.title === 'string' && o.title.length <= 80 && !/[\0-\x1f]/.test(o.title));
  check(['wav', 'mp3'].includes(o.format) && ['raw', 'audiobook', 'podcast'].includes(o.preset));
  check(o.ambience === 'none' || AMBIENCE.includes(o.ambience));
  check(Number.isInteger(o.seed) && o.seed >= 0 && o.seed <= 4294967295);
  range(o.level, -48, 0);
  range(o.fadeIn, 0, 15);
  range(o.fadeOut, 0, 15);
  check(o.duck === 0 || Number.isFinite(o.duck) && o.duck >= 3 && o.duck <= 6);
  check(Array.isArray(o.tracks) && o.tracks.length > 0 && o.tracks.length <= MAX_TRACKS,
    '需要 1–32 条人声轨。');
  check(Array.isArray(o.markers) && o.markers.length <= MAX_MARKERS, '最多添加 64 个音效。');
  for (const t of o.tracks) {
    fields(t, ['pan', 'gain', 'fx']);
    check(validFx(t.fx));
    range(t.pan, -1, 1);
    range(t.gain, -12, 6);
  }
  for (const m of o.markers) {
    fields(m, ['type', 'time', 'pan', 'gain', 'fx']);
    check(validFx(m.fx));
    check(m.type === 'file' || EFFECTS.includes(m.type));
    range(m.pan, -1, 1);
    range(m.gain, -36, 6);
    range(m.time, 0, MAX_FRAMES / RATE);
  }
}

async function readForm(form, audio) {
  const json = form.get('options');
  check(typeof json === 'string' && json.length < 32768);
  let o;
  try { o = JSON.parse(json); } catch { throw new Error('混音设置格式无效。'); }
  validateOptions(o);
  const files = new Set(['options', 'srt']);
  o.tracks.forEach((_, i) => files.add('track' + i));
  o.markers.forEach((m, i) => { if (m.type === 'file') files.add('sound' + i); });
  for (const key of form.keys()) check(files.delete(key), '混音表单包含重复或未知字段。');
  check(files.size === 0, '缺少音轨或字幕字段。');
  // HTML multipart normalizes all text fields to CRLF. Match the renderer's
  // canonical LF text so downloaded and archived SRT files stay identical.
  const captions = form.get('srt');
  const srt = typeof captions === 'string' ? captions.replace(/\r\n?/gu, '\n') : null;
  check(typeof srt === 'string' && Buffer.byteLength(srt) <= MB, '字幕超过 1 MiB。');
  const cues = srt.trim() ? audio.parseSrtCues(srt) : [];
  check(cues.length <= 10000, '字幕最多 10000 句。');
  let total = 0;
  async function read(name, limit) {
    const file = form.get(name);
    check(file instanceof File && file.size <= limit * 2 + 8192, '每条人声限 20 分钟，贴片限 15 秒。');
    total += file.size;
    check(total <= 128 * MB, '解码后的音轨总量不得超过 128 MiB。');
    const wav = Buffer.from(await file.arrayBuffer());
    const pcm = audio.pcm24kWav(wav);
    check(pcm.length / 2 <= limit, '每条人声限 20 分钟，贴片限 15 秒。');
    return new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
  }
  const tracks = [], markers = [];
  let frames = 0;
  function position(t, pcm, start = 0) {
    if (t.fx && t.fx !== 'clean') {
      check(audio.voiceFx, '需升级声轨工坊才能使用戏剧滤镜。');
      pcm = audio.voiceFx(pcm, t.fx);
    }
    const [l, r] = audio.equalPowerPan(t.pan);
    const scale = db(t.gain) / (pcm instanceof Int16Array ? 32768 : 1);
    frames = Math.max(frames, start + pcm.length);
    check(frames <= MAX_FRAMES, '包含贴片尾音的混音总时长不能超过 20 分钟。');
    return { pcm, l: l * scale, r: r * scale, start };
  }
  for (const [index, t] of o.tracks.entries()) tracks.push(position(t, await read('track' + index, MAX_FRAMES)));
  for (const [index, m] of o.markers.entries()) {
    const pcm = m.type === 'file' ? await read('sound' + index, RATE * 15) : synthEffect(m.type, o.seed + index);
    markers.push(position(m, pcm, Math.round(m.time * RATE)));
  }
  check(cues.every(cue => cue.end <= 1000 * frames / RATE + 2), '字幕超出人声与音效时长，请核对配套字幕。');
  if (o.room && o.room !== 'dry') check(audio.createRoom, '需升级声轨工坊才能使用空间混响。');
  return { o, frames, tracks, markers, srt, createRoom: audio.createRoom };
}

// Yield one second at a time so monitor playback can start before the last
// samples are mixed. Mastering instead measures the complete stereo programme.
function* blocks({ o, frames, tracks, markers, createRoom }) {
  const room = createRoom?.(o.room, o.wet);
  const bed = o.ambience !== 'none' && ambienceLoop(o.ambience, o.seed);
  const gain = db(o.level), duck = db(-o.duck);
  const attack = 1 - Math.exp(-1 / (RATE * 0.035));
  const release = 1 - Math.exp(-1 / (RATE * 0.330));
  const threshold = db(-42);
  const intro = o.fadeIn * RATE, outro = o.fadeOut * RATE;
  let env = 0;
  for (let offset = 0; offset < frames; offset += RATE) {
    const n = Math.min(RATE, frames - offset);
    const left = new Float32Array(n), right = new Float32Array(n);
    function add({ pcm, start, l, r }) {
      const last = Math.min(n, start + pcm.length - offset);
      for (let j = Math.max(0, start - offset); j < last; j++) {
        const v = pcm[offset + j - start];
        left[j] += v * l;
        right[j] += v * r;
      }
    }
    tracks.forEach(add);
    if (bed) {
      for (let j = 0; j < n; j++) {
        const i = offset + j, k = i % bed[0].length;
        const trigger = Math.min(1, Math.max(Math.abs(left[j]), Math.abs(right[j])) / threshold);
        env += (trigger - env) * (trigger > env ? attack : release);
        const fade = Math.min(1, intro ? i / intro : 1, outro ? (frames - i - 1) / outro : 1);
        const g = gain * fade * (1 + (duck - 1) * env);
        left[j] += g * bed[0][k];
        right[j] += g * bed[1][k];
      }
    }
    markers.forEach(add);
    room?.(left, right);
    yield { left, right, offset };
  }
}

async function render(scene, audio) {
  const { o, frames } = scene;
  const left = new Float32Array(frames), right = new Float32Array(frames);
  for (const b of blocks(scene)) {
    left.set(b.left, b.offset);
    right.set(b.right, b.offset);
  }
  const out = audio.masterStereo(left, right, { preset: o.preset, deEsser: o.deEsser });
  const bytes = o.format === 'mp3' ? await audio.encodeStereoMp3(out.left, out.right) :
    audio.wavFromStereoPcm(out.left, out.right);
  return { bytes, measuredLufs: out.measuredLufs, truePeakDbtp: out.truePeakDbtp };
}

function monitorBytes(block) {
  // Joint emergency ceiling for pre-master monitoring; do not shift pan.
  const { left, right } = block;
  const pcm = new Int16Array(left.length * 2);
  for (let i = 0; i < left.length; i++) {
    const gain = 32767 / Math.max(1, Math.abs(left[i]), Math.abs(right[i]));
    pcm[i * 2] = Math.round(left[i] * gain);
    pcm[i * 2 + 1] = Math.round(right[i] * gain);
  }
  return pcm;
}

module.exports = { validateOptions, readForm, blocks, render, monitorBytes };
