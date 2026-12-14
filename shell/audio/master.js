'use strict';

const { voiceFx } = require('./effects');
const { SAMPLE_RATE, TARGETS, mixMaster, masterStereo } = require('./dsp');
const { pcm24kWav, decodeSamples, encodeSamples, audioMetrics, wavFromPcm, readPcm16, wavFromStereoPcm } = require('./pcm');
const { alignSrt } = require('./subtitles');
const { encodeMp3FromTimeline } = require('./encoders');
// 为 Node 直接拼成最终 Buffer；兼容仅返回 Blob 的旧打包器。
async function zipBuffer(entries, buildZip) {
  const archive = buildZip(entries, parts => Buffer.concat(parts));
  return Buffer.isBuffer(archive) ? archive : Buffer.from(await archive.arrayBuffer());
}

function refineStereo(data, musicWav, options, onMetrics) {
  const music = musicWav && decodeSamples(pcm24kWav(musicWav));
  // Feed unquantized channels into one stereo normalization/limiting pass.
  const stage = { ...options, preset: 'raw', deEsser: false };
  function channel(offset) {
    const signal = new Float32Array(data.length / 4);
    for (let i = 0; i < signal.length; i++) signal[i] = data.readInt16LE(i * 4 + offset) / 32768;
    return mixMaster(voiceFx(signal, options.fx), music, stage, false, null, true).mix;
  }
  const out = masterStereo(channel(0), channel(2), options);
  onMetrics?.({ measuredLufs: out.measuredLufs, truePeakDbtp: out.truePeakDbtp });
  return wavFromStereoPcm(out.left, out.right);
}

async function masterExport({ archived, voiceWav, musicWav, options = {}, format, srt, stems, zip, report, onMetrics }) {
  if (archived && format === 'wav') {
    const source = readPcm16(voiceWav);
    if (source.channels === 2 && source.rate === SAMPLE_RATE) return refineStereo(source.data, musicWav, options, onMetrics);
  }
  const voice = pcm24kWav(voiceWav);
  const music = musicWav && pcm24kWav(musicWav);
  const isRaw = (!options.fx || options.fx === 'clean') && !Object.hasOwn(TARGETS, options.preset) && !music && options.deEsser !== true &&
    options.tone !== 'warm' && options.tone !== 'clear';
  report?.(2);
  if (isRaw && format === 'wav') {
    if (onMetrics) onMetrics(audioMetrics(decodeSamples(voice)));
    return voiceWav;
  }
  const rendered = isRaw ? { leading: 0 } : mixMaster(voiceFx(decodeSamples(voice), options.fx), music && decodeSamples(music), options, format === 'zip', report);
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

module.exports = { masterExport, buildStemsZip };
