'use strict';

export function createSynthesis({ api, getBoard, autoLockEl, sessionLockedVoices, shotRoute, takesFor, activeTake, activateTake, getClips, setStatus }) {
  async function synthesizeShotCore(idx, signal) {
    const shot = getBoard().shots[idx];
    if (!shot.text.trim()) throw new Error('请先填写本镜台词。');
    const role = getBoard().cast.find(c => c.name === shot.speaker) || { name: shot.speaker, voiceId: '', voiceDesign: '' };
    const instParts = [];
    if (!role.voiceId && role.voiceDesign) instParts.push(role.voiceDesign);
    if (shot.instruction) instParts.push(shot.instruction);

    let refFile = null;
    let refText = '';
    if (!role.voiceId && autoLockEl.checked && sessionLockedVoices.has(role.name)) {
      const anchor = sessionLockedVoices.get(role.name);
      refFile = new File([anchor.blob], 'anchor.wav', { type: 'audio/wav' });
      refText = anchor.text;
    }

    const instruction = refFile ? (shot.instruction || '') : instParts.join('，');
    const form = api.buildSpeechForm(
      shot.text,
      instruction,
      role.voiceId || '',
      refFile,
      refText,
      { cfgScale: shot.cfgScale || 1.6, seed: crypto.getRandomValues(new Uint32Array(1))[0] % 2147483647 }
    );
    const res = await fetch(api.speechUrl, { method: 'POST', body: form, signal, headers: { 'X-VoiceTrack-Spoken': '1' } });
    if (!res.ok) {
      const rawErr = await res.text().catch(() => '');
      let msg = 'HTTP ' + res.status;
      if (res.status === 409) msg = '推理引擎正忙（409），请稍候或先停止其他页面的合成';
      else if (rawErr) {
        try { const j = JSON.parse(rawErr); msg = j.error || j.detail || msg; }
        catch { msg += '：' + rawErr.slice(0, 100); }
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    const clip = await api.longform.readPcm(res, api.longform.sampleRate * 35, signal);
    const singleBlob = api.longform.wav([{ chunks: clip.chunks, samples: clip.samples, start: 0 }], 0);
    const encoded = res.headers.get('X-VoiceTrack-Spoken');
    const spokenText = encoded
      ? new TextDecoder().decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0))) : shot.text;
    const body = new FormData();
    body.set('wav', singleBlob, 'take.wav');
    body.set('settings', JSON.stringify({ text: shot.text, speaker: shot.speaker, voiceId: role.voiceId || '',
      spokenText, cfgScale: shot.cfgScale || 1.6, instruction }));
    const save = await fetch(api.apiBase + shotRoute(shot) + '/takes', { method: 'POST', body });
    const stored = await save.json();
    if (!save.ok) throw new Error(stored.error || '无法保存单镜 WAV。');
    takesFor()[shot.id] = stored;
    const take = activeTake(shot.id);
    if (getClips()[idx]?.take?.id !== take.id) {
      await activateTake(idx, shot, take, take.id === stored.takes[0].id ? singleBlob : null);
    } else getClips()[idx].error = '';
  }

  async function synthesizeShotWithRetry(idx, signal, maxRetries = 1) {
    let lastErr;
    let busyWaits = 0;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        await synthesizeShotCore(idx, signal);
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        lastErr = e;
        if (e && e.status === 409 && busyWaits < 4) {
          busyWaits++;
          attempt--;
          const waitMs = busyWaits * 1500;
          setStatus('推理引擎正忙，' + (waitMs / 1000).toFixed(1) + ' 秒后自动重试镜头 #' + (idx + 1) + '…', false);
          await new Promise(r => setTimeout(r, waitMs));
          continue;
        }
        if (attempt < maxRetries) await new Promise(r => setTimeout(r, 600));
      }
    }
    getClips()[idx] = { ...getClips()[idx], error: lastErr.message };
    throw lastErr;
  }

  return synthesizeShotWithRetry;
}
