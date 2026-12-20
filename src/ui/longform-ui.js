'use strict';

function generatedAudio(player) {
  let url = '';
  const panel = player.closest('[data-panel]');
  VoiceTrackCore.bus.on('page:changed', () => { if (panel?.hidden) player.pause(); });
  function clear() {
    player.pause();
    player.removeAttribute('src');
    player.load();
    player.hidden = true;
    if (url) VoiceTrackCore.blobRegistry.revoke(url);
    url = '';
  }
  function listen(blob) {
    clear();
    url = VoiceTrackCore.blobRegistry.create(blob, "audio");
    player.src = url;
    player.hidden = false;
    if (!panel?.hidden) player.play().catch(error => {
      if (error.name !== 'AbortError' && player.src === url) VoiceTrackCore.toast('音频无法播放，请检查成品或重新生成。');
    });
  }
  return { clear, listen };
}

function downloadBlob(blob, filename) {
  const anchor = document.createElement('a');
  const url = VoiceTrackCore.blobRegistry.create(blob, "audio");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => VoiceTrackCore.blobRegistry.revoke(url), 1000);
}

function bindLongform() {
  const STORAGE_KEY = 'voicetrack.longform.jobId';
  const api = '/api/v1/jobs';
  const text = $('b-text');
  const file = $('b-file');
  const instruction = $('b-inst');
  const voice = $('b-voice');
  const gap = $('b-gap');
  const go = $('b-go');
  const full = $('b-full');
  const stop = $('b-stop');
  const player = $('b-player');
  const playAll = $('b-play');
  const wave = $('b-wav');
  const mp3 = $('b-mp3');
  const subtitles = $('b-srt');
  const polish = $('b-polish');
  const master = VoiceTrackMaster.bind($('b-master'));
  const srtMax = $('b-srt-max');
  const progress = $('b-progress');
  const status = $('b-status');
  const list = $('b-list');
  const copyInstruction = $('b-use-design');
  const lockVoice = $('b-lock-voice');
  const saveDraft = $('b-draft');
  let pieces = [];
  let rows = [];
  let job = null;
  let jobPieces = [];
  let jobKey = '';
  let planTimer, planGeneration = 0;
  let plan = null;
  let materialsChanged = false;
  let submitting = false;
  let locking = false;
  let importing = false;
  let pollTimer = null;
  const { clear: clearPlayer, listen } = generatedAudio(player);
  let name = 'breeze-单音色长文';

  const isBusy = () => Boolean(job && (job.state === 'queued' || job.state === 'running'));

  function inputs() {
    return { text: text.value, instruction: instruction.value.trim(), voiceId: voice.value, pauseMs: Number(gap.value) };
  }

  function settingsKey() {
    return JSON.stringify(inputs());
  }

  function sameSettings() {
    return Boolean(job) && jobKey === settingsKey();
  }

  function canResume() {
    return sameSettings() && ['canceled', 'failed', 'interrupted'].includes(job.state);
  }

  async function req(route, options) {
    const response = await fetch(route, options);
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || '请求失败。');
    }
    return response;
  }

  function partialUrl(ext) {
    const params = new URLSearchParams();
    if (polish?.checked) params.set('polish', '1');
    const maxChars = Number(srtMax?.value || 0);
    if (ext === 'srt' && maxChars > 0) params.set('maxChars', String(maxChars));
    const query = params.toString();
    return api + '/' + job.id + '/partial/chapter.' + ext + (query ? '?' + query : '');
  }

  function buildSpec() {
    const settings = inputs();
    return {
      title: name, workspace: 'longform', source: settings.text, mode: 'novel',
      pauseMs: settings.pauseMs, includeSpeakers: false,
      roles: [{ id: 'narrator', name: '旁白', voiceId: settings.voiceId, instruction: settings.instruction }],
      segments: pieces.map(line => ({ speakerId: 'narrator', text: line }))
    };
  }

  function schedulePlan() {
    clearTimeout(planTimer);
    const generation = ++planGeneration;
    plan = null;
    if (!job || isBusy() || submitting || importing || locking || !pieces.length ||
        (sameSettings() && !materialsChanged)) return;
    go.disabled = true;
    go.textContent = '核对录音…';
    planTimer = setTimeout(async () => {
      try {
        const result = await (await req(api + '/' + job.id + '/plan', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(buildSpec())
        })).json();
        if (generation !== planGeneration) return;
        plan = result;
        const reused = new Set(plan.readySegments);
        const changed = pieces.map((_, i) => i + 1).filter(i => !reused.has(i - 1));
        const count = changed.length;
        const detail = count && reused.size ? '（第 ' + changed.slice(0, 8).join('、') + (count > 8 ? ' 等' : '') + ' 段）' : '';
        const reason = plan.modelChanged ? '已更换模型。' : plan.legacy ? '旧工程缺少录音参数，首次更新需全部重录。' : '';
        $('b-plan').textContent = reason + '沿用 ' + reused.size + ' 段，重录 ' + count + ' 段' + detail;
        go.textContent = count ? (reused.size ? '只重录 ' + count + ' 段' : '重新生成') : '更新音频和字幕';
        go.disabled = !count && sameSettings() && job.state === 'complete';
        if (go.disabled) go.textContent = '已生成';
        if (plan.legacy || plan.modelChanged || !reused.size) rows.forEach(({ redo }) => { redo.hidden = true; });
        full.hidden = !reused.size;
      } catch (error) {
        if (generation !== planGeneration) return;
        $('b-plan').textContent = '未能核对上次录音。' + error.message;
        go.textContent = '重试核对';
        go.disabled = false;
      }
    }, 220);
  }

  function refresh() {
    try {
      pieces = BreezeLongform.splitScript(text.value);
      $('b-plan').textContent = pieces.length ? '将分为 ' + pieces.length + ' 段（生成进度自动保存在本机）' : '请导入 TXT 或输入脚本。';
    } catch (error) {
      pieces = [];
      $('b-plan').textContent = error.message;
    }
    const running = isBusy() || submitting || locking;
    const controls = [text, file, instruction, voice, gap, copyInstruction];
    controls.forEach(control => { control.disabled = running || importing; });
    if (lockVoice) {
      lockVoice.hidden = Boolean(voice.value) || !instruction.value.trim();
      lockVoice.disabled = running || importing;
    }
    go.disabled = running || importing || !pieces.length || (sameSettings() && job.state === 'complete');
    full.hidden = !job || running || importing || !pieces.length;
    stop.disabled = submitting || !isBusy();
    saveDraft.disabled = importing || !pieces.length;
    go.textContent = canResume() ? '继续生成' : sameSettings() ? '已生成' : job ? '重新生成' : '开始生成';

    const matches = sameSettings();
    const hasAudio = matches && Boolean(job.hasPrefix);
    wave.disabled = subtitles.disabled = playAll.disabled = !hasAudio;
    if (mp3) mp3.disabled = !hasAudio;
    const stale = Boolean(job) && !matches && !submitting;
    list.hidden = progress.hidden = stale;
    if (stale) {
      if (!player.hidden) clearPlayer();
      status.textContent = '文稿或配音设置已更改。生成后可试听并导出新稿。';
    } else if (job && !submitting) showProgress();
    else if (submitting) status.textContent = '正在提交任务…';
    schedulePlan();
  }

  function makeRows(segmentTexts) {
    jobPieces = segmentTexts.slice();
    rows = jobPieces.map((piece, index) => {
      const row = document.createElement('li');
      const line = document.createElement('span');
      line.className = 'longform-line';
      line.textContent = piece;
      const note = document.createElement('span');
      note.className = 'longform-note';
      const preview = document.createElement('button');
      preview.type = 'button';
      preview.className = 'btn btn-sm';
      preview.textContent = '试听';
      preview.setAttribute('aria-label', '试听第 ' + (index + 1) + ' 段');
      preview.onclick = async () => {
        if (!sameSettings()) return;
        const current = job.id;
        try {
          const blob = await (await req(api + '/' + job.id + '/preview/' + index)).blob();
          if (job?.id === current && sameSettings()) listen(blob);
        } catch (error) { toast(error.message); }
      };
      const redo = document.createElement('button');
      redo.type = 'button';
      redo.className = 'btn btn-sm btn-ghost';
      redo.textContent = '重录';
      redo.setAttribute('aria-label', '重录第 ' + (index + 1) + ' 段');
      redo.onclick = () => startOrUpdate(index);
      row.append(line, note, preview, redo);
      return { row, note, preview, redo };
    });
    list.replaceChildren(...rows.map(entry => entry.row));
  }

  function showProgress(overrideMessage) {
    if (!sameSettings()) {
      if (overrideMessage) status.textContent = overrideMessage;
      return;
    }
    const readySet = new Set(job.readySegments || []);
    const total = jobPieces.length || job.total || 1;
    const doneCount = readySet.size;
    progress.max = total;
    progress.value = doneCount;

    let msg = overrideMessage;
    if (!msg) {
      if (job.state === 'running' && job.currentSegment) {
        msg = '已完成 ' + doneCount + ' / ' + total + ' 段，正在生成第 ' + job.currentSegment + ' 段';
      } else if (job.state === 'queued') {
        msg = '排队等待推理中…（已完成 ' + doneCount + ' / ' + total + ' 段）';
      } else if (job.state === 'complete') {
        msg = '全部 ' + total + ' 段已生成。' + (job.archiveWarning || '可随时试听或导出。');
      } else if (job.state === 'canceled') {
        msg = '已停止，已保留 ' + doneCount + ' 个完整片段。';
      } else if (job.state === 'failed') {
        msg = '生成失败：' + (job.error || '未知错误') + '（已保留 ' + doneCount + ' 个完整片段）';
      } else {
        msg = '已完成 ' + doneCount + ' / ' + total + ' 段，点击「继续生成」接着处理。';
      }
    }
    status.textContent = msg;

    const currentIdx = job.state === 'running' && job.currentSegment ? job.currentSegment - 1 : -1;
    const busyNow = isBusy() || submitting;
    rows.forEach(({ note, preview, redo }, index) => {
      const done = readySet.has(index);
      preview.hidden = !done;
      redo.hidden = !done || busyNow || !sameSettings();
      note.textContent = done ? '已完成' : index === currentIdx ? '生成中' : '待生成';
    });
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (isBusy()) {
      const id = job.id;
      pollTimer = setTimeout(() => poll(id), 750);
    }
  }

  async function poll(id) {
    try {
      const next = await (await req(api + '/' + id)).json();
      if (!job || job.id !== id || submitting) return;
      job = next;
      if (!isBusy()) setStatus('ok', '就绪');
      refresh();
    } catch (error) {
      if (!job || job.id !== id || submitting) return;
      showProgress('暂时无法读取进度：' + error.message);
    }
    schedulePoll();
  }

  async function startOrUpdate(redoSegment = null, force = false) {
    if (QuickSpeech.busy()) { toast('已有合成任务，完成或停止后再生成。'); return; }
    if (importing || submitting || locking || isBusy() || !pieces.length) return;
    if (voice.selectedOptions[0]?.dataset.missing) return toast('原音色缺失，请重新选择后再生成。');
    if (redoSegment !== null && !sameSettings()) return;
    if (!force && job && (!sameSettings() || materialsChanged) && !plan) return schedulePlan();
    const spec = buildSpec();
    if (redoSegment !== null) spec.segments[redoSegment].seed = Math.floor(Math.random() * 999999) + 1;
    const resuming = !force && redoSegment === null && !materialsChanged && canResume();
    const revising = Boolean(job) && !force && (!plan || plan.readySegments.length > 0) &&
      !plan?.modelChanged && !plan?.legacy;
    if (revising && !resuming) spec.incremental = true;
    const route = resuming ? (api + '/' + job.id + '/resume')
      : revising ? (api + '/' + job.id)
      : api;
    const method = revising && !resuming ? 'PATCH' : 'POST';
    const headers = { 'Content-Type': 'application/json' };
    if (!revising && !resuming) headers['Idempotency-Key'] = crypto.randomUUID();

    submitting = true;
    clearPlayer();
    QuickSpeech.resetPlayback();
    $('b-result').hidden = false;
    refresh();
    setStatus('busy', '正在生成长文');

    let errMsg;
    try {
      const res = await req(route, {
        method,
        headers,
        body: resuming ? undefined : JSON.stringify(redoSegment === null ? spec : { ...spec, redoSegment })
      });
      job = await res.json();
      jobKey = settingsKey();
      materialsChanged = false;
      if (!resuming) makeRows(spec.segments.map(segment => segment.text));
      try { localStorage.setItem(STORAGE_KEY, job.id); } catch (e) {}
    } catch (error) {
      errMsg = error.message;
      setStatus('ok', '就绪');
    } finally {
      submitting = false;
      refresh();
      if (errMsg) showProgress(errMsg);
      schedulePoll();
    }
  }

  async function restoreLastJob() {
    let lastId = '';
    try { lastId = localStorage.getItem(STORAGE_KEY) || ''; } catch (e) {}
    if (!lastId) return;
    try {
      const res = await fetch(api + '/' + lastId + '/project');
      if (!res.ok) {
        try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
        return;
      }
      const { chapter: spec, editor: meta, job: record } = await res.json();
      if (!spec || spec.roles?.length !== 1 || spec.roles[0]?.id !== 'narrator') return;
      if (text.value.trim()) return; // Don't overwrite if user already typed.
      showProject({ chapter: spec, editor: meta, job: record });
    } catch (e) { /* Ignore offline/missing history on initial boot. */ }
  }

  VoiceTrackCore.bus.on('voices:changed', refresh);
  for (const event of ['lexicon:changed', 'models:changed']) {
    VoiceTrackCore.bus.on(event, () => {
      if (job) materialsChanged = true;
      refresh();
    });
  }
  text.addEventListener('input', refresh);
  instruction.addEventListener('input', refresh);
  voice.addEventListener('change', refresh);
  gap.addEventListener('change', refresh);
  copyInstruction.onclick = () => {
    const description = $('d-inst').value.trim();
    if (!description) { toast('请先在「快速配音 → 文字捏声」填写描述或套用预设。'); return; }
    instruction.value = description;
    refresh();
  };

  if (lockVoice) {
    lockVoice.onclick = async () => {
      const desc = instruction.value.trim();
      if (!desc || locking || isBusy()) return;
      locking = true;
      lockVoice.textContent = '正在生成并锁定音色…';
      refresh();
      try {
        const isLatin = /[A-Za-z]/.test(desc) && !/[\p{Script=Han}]/u.test(desc);
        const refText = isLatin
          ? 'Good morning. Today we are going to read this passage clearly at a steady, natural pace.'
          : '天色渐亮，窗外传来轻轻的脚步声。我们先到门口看看，再决定往哪里走。';
        const signal = AbortSignal.timeout(180000);
        const response = await req('/api/speech', {
          method: 'POST', body: QuickSpeech.buildSpeechForm(refText, desc, '', null, ''), signal,
          headers: { 'X-VoiceTrack-Spoken': '1' }
        });
        const clip = await BreezeLongform.readPcm(response, BreezeLongform.sampleRate * 30, signal);
        const wav = BreezeLongform.wav([{ ...clip, start: 0 }], 0);
        const displayName = '长文锁定-' + new Date().toTimeString().slice(0, 5).replace(':', '');
        const fd = new FormData();
        fd.append('ref_audio', wav, 'locked.wav');
        fd.append('ref_text', QuickSpeech.spokenText(response, refText));
        fd.append('description', desc.slice(0, 1000));
        fd.append('metadata', JSON.stringify({ display_name: displayName }));
        fd.append('name', 'longform-' + crypto.randomUUID().slice(0, 8));
        const savedVoice = await (await req('/api/voices', { method: 'POST', body: fd, signal })).json();
        await loadVoices();
        if (savedVoice?.id) {
          voice.value = savedVoice.id;
          instruction.value = '';
          toast('已将音色锁定为「' + displayName + '」，多段长文不会再音色漂移。');
        }
      } catch (error) {
        toast('锁定音色失败：' + error.message);
      } finally {
        locking = false;
        lockVoice.textContent = '先将此描述锁定为固定音色（防漂移）';
        refresh();
      }
    };
  }

  file.onchange = async () => {
    const script = QuickSpeech.fileOf(file);
    if (!script) return;
    importing = true;
    file.disabled = true;
    refresh();
    try {
      const isDraft = /\.json$/i.test(script.name);
      if (!isDraft && !/\.txt$/i.test(script.name)) throw new Error('请选择 .txt 或 Breeze 配音草稿 .json 文件。');
      const maxSize = isDraft ? BreezeLongform.maxDraftBytes : 4 * BreezeLongform.maxChars + 3;
      if (script.size > maxSize) throw new Error('文件太大，请拆成多个文件。');
      let value;
      try { value = new TextDecoder('utf-8', { fatal: true }).decode(await script.arrayBuffer()); }
      catch (error) { throw new Error('无法读取文件，请另存为 UTF-8 后重试。'); }
      if (isDraft) {
        const draft = BreezeLongform.decodeDraft(value);
        text.value = draft.text;
        instruction.value = draft.instruction;
        gap.value = String(draft.pauseMs);
        restoreVoiceSelection(voice, draft.voiceId);
        if (voice.selectedOptions[0]?.dataset.missing) toast('草稿中的参考音色不在当前音色库，请重新选择。');
      } else {
        if (!BreezeLongform.splitScript(value).length) throw new Error('TXT 中没有可合成的台词。');
        text.value = value;
      }
      name = script.name.replace(/(?:\.breeze-project)?\.json$|\.txt$/i, '').trim() || 'breeze-单音色长文';
    } catch (error) {
      toast(error.message);
    } finally {
      file.value = '';
      importing = false;
      file.disabled = false;
      refresh();
    }
  };

  saveDraft.onclick = () => {
    try {
      const draft = BreezeLongform.encodeDraft(inputs());
      downloadBlob(new Blob([draft], { type: 'application/json' }), name + '.breeze-project.json');
    } catch (error) {
      toast(error.message);
    }
  };

  stop.onclick = async () => {
    if (!job || !isBusy() || submitting) return;
    clearTimeout(pollTimer);
    submitting = true;
    refresh();
    try {
      job = await (await req(api + '/' + job.id + '/cancel', { method: 'POST' })).json();
      setStatus('ok', '就绪');
    } catch (error) { toast(error.message); }
    finally {
      submitting = false;
      refresh();
      schedulePoll();
    }
  };

  async function downloadOutput(ext) {
    if (!job) return;
    const safeName = (name || 'breeze-单音色长文').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'breeze-单音色长文';
    try {
      const blob = await exportOutput(ext);
      downloadBlob(blob, safeName + '.' + ext);
    } catch (error) { toast(error.message); }
  }

  function exportOutput(ext) {
    if (!master.enabled()) return req(partialUrl(ext)).then(res => res.blob());
    const wav = partialUrl('wav');
    const srt = partialUrl('srt');
    return master.exportAudio(ext, { wav: () => req(wav).then(res => res.blob()), srt: () => req(srt).then(res => res.text()) });
  }

  playAll.onclick = async () => {
    if (!sameSettings()) return;
    const current = job.id;
    try {
      const blob = await exportOutput('wav');
      if (job?.id === current && sameSettings()) listen(blob);
    } catch (error) { toast(error.message); }
  };
  wave.onclick = () => downloadOutput('wav');
  if (mp3) mp3.onclick = () => downloadOutput('mp3');
  subtitles.onclick = () => downloadOutput('srt');
  go.onclick = () => startOrUpdate(null);
  full.onclick = () => startOrUpdate(null, true);

  refresh();
  function showProject({ chapter: spec, editor: meta, job: record }) {
    clearPlayer();
    const role = spec.roles[0];
    text.value = meta?.source || spec.segments.map(s => s.text).join('\n');
    instruction.value = role.instruction || '';
    gap.value = String(spec.pauseMs ?? 500);
    restoreVoiceSelection(voice, role.voiceId);
    name = meta?.title || record.title || 'breeze-单音色长文';
    job = record;
    materialsChanged = record.state === 'complete';
    jobKey = JSON.stringify({ ...inputs(), voiceId: role.voiceId || '' });
    makeRows(spec.segments.map(s => s.text));
    $('b-result').hidden = false;
    refresh();
    schedulePoll();
  }

  const origin = {
    busy: () => importing || submitting || locking || isBusy(),
    dirty: () => job ? !sameSettings() : Boolean(text.value.trim() || instruction.value.trim()),
    show(project, index) {
      showProject(project);
      try { localStorage.setItem(STORAGE_KEY, job.id); } catch (e) {}
      if (index === undefined) return;
      const { source, ranges } = project.editor;
      const { start, end } = VoiceTrackChapter.restoreDocument(source, project.chapter.segments, ranges).segments[index];
      text.focus();
      text.setSelectionRange(start, end);
      text.scrollIntoView({ block: 'center' });
    }
  };
  return { restoreLastJob, origin };
}
