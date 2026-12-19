import { MAX_CLIP, retryBusy, assemble, makeSrt, HZ } from './cues.js';

export async function speech(api, cue, signal, waiting) {
  if (!cue.text.trim()) throw new Error('请先填写配音译文。');
  if (cue.voiceId && !api.getVoices().some(v => v.id === cue.voiceId)) throw new Error('该音色已移除，请重新选择。');
  // The regular speech route applies the pronunciation dictionary. Do not rewrite the subtitles.
  const response = await retryBusy(() => api.core.api(api.speechUrl, {
    method: 'POST', signal, headers: { 'X-VoiceTrack-Spoken': '1' },
    body: api.buildSpeechForm(cue.text.trim(), cue.instruction.trim(), cue.voiceId, null, '')
  }), signal, waiting);
  const { chunks, samples } = await api.longform.readPcm(response, MAX_CLIP, signal).catch(error => {
    if (error.message?.includes('分钟上限')) throw new Error('单句最长 60 秒，请拆分字幕后重试。');
    throw error;
  });
  const pcm = new Uint8Array(samples * 2);
  let at = 0;
  for (const chunk of chunks) {
    pcm.set(chunk, at);
    at += chunk.byteLength;
  }
  return new Int16Array(pcm.buffer);
}

export async function fit(api, raw, target, signal, waiting) {
  const response = await retryBusy(() => api.core.api(api.apiBase + '/fit?target=' + target, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/octet-stream' }, body: raw
  }), signal, waiting);
  const data = await response.arrayBuffer();
  if (data.byteLength !== target * 2) throw new Error('返回的语音长度与时间窗不符。');
  return new Int16Array(data);
}

export function wave(api, plans, movieSamples) {
  const pcm = assemble(plans, movieSamples);
  return new Blob([api.longform.wavHeader(pcm.byteLength), pcm], { type: 'audio/wav' });
}

export async function deliver(api, { track, format, preset, bilingual, cues, plans, signal }) {
  const srtText = makeSrt(cues, plans, bilingual);
  let audioBlob = track;
  if (preset !== 'raw' || format !== 'wav') {
    const form = new FormData();
    form.set('voice', track, 'voice.wav');
    form.set('format', format);
    form.set('options', JSON.stringify({ preset, introSec: 0 }));
    const response = await api.core.api('/local/master', { method: 'POST', body: form, signal });
    audioBlob = await response.blob();
  }
  signal.throwIfAborted();
  const text = cues.map(cue => cue.text.trim()).join('\n');
  const title = '视频对轨 · ' + text.split('\n')[0].slice(0, 32);
  const voice = [...new Set(cues.map(cue => cue.voiceId || '默认音色'))].join('、').slice(0, 100);
  const payload = { title, source: '视频对轨配音', text, voice, format, audioBlob, srtText,
    durationSec: (track.size - 44) / (2 * HZ) };
  let item;
  try { item = await api.saveOutput(payload); }
  catch { /* A failed archive request must not cancel the two local downloads. */ }
  signal.throwIfAborted();
  api.downloadBlob(audioBlob, 'video-dubbing.' + format);
  api.downloadBlob(new Blob([srtText], { type: 'text/plain;charset=utf-8' }), 'video-dubbing.srt');
  if (!item) throw new Error('归档失败，已请求下载音频和字幕，请确认两个文件都已保存。');
  if (item.srtFailed) throw new Error('音频已归档，字幕未保存，请保留下载的 SRT。');
  const saved = await api.core.api('/local/outputs/' + encodeURIComponent(item.id) + '/srt', { signal }).catch(() => null);
  if (!saved || await saved.text() !== srtText) throw new Error('已归档音频，字幕未能核验，请保留下载的 SRT。');
  return item.id;
}
