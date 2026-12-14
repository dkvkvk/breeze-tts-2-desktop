'use strict';

const { SAMPLE_RATE, checkStereoPcm } = require('./dsp');
const BATCH_SAMPLES = 11520;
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

module.exports = { encodeMp3FromTimeline, encodeStereoMp3 };
