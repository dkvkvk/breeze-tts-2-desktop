'use strict';
VoiceTrackPlugins.register('english-listening-studio', function (root, api) {
  if (!api.core && !window.VoiceTrackCore) {
    root.textContent = '请先升级声轨工坊，以加载英语听力需要的播放器组件。';
    return;
  }
  const q = sel => root.querySelector(sel);
  const accentSel = q('#els-accent');
  const speedSel = q('#els-speed');
  const voiceSel = q('#els-voice');
  const lockBtn = q('#els-lock-anchor');
  const pauseInput = q('#els-pause');
  const scriptEl = q('#els-script');
  const goBtn = q('#els-go');
  const stopBtn = q('#els-stop');
  const dlWav = q('#els-dl-wav');
  const dlSrt = q('#els-dl-srt');
  const dlJson = q('#els-dl-json');
  const statusEl = q('#els-status');
  const playerBox = q('#els-player-box');
  const audioEl = q('#els-audio');
  const { blobRegistry, bus } = api.core || window.VoiceTrackCore;
  const loopChk = q('#els-loop');
  const maskChk = q('#els-mask');
  const linesEl = q('#els-lines');

  const IELTS_SAMPLE = [
    'Receptionist: Good morning, Riverview Sports Centre. How can I help you today?',
    'Caller: Hi, I would like to book a badminton court for Saturday, the 14th of November.',
    'Receptionist: Certainly. Would you prefer ten thirty in the morning, or three fifteen in the afternoon? || Certainly. Would you prefer ten thirty in the morning, or three fifteen in the afternoon?',
    'Caller: Ten thirty sounds great. My surname is Harrison, spelled H, A, R, R, I, S, O, N. || Ten thirty sounds great. My surname is Harrison, spelled H. A. R. R. I. S. O. N.',
    'Receptionist: Thank you, Mr Harrison. Court number four is reserved for you. The fee is twelve pounds fifty, payable at the front desk.'
  ].join('\n');

  const TOEFL_SAMPLE = [
    'Professor: Today we are going to examine how deep-sea hydrothermal vents support thriving ecosystems without any sunlight.',
    'Professor: Before nineteen seventy-seven, marine biologists assumed that all complex life on Earth depended ultimately on photosynthesis. || Before nineteen seventy-seven, marine biologists assumed that all complex life on Earth depended ultimately on photosynthesis.',
    'Professor: However, submersible expeditions near the Galapagos Rift revealed giant tube worms living over two thousand meters below the surface.',
    'Professor: Instead of sunlight, specialized bacteria inside these worms convert hydrogen sulfide into energy through a process called chemosynthesis.'
  ].join('\n');

  let abortCtrl = null;
  let currentUrl = null;
  function detachAudio() {
    if (!currentUrl) return;
    audioEl.pause();
    audioEl.removeAttribute('src');
    audioEl.load();
    blobRegistry.revoke(currentUrl);
    currentUrl = null;
  }
  function attachAudio() {
    if (!currentWav || currentUrl || root.closest('[data-panel]')?.hidden) return;
    currentUrl = blobRegistry.create(currentWav, root);
    audioEl.src = currentUrl;
  }
  let currentWav = null;
  let currentSrt = '';
  let currentPkg = null;
  let activeSegIndex = -1;

  function refreshVoices(selectId) {
    const voices = api.getVoices();
    const prev = selectId || voiceSel.value;
    voiceSel.replaceChildren(new Option('自动（仅靠描述，长对话可能轻微漂移）', ''));
    for (const v of voices) {
      const label = (v.metadata && v.metadata.display_name) || v.id;
      voiceSel.add(new Option(label, v.id));
    }
    if (prev && voices.some(v => v.id === prev)) voiceSel.value = prev;
  }

  function speedInstruction(accent, speed, speakerIndex) {
    const base = accent === 'uk'
      ? (speakerIndex % 2 === 0
        ? 'Clear British RP female exam narrator, crisp studio enunciation, calm and natural'
        : 'Clear British RP male speaker, polite and articulate, clean studio acoustics')
      : (speakerIndex % 2 === 0
        ? 'Clear General American female educator, articulate studio voice, friendly and steady'
        : 'Clear General American male lecturer, resonant and articulate, natural cadence');
    if (speed === 'slow') return base + ', slow and deliberate pace for English listening practice, clear pauses between phrases';
    if (speed === 'fast') return base + ', brisk natural conversational pace';
    return base + ', moderate exam listening pace';
  }

  function parseInput(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return { title: 'English Listening', segments: [], questions: [] };
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : (parsed.segments || []);
      const segments = list.map((s, i) => ({
        index: i + 1,
        speaker: String(s.speaker || 'Narrator').trim(),
        display: String(s.display || s.text || s.spoken || '').trim(),
        spoken: String(s.spoken || s.text || s.display || '').trim()
      })).filter(s => s.spoken);
      return {
        title: String(parsed.title || 'English Listening'),
        segments,
        questions: Array.isArray(parsed.questions) ? parsed.questions : []
      };
    }
    const segments = [];
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      let speaker = 'Narrator';
      let body = line;
      const m = line.match(/^([A-Za-z\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5 -]{0,20})[:：]\s*(.+)$/);
      if (m) { speaker = m[1].trim(); body = m[2].trim(); }
      const parts = body.split('||');
      const display = (parts[0] || '').trim();
      const spoken = (parts[1] || parts[0] || '').trim();
      if (spoken) segments.push({ index: segments.length + 1, speaker, display, spoken });
    }
    return { title: 'English Listening', segments, questions: [] };
  }

  function fmtMs(ms) {
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return String(m).padStart(2, '0') + ':' + String(rem).padStart(2, '0');
  }

  function renderTimeline(pkg) {
    linesEl.replaceChildren();
    activeSegIndex = -1;
    pkg.segments.forEach((seg, idx) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'els-line';
      row.title = '播放第 ' + (idx + 1) + ' 句';
      row.dataset.idx = String(idx);
      const t = document.createElement('span');
      t.className = 'els-time';
      t.textContent = fmtMs(seg.startMs) + '–' + fmtMs(seg.endMs);
      const spk = document.createElement('span');
      spk.className = 'els-spk';
      spk.textContent = seg.speaker;
      const txt = document.createElement('span');
      txt.className = 'els-text' + (maskChk.checked ? ' is-masked' : '');
      txt.textContent = seg.display;
      if (maskChk.checked) txt.setAttribute('aria-hidden', 'true');
      row.append(t, spk, txt);
      row.onclick = () => {
        activeSegIndex = idx;
        highlightLine(idx);
        if (maskChk.checked) {
          const revealed = txt.classList.toggle('is-revealed');
          if (revealed) txt.removeAttribute('aria-hidden');
          else txt.setAttribute('aria-hidden', 'true');
        }
        audioEl.currentTime = seg.startMs / 1000;
        audioEl.play().catch(() => {});
      };
      linesEl.appendChild(row);
    });
    playerBox.hidden = false;
  }

  function highlightLine(idx) {
    for (const el of linesEl.querySelectorAll('.els-line')) {
      const current = Number(el.dataset.idx) === idx;
      el.classList.toggle('is-active', current);
      if (current) el.setAttribute('aria-current', 'true');
      else el.removeAttribute('aria-current');
    }
  }

  audioEl.addEventListener('timeupdate', () => {
    if (!currentPkg || !currentPkg.segments.length) return;
    const ms = audioEl.currentTime * 1000;
    if (loopChk.checked && activeSegIndex >= 0) {
      const seg = currentPkg.segments[activeSegIndex];
      if (seg && ms >= seg.endMs - 20) {
        audioEl.currentTime = seg.startMs / 1000;
        return;
      }
    }
    const found = currentPkg.segments.findIndex(s => ms >= s.startMs && ms < s.endMs);
    if (found >= 0 && found !== activeSegIndex) {
      activeSegIndex = found;
      highlightLine(found);
    }
  });

  maskChk.onchange = () => {
    for (const el of linesEl.querySelectorAll('.els-text')) {
      el.classList.toggle('is-masked', maskChk.checked);
      el.classList.remove('is-revealed');
      if (maskChk.checked) el.setAttribute('aria-hidden', 'true');
      else el.removeAttribute('aria-hidden');
    }
  };

  lockBtn.onclick = async () => {
    const accent = accentSel.value;
    const anchorText = accent === 'uk'
      ? 'Good morning, everyone. Welcome to the English listening test. Please listen carefully to each recording.'
      : 'Hello everyone, and welcome to today’s listening session. Please listen carefully to the following passage.';
    const inst = speedInstruction(accent, 'normal', 0);
    const voiceName = 'exam-' + accent + '-' + crypto.randomUUID().slice(0, 8);
    lockBtn.disabled = true;
    statusEl.textContent = '正在生成并锁定考官参考音色…';
    try {
      const form = api.buildSpeechForm(anchorText, inst, '', null, '', { cfgScale: 1.8, seed: 42 });
      const res = await fetch(api.speechUrl, { method: 'POST', body: form });
      if (!res.ok) throw new Error('合成失败（HTTP ' + res.status + '）');
      const clip = await api.longform.readPcm(res, api.longform.sampleRate * 20, new AbortController().signal);
      const blob = api.longform.wav([{ chunks: clip.chunks, samples: clip.samples, start: 0 }], 0);
      const saveForm = new FormData();
      saveForm.append('name', voiceName);
      saveForm.append('ref_audio', blob, voiceName + '.wav');
      saveForm.append('ref_text', anchorText);
      saveForm.append('description', inst);
      const saveRes = await fetch('/api/voices', { method: 'POST', body: saveForm });
      if (!saveRes.ok) throw new Error('保存音色失败');
      await api.keepReference?.(voiceName, blob);
      await api.loadVoices();
      refreshVoices(voiceName);
      statusEl.textContent = '已为第一位说话人锁定音色「' + voiceName + '」。';
      api.toast('考官音色已生成并锁定');
    } catch (e) {
      statusEl.textContent = '生成参考音色失败：' + e.message;
      api.toast(e.message);
    } finally {
      lockBtn.disabled = false;
    }
  };

  q('#els-tpl-ielts').onclick = () => { accentSel.value = 'uk'; scriptEl.value = IELTS_SAMPLE; };
  q('#els-tpl-toefl').onclick = () => { accentSel.value = 'us'; scriptEl.value = TOEFL_SAMPLE; };
  stopBtn.onclick = () => { if (abortCtrl) abortCtrl.abort(); };

  goBtn.onclick = async () => {
    let parsed;
    try { parsed = parseInput(scriptEl.value); }
    catch (e) { api.toast('JSON 解析失败：' + e.message); return; }
    if (!parsed.segments.length) { api.toast('请先输入或载入听力脚本'); return; }

    abortCtrl = new AbortController();
    goBtn.disabled = true;
    stopBtn.disabled = false;
    dlWav.disabled = dlSrt.disabled = dlJson.disabled = true;

    const accent = accentSel.value;
    const speed = speedSel.value;
    const lockedVoice = voiceSel.value;
    const pauseMs = Math.max(200, Math.min(3000, Number(pauseInput.value) || 700));
    const speakerOrder = [];
    const rawClips = [];

    try {
      for (let i = 0; i < parsed.segments.length; i++) {
        const seg = parsed.segments[i];
        let spkIdx = speakerOrder.indexOf(seg.speaker);
        if (spkIdx < 0) { spkIdx = speakerOrder.length; speakerOrder.push(seg.speaker); }
        const inst = speedInstruction(accent, speed, spkIdx);
        const useVoice = lockedVoice && spkIdx === 0 ? lockedVoice : '';
        statusEl.textContent = '正在合成第 ' + (i + 1) + ' / ' + parsed.segments.length + ' 句（' + seg.speaker + '）…';

        const form = api.buildSpeechForm(seg.spoken, inst, useVoice, null, '', { cfgScale: 1.6, seed: 42 + spkIdx });
        const res = await fetch(api.speechUrl, { method: 'POST', body: form, signal: abortCtrl.signal });
        if (!res.ok) throw new Error('合成失败（HTTP ' + res.status + '）');
        const clip = await api.longform.readPcm(res, api.longform.sampleRate * 30, abortCtrl.signal);
        rawClips.push({ ...clip, text: seg.display, speaker: seg.speaker, spoken: seg.spoken });
      }

      const sr = api.longform.sampleRate;
      const gap = Math.round(pauseMs * sr / 1000);
      const { completed: processed } = api.longform.processTimeline(rawClips, gap, {
        trimSilence: true,
        normalize: true,
        fadeMs: 12
      });
      const wavBlob = api.longform.wav(processed, gap);
      const srtText = api.longform.srt(processed, { maxLineChars: 64 });
      const timelineSegments = processed.map((c, idx) => ({
        index: idx + 1,
        speaker: c.speaker,
        display: c.text,
        spoken: c.spoken,
        startMs: Math.round(c.start * 1000 / sr),
        endMs: Math.round((c.start + c.samples) * 1000 / sr)
      }));

      currentWav = wavBlob;
      currentSrt = srtText;
      currentPkg = {
        format: 'voicetrack-listening/v1',
        title: parsed.title,
        accent,
        speed,
        sampleRate: sr,
        pauseMs,
        segments: timelineSegments,
        questions: parsed.questions
      };

      detachAudio();
      attachAudio();
      renderTimeline(currentPkg);
      dlWav.disabled = dlSrt.disabled = dlJson.disabled = false;
      const totalSec = timelineSegments.length ? (timelineSegments[timelineSegments.length - 1].endMs / 1000).toFixed(1) : '0.0';
      let saved = false;
      if (typeof api.saveOutput === 'function') {
        saved = await api.saveOutput({
          title: (parsed.title || 'English Listening') + ' (' + accent.toUpperCase() + ')',
          source: '英语听力',
          voice: lockedVoice || (accent === 'uk' ? 'British RP' : 'General American'),
          text: timelineSegments.map(s => s.display).join(' ').slice(0, 200),
          durationSec: Number(totalSec) || 0,
          format: 'wav',
          audioBlob: wavBlob,
          srtText: srtText
        });
      }
      statusEl.textContent = '完成：共 ' + timelineSegments.length + ' 句，总时长 ' + totalSec + ' 秒。' +
        (saved ? '已归档至「成品库」。' : '未能自动归档，请下载 WAV 和字幕。');
    } catch (e) {
      if (e && e.name === 'AbortError') statusEl.textContent = '已停止生成。';
      else {
        statusEl.textContent = '失败：' + e.message;
        api.toast('听力生成失败：' + e.message);
      }
    } finally {
      abortCtrl = null;
      dlWav.disabled = dlSrt.disabled = dlJson.disabled = !currentWav;
      goBtn.disabled = false;
      stopBtn.disabled = true;
    }
  };

  dlWav.onclick = () => { if (currentWav) api.downloadBlob(currentWav, 'listening.wav'); };
  dlSrt.onclick = () => { if (currentSrt) api.downloadBlob(new Blob([currentSrt], { type: 'text/plain;charset=utf-8' }), 'listening.srt'); };
  dlJson.onclick = () => {
    if (currentPkg) {
      api.downloadBlob(new Blob([JSON.stringify(currentPkg, null, 2) + '\n'], { type: 'application/json;charset=utf-8' }), 'listening-timeline.json');
    }
  };

  scriptEl.value = IELTS_SAMPLE;
  refreshVoices();
  const unsubscribe = bus.on('page:changed', page => {
    if (page === 'plugin:english-listening-studio') { refreshVoices(); attachAudio(); }
    else detachAudio();
  });
  return { dispose() { abortCtrl?.abort(); unsubscribe(); detachAudio(); } };
});
