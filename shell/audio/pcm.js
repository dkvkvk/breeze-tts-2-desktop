'use strict';

const { SAMPLE_RATE, measureLoudness, truePeak, checkStereoPcm } = require('./dsp');
const { parseSrtCues, srtClock } = require('./subtitles');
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

module.exports = { pcm24kWav, wavFromPcm, wavFromStereoPcm, trimWav, measureWav, audioMetrics, decodeSamples, encodeSamples, readPcm16 };
