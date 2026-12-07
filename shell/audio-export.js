'use strict';

const BATCH_SAMPLES = 11520;

async function loadMp3Encoder() {
  const mod = await import('@breezystack/lamejs');
  const Mp3Encoder = mod.Mp3Encoder || mod.default?.Mp3Encoder;
  if (typeof Mp3Encoder !== 'function') throw new Error('MP3 编码器不可用');
  return Mp3Encoder;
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

async function encodeMp3FromTimeline(completed, gapSamples, sampleRate = 24000, kbps = 128) {
  const Mp3Encoder = await loadMp3Encoder();
  const encoder = new Mp3Encoder(1, sampleRate, kbps);
  const out = [];
  const gapCache = new Map();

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
      }
    }
    encodeInt16Chunks(encoder, chunksToInt16(clip.chunks, clip.samples), out);
  }
  const tail = encoder.flush();
  if (tail.length > 0) out.push(Buffer.from(tail));
  return Buffer.concat(out);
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
  const blob = buildZip(entries);
  return Buffer.from(await blob.arrayBuffer());
}

module.exports = { encodeMp3FromTimeline, buildStemsZip };
