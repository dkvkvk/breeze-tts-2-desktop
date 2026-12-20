'use strict';
VoiceTrackPlugins.register('english-listening-studio', async function (root, api) {
  const core = api.core || window.VoiceTrackCore;
  if (!core?.api) {
    root.textContent = '请先升级声轨工坊，以加载英语听力需要的播放器组件。';
    return;
  }
  const assets = api.apiBase.replace(/\/api$/, '/assets/listening.js');
  const { parseInput, speakerOrder, createSpeakerPlan, positionClips, makeBlanks, gradeBlankAnswers } =
    await import(assets + '?v=' + encodeURIComponent(api.version || '2.0.0'));
  const { blobRegistry, bus, el } = core;
  const q = suffix => root.querySelector('#els-' + suffix);
  const accentSel = q('accent'), speedSel = q('speed'), pauseInput = q('pause'), shadowSel = q('shadow');
  const scriptEl = q('script'), goBtn = q('go'), stopBtn = q('stop'), statusEl = q('status');
  const dlWav = q('dl-wav'), dlSrt = q('dl-srt'), dlJson = q('dl-json'), masterSel = q('master-preset');
  const playerBox = q('player-box'), audioEl = q('audio'), loopChk = q('loop'), maskChk = q('mask'), linesEl = q('lines');
  const voiceArea = q('speakers'), firstRow = q('first-speaker'), dictation = q('dictation');
  const practice = q('dictate-panel'), practiceList = q('dictate-list');
  const gradeButton = q('dictate-grade'), scoreEl = q('dictate-score'), retryBtn = q('dictate-retry');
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

  let synth, anchor, exporter, disposed = false;
  let currentWav, currentUrl, currentSrt = '', currentPkg;
  let activeSegIndex = -1, practiceQueue = [], wrongSegments = [], blanks = [];
  const assigned = new Map(), rows = new Map();
  let names = [];

  function detachAudio() {
    practiceQueue = [];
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

  function controls() {
    const busy = Boolean(synth || anchor);
    goBtn.disabled = busy || !names.length;
    stopBtn.disabled = !synth && !anchor && !exporter;
    q('import').disabled = busy;
    dlWav.disabled = !currentWav || busy || Boolean(exporter);
    dlSrt.disabled = dlJson.disabled = !currentWav || busy;
    masterSel.disabled = !currentWav || Boolean(exporter);
    for (const row of [firstRow, ...rows.values()]) {
      const locked = busy || !row.dataset.speaker;
      row.querySelector('select').disabled = locked;
      row.querySelector('button').disabled = locked;
    }
    pauseInput.disabled = shadowSel.value !== 'off';
  }

  function setVoiceOptions(select, speaker) {
    const choices = api.getVoices();
    const desired = assigned.get(speaker) || '';
    const stamp = JSON.stringify(choices.map(v => [v.id, v.metadata?.display_name]));
    if (select.dataset.options !== stamp) {
      select.replaceChildren(new Option('自动音色', ''), ...choices.map(v =>
        new Option(v.metadata?.display_name || v.id, v.id)));
      select.dataset.options = stamp;
    }
    select.value = choices.some(v => v.id === desired) ? desired : '';
  }

  function syncRoster(parsed) {
    if (!parsed) {
      try { parsed = parseInput(scriptEl.value); }
      catch { return; } // A partially typed JSON script should not discard current selections.
    }
    const firstVoice = q('voice');
    const previousFirst = firstRow.dataset.speaker;
    if (previousFirst && firstVoice.value) assigned.set(previousFirst, firstVoice.value);
    for (const [speaker, row] of rows) {
      const value = row.querySelector('select').value;
      if (value) assigned.set(speaker, value);
    }
    names = speakerOrder(parsed.segments);
    const keep = new Set(names.slice(1));
    for (const [speaker, row] of rows) {
      if (!keep.has(speaker)) { row.remove(); rows.delete(speaker); }
    }
    function rowControls(row, speaker, idx) {
      row.dataset.speaker = speaker;
      const label = row.querySelector('label');
      const select = row.querySelector('select');
      const lock = row.querySelector('button');
      label.textContent = speaker || '暂无说话人';
      select.setAttribute('aria-label', '参考音色：' + (speaker || '第一位说话人'));
      lock.setAttribute('aria-label', '生成并锁定考官音色：' + (speaker || '第一位说话人'));
      lock.title = lock.getAttribute('aria-label');
      setVoiceOptions(select, speaker);
      select.onchange = () => assigned.set(speaker, select.value);
      lock.onclick = () => makeAnchor(speaker, idx);
    }
    rowControls(firstRow, names[0] || '', 0);
    let previous = firstRow;
    names.slice(1).forEach((speaker, position) => {
      let row = rows.get(speaker);
      if (!row) {
        const label = el('label', { class: 'label' });
        const select = el('select');
        const lock = el('button', { class: 'btn btn-sm btn-ghost', type: 'button' }, '生成并锁定');
        row = el('div', { class: 'els-speaker' }, label, el('div', { class: 'els-inline' }, select, lock));
        rows.set(speaker, row);
      }
      rowControls(row, speaker, position + 1);
      if (previous.nextElementSibling !== row) voiceArea.insertBefore(row, previous.nextElementSibling);
      previous = row;
    });
    controls();
  }

  async function makeAnchor(speaker, idx) {
    if (!speaker || synth || anchor) return;
    const active = anchor = new AbortController();
    controls();
    const accent = accentSel.value;
    const text = accent === 'uk'
      ? 'Good morning, everyone. Welcome to the English listening test. Please listen carefully to each recording.'
      : 'Hello everyone, and welcome to today’s listening session. Please listen carefully to the following passage.';
    const instruction = speedInstruction(accent, 'normal', idx);
    const voiceName = 'exam-' + accent + '-' + crypto.randomUUID().slice(0, 8);
    statusEl.textContent = '正在为 ' + speaker + ' 生成考官音色…';
    try {
      const form = api.buildSpeechForm(text, instruction, '', null, '', { cfgScale: 1.8, seed: 41 + idx });
      const response = await fetch(api.speechUrl, { method: 'POST', body: form, signal: active.signal });
      if (!response.ok) throw new Error('合成失败（HTTP ' + response.status + '）');
      const clip = await api.longform.readPcm(response, api.longform.sampleRate * 20, active.signal);
      const blob = api.longform.wav([{ ...clip, start: 0 }], 0);
      const saveForm = new FormData();
      saveForm.append('name', voiceName);
      saveForm.append('ref_audio', blob, voiceName + '.wav');
      saveForm.append('ref_text', text);
      saveForm.append('description', instruction);
      const added = await fetch('/api/voices', { method: 'POST', body: saveForm, signal: active.signal });
      if (!added.ok) throw new Error('保存音色失败');
      const saved = await added.json().catch(() => ({}));
      const voiceId = typeof saved.id === 'string' && /^[a-z0-9._-]{1,128}$/iu.test(saved.id) ? saved.id : voiceName;
      await api.keepReference?.(voiceId, blob);
      await api.loadVoices();
      if (disposed) return;
      // Set the visible select before syncing to avoid carrying over its previous value.
      const select = (speaker === names[0] ? firstRow : rows.get(speaker))?.querySelector('select');
      if (select) select.value = '';
      assigned.set(speaker, voiceId);
      syncRoster();
      if (!api.getVoices().some(v => v.id === voiceId)) throw new Error('音色已保存，但暂时无法读回列表。请刷新音色库后选择。');
      statusEl.textContent = '已为 ' + speaker + ' 锁定独立考官音色。';
      api.toast('考官音色已生成并锁定。');
    } catch (error) {
      if (disposed) return;
      statusEl.textContent = active.signal.aborted ? '已停止生成考官音色。' : '生成考官音色失败：' + error.message;
      if (!active.signal.aborted) api.toast(error.message);
    } finally {
      anchor = null;
      if (!disposed) controls();
    }
  }

  const fileInput = q('file');
  q('import').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (file) await importScript({ file });
  };
  async function importScript({ file, text }) {
    if (synth || anchor) return api.toast('请先停止当前任务再导入。');
    try {
      if (file && (!/\.(?:txt|docx|srt|json)$/iu.test(file.name) || file.size > 10 * 1024 * 1024)) {
        throw new Error('请选择 10 MiB 以内的 TXT、DOCX、SRT 或 JSON 文件。');
      }
      if (typeof text !== 'string') {
        const result = api.importDocument ? await api.importDocument(file) :
          await core.api.json('/local/document-import?filename=' + encodeURIComponent(file.name), {
            method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' }
          });
        text = result.text;
      }
      if (/\.json$/iu.test(file?.name || '')) {
        // Text extraction intentionally flattens generic JSON arrays; preserve supported
        // listening arrays/segments by validating the original selected file.
        const raw = (await file.text()).replace(/^\uFEFF/u, '');
        try { parseInput(raw, true); text = raw; }
        catch { parseInput(text, true); }
      }
      const parsed = parseInput(text);
      if (!parsed.segments.length) throw new Error('文件没有可用听力台词。');
      if (scriptEl.value.trim() && scriptEl.value !== IELTS_SAMPLE && scriptEl.value !== TOEFL_SAMPLE &&
          scriptEl.value !== text && !await core.confirmDialog('导入将替换当前听力脚本，继续？')) return;
      scriptEl.value = text;
      syncRoster(parsed);
      api.toast('已导入 ' + parsed.segments.length + ' 句听力脚本。');
    } catch (error) { api.toast(error.message); }
  }

  function template(accent, sample) {
    accentSel.value = accent;
    scriptEl.value = sample;
    syncRoster();
  }
  q('tpl-ielts').onclick = () => template('uk', IELTS_SAMPLE);
  q('tpl-toefl').onclick = () => template('us', TOEFL_SAMPLE);
  scriptEl.oninput = core.debounce(() => { if (!disposed) syncRoster(); }, 150);
  shadowSel.onchange = controls;
  stopBtn.onclick = () => { synth?.abort(); anchor?.abort(); exporter?.abort(); };

  const fmtMs = ms => String(Math.floor(ms / 60000)).padStart(2, '0') + ':' +
    String(Math.floor(ms / 1000) % 60).padStart(2, '0');

  function highlightLine(index) {
    if (activeSegIndex === index) return;
    activeSegIndex = index;
    for (const row of linesEl.children) {
      const current = Number(row.dataset.idx) === index;
      row.classList.toggle('is-active', current);
      if (current) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    }
  }

  function jump(index) {
    const segment = currentPkg?.segments[index];
    if (!segment) return;
    attachAudio();
    highlightLine(index);
    audioEl.currentTime = segment.startMs / 1000;
    audioEl.play().catch(error => {
      if (error.name === 'AbortError') return;
      practiceQueue = [];
      api.toast('听力音频无法播放，请重新生成后再试。');
    });
  }

  function maskLine(text, masked) {
    text.classList.toggle('is-masked', masked);
    text.classList.remove('is-revealed');
    if (masked) text.setAttribute('aria-hidden', 'true');
    else text.removeAttribute('aria-hidden');
  }

  function renderTimeline(pkg) {
    activeSegIndex = -1;
    const nodes = pkg.segments.map((seg, idx) => {
      const txt = el('span', { class: 'els-text' }, seg.display);
      maskLine(txt, maskChk.checked);
      return el('button', { type: 'button', class: 'els-line', title: '播放第 ' + (idx + 1) + ' 句',
        'data-idx': idx, onclick: () => {
          practiceQueue = [];
          if (maskChk.checked) {
            const reveal = txt.classList.toggle('is-revealed');
            if (reveal) txt.removeAttribute('aria-hidden');
            else txt.setAttribute('aria-hidden', 'true');
          }
          jump(idx);
        }
      }, el('span', { class: 'els-time' }, fmtMs(seg.startMs) + '–' + fmtMs(seg.endMs)),
      el('span', { class: 'els-spk' }, seg.speaker), txt);
    });
    linesEl.replaceChildren(...nodes);
    playerBox.hidden = false;
    renderPractice();
  }

  function renderPractice() {
    practiceQueue = [];
    wrongSegments = [];
    blanks = [];
    scoreEl.textContent = '';
    retryBtn.disabled = true;
    practice.hidden = !dictation.checked;
    linesEl.hidden = dictation.checked;
    if (!dictation.checked) { practiceList.replaceChildren(); return; }
    const nodes = [];
    for (const [index, seg] of (currentPkg?.segments || []).entries()) {
      const targets = makeBlanks(seg.display);
      if (!targets.length) continue;
      const parts = [];
      let left = 0;
      for (const [slot, { from, to, value }] of targets.entries()) {
        parts.push(seg.display.slice(left, from));
        const answer = el('input', { type: 'text', class: 'els-blank', maxlength: '100',
          autocomplete: 'off', spellcheck: 'false', placeholder: '填空',
          'aria-label': '第 ' + (index + 1) + ' 句第 ' + (slot + 1) + ' 空' });
        const feedback = el('small', { class: 'els-feedback' });
        answer.oninput = () => {
          feedback.textContent = '';
          answer.removeAttribute('aria-invalid');
          scoreEl.textContent = '';
          wrongSegments = [];
          retryBtn.disabled = true;
        };
        answer.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) gradeButton.click(); };
        parts.push(el('span', { class: 'els-answer' }, answer, feedback));
        left = to;
        blanks.push({ input: answer, answer: value, feedback, index });
      }
      parts.push(seg.display.slice(left));
      const label = '播放第 ' + (index + 1) + ' 句';
      const play = el('button', { class: 'btn btn-sm', type: 'button', title: label,
        'aria-label': label, onclick: () => { practiceQueue = [index]; jump(index); } }, label);
      nodes.push(el('div', { class: 'els-practice-row', 'data-index': index }, play,
        el('span', { class: 'els-practice-text' }, parts)));
    }
    practiceList.replaceChildren(...nodes);
    gradeButton.disabled = !blanks.length;
    if (!blanks.length) scoreEl.textContent = '这些句子没有可挖空的英文单词或数字。';
  }

  dictation.onchange = renderPractice;
  maskChk.onchange = () => {
    for (const value of linesEl.querySelectorAll('.els-text')) maskLine(value, maskChk.checked);
  };
  gradeButton.onclick = () => {
    const score = gradeBlankAnswers(blanks.map(({ input, answer, index }) => ({ value: input.value, answer, index })));
    score.results.forEach((correct, i) => {
      const { input, answer, feedback } = blanks[i];
      input.setAttribute('aria-invalid', String(!correct));
      feedback.textContent = correct ? '正确' : '答案：' + answer;
      feedback.classList.toggle('is-correct', correct);
      feedback.classList.toggle('is-incorrect', !correct);
    });
    wrongSegments = score.wrongSegments;
    retryBtn.disabled = !wrongSegments.length;
    scoreEl.textContent = '正确率 ' + score.percent + '%（' + score.correct + '/' + score.total + '）';
  };
  retryBtn.onclick = () => {
    if (!wrongSegments.length) return;
    practiceQueue = [...wrongSegments];
    jump(practiceQueue[0]);
  };

  audioEl.addEventListener('timeupdate', () => {
    if (!currentPkg) return;
    const position = audioEl.currentTime * 1000;
    if (practiceQueue.length) {
      const current = currentPkg.segments[practiceQueue[0]];
      if (position >= current.endMs - 18) {
        practiceQueue.shift();
        if (practiceQueue.length) jump(practiceQueue[0]);
        else audioEl.pause();
      }
      return;
    }
    if (loopChk.checked && activeSegIndex >= 0) {
      const current = currentPkg.segments[activeSegIndex];
      const repeatAt = currentPkg.shadowing === 'off' ? current.endMs : current.practiceEndMs;
      if (position >= repeatAt - 18) {
        audioEl.currentTime = current.startMs / 1000;
        return;
      }
    }
    const next = currentPkg.segments.findIndex(seg => position >= seg.startMs && position < seg.practiceEndMs);
    if (next >= 0) highlightLine(next);
  });

  goBtn.onclick = async () => {
    if (synth || anchor) return;
    let parsed;
    try { parsed = parseInput(scriptEl.value); }
    catch (error) { api.toast('听力脚本无法读取：' + error.message); return; }
    if (!parsed.segments.length) return api.toast('请先输入或载入听力脚本。');
    syncRoster(parsed);
    const active = synth = new AbortController();
    controls();
    const accent = accentSel.value;
    const speed = speedSel.value;
    const shadow = shadowSel.value;
    const pauseMs = Math.round(Math.max(200, Math.min(3000, Number(pauseInput.value) || 700)));
    const mappings = new Map([...voiceArea.querySelectorAll('[data-speaker]')].map(row =>
      [row.dataset.speaker, row.querySelector('select').value]));
    const voicePlan = createSpeakerPlan(parsed.segments, mappings);
    const processed = [];
    const anchors = new Map();
    const rate = api.longform.sampleRate;
    const maxSamples = api.longform.maxSamples || rate * 1200;
    let audioCount = 0;
    try {
      for (const [i, seg] of parsed.segments.entries()) {
        active.signal.throwIfAborted();
        const { index: speakerIndex, voiceId: voice } = voicePlan[i];
        const instruction = speedInstruction(accent, speed, speakerIndex);
        statusEl.textContent = '正在合成第 ' + (i + 1) + ' / ' + parsed.segments.length + ' 句（' + seg.speaker + '）…';
        const reference = !voice && anchors.get(seg.speaker);
        const form = api.buildSpeechForm(seg.spoken, instruction, voice,
          reference?.audio || null, reference?.text || '', { cfgScale: 1.6, seed: 42 + speakerIndex });
        const res = await fetch(api.speechUrl, { method: 'POST', body: form, signal: active.signal,
          headers: { 'X-VoiceTrack-Spoken': '1' } });
        if (!res.ok) throw new Error('合成失败（HTTP ' + res.status + '）');
        const budget = maxSamples - audioCount;
        if (budget <= 0) throw new Error('生成时长已超过 20 分钟，请分组生成。');
        const clip = await api.longform.readPcm(res, Math.min(rate * 30, budget), active.signal);
        const cleaned = api.longform.processClip({ ...clip, text: seg.display, speaker: seg.speaker, spoken: seg.spoken },
          { trimSilence: true, normalize: true, fadeMs: 12 });
        processed.push(cleaned);
        audioCount += cleaned.samples;
        const trial = !voice && !reference && cleaned.samples >= rate * 1.5 && cleaned.samples <= rate * 15
          ? cleaned.chunks[0] : null;
        if (trial && new Int16Array(trial.buffer, trial.byteOffset, trial.byteLength / 2)
          .some((value, i) => i % 8 === 0 && Math.abs(value) > 160)) {
          let text = seg.spoken;
          const spoken = res.headers.get('x-voicetrack-spoken');
          if (spoken) try { text = new TextDecoder().decode(Uint8Array.from(atob(spoken), c => c.charCodeAt(0))) || text; }
          catch { /* Keep the original when no spoken-track header is available. */ }
          const clipFile = api.longform.wav([{ ...cleaned, start: 0 }], 0);
          anchors.set(seg.speaker, { text, audio: new File([clipFile], 'speaker.wav', { type: 'audio/wav' }) });
        }
      }
      active.signal.throwIfAborted();
      const positioned = positionClips(processed, { rate, pauseMs, shadow, maxSamples });
      const { completed, entries, tailSamples, samples } = positioned;
      const silence = tailSamples ? [{ samples: tailSamples, gapBefore: 0, chunks: [new Uint8Array(tailSamples * 2)] }] : [];
      const wav = api.longform.wav(completed.concat(silence), 0);
      const srt = api.longform.srt(completed, { maxLineChars: 64 });
      const voicesUsed = [...mappings.values()].filter(Boolean).join(' / ');
      detachAudio();
      currentWav = wav;
      currentSrt = srt;
      currentPkg = { format: 'voicetrack-listening/v2', title: parsed.title, accent, speed, sampleRate: rate,
        pauseMs, shadowing: shadow, totalDurationMs: Math.floor(samples * 1000 / rate), segments: entries, questions: parsed.questions };
      attachAudio();
      renderTimeline(currentPkg);
      const saved = await api.saveOutput?.({ title: parsed.title + ' (' + accent.toUpperCase() + ')', source: '英语听力',
        voice: voicesUsed || (accent === 'uk' ? 'British RP' : 'General American'),
        text: entries.map(seg => seg.display).join(' ').slice(0, 200), durationSec: samples / rate,
        format: 'wav', audioBlob: wav, srtText: srt });
      statusEl.textContent = '完成：共 ' + entries.length + ' 句，总长 ' + (samples / rate).toFixed(1) +
        ' 秒。' + (saved?.srtFailed ? '音频已归档，字幕未保存，请下载 SRT。'
          : saved ? '已归档至「成品库」。' : '未归档，请下载音频和字幕。');
    } catch (error) {
      if (disposed) return;
      statusEl.textContent = active.signal.aborted ? '已停止生成。' : '失败：' + error.message;
      if (!active.signal.aborted) api.toast('听力生成失败：' + error.message);
    } finally {
      synth = null;
      if (!disposed) controls();
    }
  };

  dlWav.onclick = async () => {
    if (!currentWav || exporter) return;
    const source = currentWav;
    const preset = masterSel.value;
    if (preset === 'raw') return api.downloadBlob(source, 'listening.wav');
    const active = exporter = new AbortController();
    controls();
    try {
      const form = new FormData();
      form.set('format', 'wav');
      form.set('options', JSON.stringify({ preset }));
      form.set('voice', source, 'listening.wav');
      const response = await core.api('/local/master', { method: 'POST', body: form, signal: active.signal });
      const rendered = await response.blob();
      active.signal.throwIfAborted();
      api.downloadBlob(rendered, 'listening-master.wav');
      const lufs = Number.parseFloat(response.headers.get('x-voicetrack-measured-lufs'));
      const peak = Number.parseFloat(response.headers.get('x-voicetrack-true-peak-dbtp'));
      api.toast(Number.isFinite(lufs) && Number.isFinite(peak) ?
        '已导出母带 WAV · ' + lufs.toFixed(1) + ' LUFS · 峰值 ' + peak.toFixed(1) + ' dBTP' :
        '已导出母带 WAV，原字幕与时间轴仍可配套使用。');
    } catch (error) { if (!active.signal.aborted) api.toast(error.message); }
    finally { exporter = null; if (!disposed) controls(); }
  };
  dlSrt.onclick = () => {
    if (currentSrt) api.downloadBlob(new Blob([currentSrt], { type: 'text/plain;charset=utf-8' }), 'listening.srt');
  };
  dlJson.onclick = () => {
    if (currentPkg) api.downloadBlob(new Blob([JSON.stringify(currentPkg, null, 2) + '\n'],
      { type: 'application/json;charset=utf-8' }), 'listening-timeline.json');
  };

  scriptEl.value = IELTS_SAMPLE;
  syncRoster();
  const offPage = bus.on('page:changed', page => {
    if (page === 'plugin:english-listening-studio') { syncRoster(); attachAudio(); }
    else detachAudio();
  });
  const offVoices = bus.on('voices:changed', () => syncRoster());
  const offDrop = bus.on('listening:from-drop', async payload => {
    api.switchTab('plugin:english-listening-studio');
    await importScript(payload);
  });
  return { dispose() {
    disposed = true;
    synth?.abort();
    anchor?.abort();
    exporter?.abort();
    offPage();
    offVoices();
    offDrop();
    detachAudio();
  } };
});
