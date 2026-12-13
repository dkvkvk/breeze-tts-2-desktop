'use strict';
VoiceTrackPlugins.register('ai-director', async function (root, api) {
  if (!api.core?.api) {
    root.textContent = '当前桌面端缺少工程管理组件。请先升级声轨工坊，再打开 AI 导演，已有工程无需删除。';
    return;
  }
  const load = name => import(api.apiBase.replace(/\/api$/, '/assets/') + name + '.js?v=' + encodeURIComponent(api.version || '3.1.0'));
  const [{ bindProvider }, { paintShots, arrange }, { bindExport }, { createSynthesis }, { projectRequests }, { bindReview }] =
    await Promise.all(['provider', 'shots', 'export', 'synthesis', 'projects', 'review'].map(load));
  const core = api.core;
  const q = sel => root.querySelector(sel);
  const styleEl = q('#aid-style');
  const autoLockEl = q('#aid-auto-lock');
  const articleEl = q('#aid-article');
  const charCountEl = q('#aid-char-count');
  const dropzone = q('#aid-dropzone');
  const fileInput = q('#aid-file-input');
  const statusEl = q('#aid-status');
  const stopBtn = q('#aid-stop');
  const emptyEl = q('#aid-empty');
  const boardEl = q('#aid-board');
  const boardTitle = q('#aid-board-title');
  const boardMeta = q('#aid-board-meta');
  const progWrap = q('#aid-prog-wrap');
  const progFill = q('#aid-prog-fill');
  const stepProg = q('#aid-step-progress');
  const resumeBtn = q('#aid-synth-resume');
  const castSummaryEl = q('#aid-cast-summary');
  const castEl = q('#aid-cast');
  const shotsEl = q('#aid-shots');
  const toggleAllBtn = q('#aid-toggle-all');
  const resultEl = q('#aid-result');
  const playerEl = q('#aid-player');
  const master = api.master?.bind(q('#aid-master'));
  const projectSelect = q('#aid-projects');
  const projectTitle = q('#aid-project-title');
  const projectStatus = q('#aid-project-status');
  const reviewBox = q('#aid-review');
  const undoReview = q('#aid-review-undo');

  const SAMPLE_ARTICLE = [
    '暴雨后的旧书店安静得只剩挂钟滴答作响。柜台后，老板林默缓缓合上一本泛黄的笔记本。',
    '门铃突然响起，浑身湿透的苏晴冲进门来，急切地问：“老板，十年前寄存在这里的那盒磁带，还在吗？”',
    '林默抬起头，沉默了两秒，轻轻叹了口气：“你终于还是来了。其实昨天晚上，有人也来找过它。”',
    '苏晴脸色一变，压低声音说：“是谁？他们是不是已经知道里面的内容了？”'
  ].join('\n\n');

  let storyboard = null;
  let shotClips = []; // { clip, blob, durSec, error }
  const expandedSet = new Set();
  const selection = new Set();
  let finalWav = null;
  let finalSrt = '';
  let finalTracks = [];
  let finalSamples = 0;
  let finalUrl = null;
  let abortCtrl = null;
  let previewAudio = null;
  let playingIdx = -1;
  let previewObjectUrl = '';
  const sessionLockedVoices = new Map();
  let project = null;
  let previousReview = null;
  let takes = {};
  let saveTimer;
  let pendingEdit = false;
  let saving = Promise.resolve();
  let busy = false;
  let dead = false;

  function freshIds(board) {
    return { ...board, shots: board.shots.map(shot => ({ ...shot, id: crypto.randomUUID() })) };
  }

  const projectRequest = projectRequests(api.apiBase, core);
  function projectRoute() { return '/projects/' + project.id; }
  function shotRoute(shot) { return projectRoute() + '/shots/' + shot.id; }
  function snapshot() {
    return { title: projectTitle.value, article: articleEl.value, style: styleEl.value,
      autoLock: autoLockEl.checked, board: storyboard, previous: previousReview };
  }

  function flush() {
    clearTimeout(saveTimer);
    saving = saving.catch(() => {}).then(async () => {
      while (pendingEdit && !dead) {
        pendingEdit = false;
        projectStatus.textContent = '保存中…';
        try {
          const body = snapshot();
          if (project) {
            const updated = await projectRequest(projectRoute(), 'PUT', { ...body, revision: project.revision });
            project.revision = updated.revision;
            const option = Array.from(projectSelect.options).find(item => item.value === project.id);
            if (option) option.textContent = updated.title;
          } else {
            const created = await projectRequest('/projects', 'POST', body);
            project = { id: created.id, revision: created.revision };
            projectSelect.replaceChildren(new Option(created.title, created.id));
            projectSelect.disabled = busy;
            projectSelect.value = created.id;
            q('#aid-project-delete').disabled = busy;
          }
          projectStatus.textContent = '已保存';
        } catch (error) {
          pendingEdit = true;
          projectStatus.textContent = '保存失败：' + error.message;
          throw error;
        }
      }
    });
    return saving;
  }

  function changed() {
    pendingEdit = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => flush().catch(() => {}), 220);
  }

  function activeTake(shotId) {
    const group = takes[shotId];
    return group?.takes.find(take => take.id === group.locked) || group?.takes[0];
  }

  function usable(index) {
    const info = shotClips[index];
    const shot = storyboard?.shots[index];
    const take = info?.take;
    return info?.clip && shot && info.shotId === shot.id && take?.text === shot.text && take.speaker === shot.speaker &&
      take.voiceId === (storyboard.cast.find(role => role.name === shot.speaker)?.voiceId || '');
  }

  async function takeBlob(shot, takeId, signal) {
    const response = await fetch(api.apiBase + shotRoute(shot) + '/takes/' + takeId, { signal });
    if (!response.ok) throw new Error('找不到保存的单镜 WAV。');
    return response.blob();
  }

  async function activateTake(index, shot, take, knownBlob) {
    const blob = knownBlob || await takeBlob(shot, take.id);
    const pcm = new Uint8Array(await blob.arrayBuffer(), 44);
    if (storyboard?.shots[index]?.id !== shot.id) return;
    const clip = { chunks: [pcm], samples: pcm.byteLength / 2 };
    shotClips[index] = { shotId: shot.id, take, clip, blob, durSec: take.duration, error: '' };
    if (usable(index) && autoLockEl.checked && !take.voiceId && take.duration >= 1.5 && !sessionLockedVoices.has(take.speaker)) {
      sessionLockedVoices.set(take.speaker, { blob, text: take.spokenText || take.text });
    }
  }

  function detachFinalPlayer() {
    playerEl.pause();
    playerEl.removeAttribute('src');
    playerEl.load();
    if (finalUrl) core.blobRegistry.revoke(finalUrl);
    finalUrl = null;
  }

  function attachFinalPlayer() {
    if (finalUrl || !finalWav || root.closest('[data-panel]')?.hidden) return;
    finalUrl = core.blobRegistry.create(finalWav, root);
    playerEl.src = finalUrl;
  }

  function clearFinal() {
    resultEl.hidden = true;
    detachFinalPlayer();
    finalWav = null;
    finalSrt = '';
    finalTracks = [];
    finalSamples = 0;
  }

  async function loadBoard(board) {
    clearShotUrls();
    clearFinal();
    storyboard = board;
    undoReview.hidden = !previousReview;
    boardEl.hidden = !storyboard;
    emptyEl.hidden = Boolean(storyboard);
    if (!storyboard) return;
    const load = async worker => {
      for (let index = worker; index < board.shots.length && !dead; index += 4) {
        const shot = board.shots[index];
        const take = activeTake(shot.id);
        if (take) await activateTake(index, shot, take).catch(error => {
          shotClips[index] = { error: error.message };
        });
      }
    };
    await Promise.all(Array.from({ length: 4 }, (_, worker) => load(worker)));
    sessionLockedVoices.clear();
    if (autoLockEl.checked) {
      for (const [index, clip] of shotClips.entries()) {
        if (usable(index) && !clip.take.voiceId && clip.durSec >= 1.5 && !sessionLockedVoices.has(clip.take.speaker)) {
          sessionLockedVoices.set(clip.take.speaker, { blob: clip.blob, text: clip.take.spokenText || clip.take.text });
        }
      }
    }
    if (!dead) { renderBoard(); rebuildFinalMix(); }
  }

  async function showProject(record) {
    project = record ? { id: record.id, revision: record.revision } : null;
    projectTitle.value = record?.title || '';
    articleEl.value = record?.article ?? '';
    styleEl.value = record?.style || 'audiobook';
    autoLockEl.checked = record?.autoLock !== false;
    previousReview = record?.previous || null;
    takes = record?.media || {};
    pendingEdit = false;
    review.dismiss();
    projectSelect.value = record?.id || '';
    projectStatus.textContent = record ? '已保存' : '直接输入即可自动建立工程';
    updateCharCount();
    setStage(record?.board ? 'plan' : 'input', '');
    await loadBoard(record?.board || null);
  }

  async function history(selected) {
    const { projects } = await projectRequest('/projects');
    projectSelect.replaceChildren(...projects.map(item => new Option(item.title, item.id)));
    if (!projects.length) projectSelect.add(new Option('暂无历史工程', ''));
    const id = selected || projects[0]?.id;
    await showProject(id ? await projectRequest('/projects/' + id) : null);
  }

  function projectAction(action) {
    return async () => {
      if (busy || abortCtrl) return;
      const selected = projectSelect.value;
      setBusy(true);
      try { await flush(); await action(selected); }
      catch (error) { api.toast(error.message); projectSelect.value = project?.id || ''; }
      finally { setBusy(false); }
    };
  }

  projectSelect.onchange = projectAction(async id => {
    if (id) await showProject(await projectRequest('/projects/' + id));
    else projectSelect.value = project?.id || '';
  });
  q('#aid-project-new').onclick = projectAction(async () => {
    const record = await projectRequest('/projects', 'POST', { title: '新工程 ' + (projectSelect.value ? projectSelect.length + 1 : 1), article: '', board: null });
    await history(record.id);
  });
  q('#aid-project-delete').onclick = projectAction(async () => {
    if (project && await core.confirmDialog('删除当前工程及其镜头录音？')) {
      await projectRequest(projectRoute(), 'DELETE');
      await history();
    }
  });
  projectTitle.oninput = changed;
  styleEl.onchange = autoLockEl.onchange = changed;

  function setStatus(text, isErr) {
    statusEl.textContent = text || '';
    statusEl.classList.toggle('is-err', Boolean(isErr));
  }

  function setStage(activeKey, progressText) {
    const order = ['input', 'plan', 'synth', 'export'];
    const idx = order.indexOf(activeKey);
    for (const el of root.querySelectorAll('#aid-stepper .aid-step')) {
      const k = el.dataset.step;
      const i = order.indexOf(k);
      el.classList.toggle('is-active', i === idx);
      if (i === idx) el.setAttribute('aria-current', 'step');
      else el.removeAttribute('aria-current');
      el.classList.toggle('is-done', i < idx);
    }
    if (progressText !== undefined) stepProg.textContent = progressText;
  }

  function updateCharCount() {
    const n = articleEl.value.trim().length;
    charCountEl.textContent = n + ' 字' + (n > 1600 ? '（自动分块）' : '');
  }

  function setBusy(state) {
    busy = state;
    for (const id of ['#aid-auto-all', '#aid-plan-llm', '#aid-plan-local', '#aid-synth-all', '#aid-synth-resume', '#aid-critic',
      '#aid-import-btn', '#aid-load-sample', '#aid-project-new', '#aid-review-apply', '#aid-review-undo']) {
      const el = q(id);
      if (el) el.disabled = busy;
    }
    q('#aid-project-delete').disabled = busy || !project;
    projectSelect.disabled = busy || !project;
    projectTitle.disabled = articleEl.disabled = styleEl.disabled = autoLockEl.disabled = busy;
    boardEl.inert = busy;
    stopBtn.disabled = stopBtn.hidden = !abortCtrl;
    syncControls();
  }

  function stopPreview() {
    if (previewAudio) { try { previewAudio.pause(); } catch {} previewAudio = null; }
    if (previewObjectUrl) core.blobRegistry.revoke(previewObjectUrl);
    previewObjectUrl = '';
    playingIdx = -1;
  }

  function setProgress(percent) {
    progFill.style.width = percent + '%';
    progWrap.setAttribute('aria-valuenow', String(percent));
  }

  function clearShotUrls() {
    stopPreview();
    progWrap.hidden = true;
    setProgress(0);
    shotClips = [];
    expandedSet.clear();
    selection.clear();
    sessionLockedVoices.clear();
  }

  // ---------- 2. 通用多格式文档导入 & 拖拽 ----------
  function arrayBufferToBase64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(bin);
  }

  async function importFile(file) {
    if (!file || busy || abortCtrl) return;
    if (file.size > 10 * 1024 * 1024) { api.toast('单个文档请小于 10 MB'); return; }
    setStatus('正在解析文档：' + file.name + '…', false);
    try {
      const b64 = arrayBufferToBase64(await file.arrayBuffer());
      const res = await fetch(api.apiBase + '/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, contentBase64: b64 })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '文档解析失败');
      articleEl.value = data.text || '';
      updateCharCount();
      if (data.storyboard && Array.isArray(data.storyboard.shots)) {
        clearShotUrls();
        storyboard = freshIds(data.storyboard);
        previousReview = null;
        undoReview.hidden = true;
        clearFinal();
        renderBoard();
        setStage('plan', '已导入分镜 JSON');
        setStatus('已直接还原分镜项目（' + storyboard.shots.length + ' 镜）', false);
      } else {
        setStage('input', data.format + ' · ' + articleEl.value.length + ' 字');
        setStatus('已导入 ' + data.format + '：' + file.name + '（' + articleEl.value.length + ' 字）', false);
      }
      changed();
      await flush();
      api.toast('已导入 ' + file.name);
    } catch (e) { setStatus(e.message, true); api.toast(e.message); }
  }

  q('#aid-import-btn').onclick = () => { fileInput.value = ''; fileInput.click(); };
  fileInput.onchange = () => { if (fileInput.files && fileInput.files[0]) importFile(fileInput.files[0]); };
  dropzone.ondragover = e => { e.preventDefault(); dropzone.classList.add('is-drag'); };
  dropzone.ondragleave = () => dropzone.classList.remove('is-drag');
  dropzone.ondrop = e => {
    e.preventDefault();
    dropzone.classList.remove('is-drag');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) importFile(file);
  };

  articleEl.oninput = () => { updateCharCount(); changed(); };
  q('#aid-load-sample').onclick = projectAction(async () => {
    const record = await projectRequest('/projects', 'POST', { title: '示例 · 旧书店', article: SAMPLE_ARTICLE, board: null });
    await history(record.id);
    await runStoryboard('local');
  });
  stopBtn.onclick = () => { if (abortCtrl) abortCtrl.abort(); };

  // ---------- 3. 紧凑剧组条 & 可展开分镜列表 ----------
  function voiceLabel(voiceId) {
    if (!voiceId) return '自动捏声';
    const v = api.getVoices().find(x => x.id === voiceId);
    return (v && v.metadata && v.metadata.display_name) || voiceId;
  }

  function renderCast() {
    castSummaryEl.replaceChildren();
    castEl.replaceChildren();
    if (!storyboard) return;
    const voices = api.getVoices();

    for (const role of storyboard.cast) {
      const chip = document.createElement('span');
      chip.className = 'aid-cast-chip';
      chip.textContent = role.name + ' · ' + voiceLabel(role.voiceId);
      castSummaryEl.appendChild(chip);

      const card = document.createElement('div');
      card.className = 'aid-cast-card';
      const head = document.createElement('strong');
      head.textContent = role.name;

      const sel = document.createElement('select');
      sel.setAttribute('aria-label', role.name + '的参考音色');
      sel.add(new Option('按声线描述捏声（首句锁定）', ''));
      for (const v of voices) {
        sel.add(new Option((v.metadata && v.metadata.display_name) || v.id, v.id));
      }
      sel.value = role.voiceId || '';
      sel.onchange = () => { role.voiceId = sel.value; sessionLockedVoices.delete(role.name); changed(); renderBoard(); rebuildFinalMix(); };

      const desc = document.createElement('input');
      desc.type = 'text';
      desc.value = role.voiceDesign || '';
      desc.placeholder = '角色声线描述';
      desc.setAttribute('aria-label', role.name + '的声线描述');
      desc.oninput = () => { role.voiceDesign = desc.value; changed(); };

      card.append(head, sel, desc);
      castEl.appendChild(card);
    }
  }

  function fmtSec(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function playShotInline(idx) {
    const item = shotClips[idx];
    if (!item?.blob) return;
    if (playingIdx === idx && previewAudio) {
      stopPreview();
      renderShots();
      return;
    }
    stopPreview();
    playingIdx = idx;
    previewObjectUrl = core.blobRegistry.create(item.blob, root);
    const audio = previewAudio = new Audio(previewObjectUrl);
    const finish = () => {
      if (previewAudio !== audio) return;
      stopPreview();
      renderShots();
    };
    audio.onended = finish;
    audio.play().catch(finish);
    renderShots();
  }

  async function audition(index, shot, take) {
    try {
      const blob = await takeBlob(shot, take.id);
      if (storyboard?.shots[index]?.id !== shot.id) return;
      stopPreview();
      previewObjectUrl = core.blobRegistry.create(blob, root);
      previewAudio = new Audio(previewObjectUrl);
      playingIdx = index;
      previewAudio.onended = stopPreview;
      await previewAudio.play();
    } catch (error) { api.toast(error.message); }
  }

  async function chooseTake(index, shot, id) {
    if (busy || abortCtrl) return;
    setBusy(true);
    try {
      await flush();
      takes[shot.id] = await projectRequest(shotRoute(shot) + '/lock', 'PUT', { takeId: id });
      await activateTake(index, shot, activeTake(shot.id));
      stopPreview();
      renderShots();
      rebuildFinalMix();
    } catch (error) { api.toast(error.message); }
    finally { setBusy(false); }
  }

  function takeControls(shot, index) {
    const controls = document.createElement('div');
    controls.className = 'aid-takes';
    const group = takes[shot.id];
    if (!group?.takes.length) return controls;
    const button = (label, onclick) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'btn btn-sm';
      element.textContent = label;
      element.onclick = onclick;
      return element;
    };
    const ordered = [...group.takes].sort((a, b) => a.id.localeCompare(b.id));
    for (const [slot, take] of ordered.entries()) {
      const name = 'Take ' + 'ABC'[slot];
      const locked = group.locked === take.id;
      const tile = document.createElement('span');
      tile.className = locked ? 'aid-take is-locked' : 'aid-take';
      tile.append(button('试听 ' + name, () => audition(index, shot, take)));
      tile.append(button(locked ? '解锁 ' + name : '锁定 ' + name, () => chooseTake(index, shot, locked ? '' : take.id)));
      if (locked) {
        const settings = document.createElement('small');
        settings.textContent = ' 已锁定 · 引导 ' + take.cfgScale + (take.instruction ? ' · ' + take.instruction : '');
        tile.append(settings);
      }
      controls.append(tile);
    }
    return controls;
  }

  function syncControls() {
    q('#aid-qa').hidden = !storyboard?.shots.length;
    q('#aid-critic').disabled = busy || !storyboard?.shots.length;
    q('#aid-to-chapter').disabled = !storyboard?.shots.length;
  }

  function refreshBatch() {
    q('#aid-batch').hidden = !selection.size;
    q('#aid-count').textContent = '已选 ' + selection.size + ' 镜';
  }
  q('#aid-unselect').onclick = () => { selection.clear(); renderShots(); };
  q('#aid-apply').onclick = () => {
    const gap = q('#aid-batch-gap'), speaker = q('#aid-batch-role').value;
    if (gap.validity.badInput || (gap.value && (!Number.isInteger(+gap.value) || +gap.value < 0 || +gap.value > 3000))) {
      return api.toast('停顿应为 0–3000 毫秒的整数。');
    }
    if (!gap.value && !speaker) return api.toast('请选择说话人或填写停顿。');
    storyboard.shots = storyboard.shots.map(shot => !selection.has(shot.id) ? shot : {
      ...shot, speaker: speaker || shot.speaker, pauseMs: gap.value ? +gap.value : shot.pauseMs
    });
    q('#aid-batch-role').value = gap.value = '';
    stopPreview();
    selection.clear();
    changed();
    renderShots();
    rebuildFinalMix();
  };

  async function editShot(i, action, offset) {
    try {
      const old = storyboard.shots;
      const next = arrange(old, i, action, offset);
      const removed = action === 'merge' ? old[i + 1] : action === 'delete' ? old[i] : null;
      if (removed && takes[removed.id]?.takes.length && !await core.confirmDialog('此操作会移除镜头 #' + removed.index + ' 的录音，继续？')) return;
      if (busy || storyboard.shots !== old) return;
      stopPreview();
      if (removed) selection.delete(removed.id);
      const open = new Set([...expandedSet].map(index => old[index]?.id));
      const clips = new Map(old.map((shot, index) => [shot.id, shotClips[index]]));
      storyboard.shots = next;
      shotClips = next.map(shot => clips.get(shot.id));
      expandedSet.clear();
      next.forEach((shot, index) => { if (open.has(shot.id)) expandedSet.add(index); });
      const inserted = action === 'insert' || action === 'split';
      if (inserted) expandedSet.add(i + 1);
      changed();
      renderShots();
      rebuildFinalMix();
      if (inserted) shotsEl.querySelector('[data-shot-idx="' + (i + 1) + '"] textarea')?.focus();
    } catch (error) { api.toast(error.message); }
  }

  function renderShots() {
    syncControls();
    refreshBatch();
    paintShots({ storyboard, shotClips, expandedSet, playingIdx, shotsEl, boardTitle, boardMeta, resumeBtn, toggleAllBtn, usable, fmtSec, playShotInline, synthesizeOne, changed, renderShots, rebuildFinalMix, clearFinal, takes, takeControls, selection, refreshBatch, editShot });
  }

  function renderBoard() {
    emptyEl.hidden = true;
    boardEl.hidden = false;
    q('#aid-batch-role').replaceChildren(new Option('不改说话人', ''), ...storyboard.cast.map(c => new Option(c.name, c.name)));
    renderCast();
    renderShots();
  }

  toggleAllBtn.onclick = () => {
    if (!storyboard) return;
    if (expandedSet.size >= storyboard.shots.length) expandedSet.clear();
    else storyboard.shots.forEach((_, i) => expandedSet.add(i));
    renderShots();
  };

  // ---------- 4. 自动逐镜合成（自动重试 + 断点续跑 + 混音拼接） ----------
  function rebuildFinalMix() {
    if (!storyboard) return;
    const valid = storyboard.shots
      .map((s, idx) => (usable(idx) ? { ...shotClips[idx].clip, text: s.text, speaker: s.speaker, pauseMs: s.pauseMs ?? 550 } : null))
      .filter(Boolean);
    if (!valid.length) { clearFinal(); return; }

    const sr = api.longform.sampleRate;
    const processed = [];
    let cursor = 0;
    for (let i = 0; i < valid.length; i++) {
      const cleaned = api.longform.processClip(valid[i], { trimSilence: true, normalize: true, fadeMs: 12 });
      processed.push({ ...cleaned, start: cursor, text: valid[i].text, speaker: valid[i].speaker });
      cursor += cleaned.samples + (i < valid.length - 1 ? Math.round(valid[i].pauseMs * sr / 1000) : 0);
    }
    const pcm = new Int16Array(cursor);
    for (const clip of processed) {
      let off = clip.start;
      for (const chunk of clip.chunks) {
        const view = new Int16Array(chunk.buffer, chunk.byteOffset, Math.floor(chunk.byteLength / 2));
        pcm.set(view.subarray(0, Math.min(view.length, cursor - off)), off);
        off += view.length;
      }
    }
    finalWav = new Blob([api.longform.wavHeader(pcm.byteLength), new Uint8Array(pcm.buffer)], { type: 'audio/wav' });
    finalSrt = api.longform.srt(processed, { maxLineChars: 22 });
    finalTracks = processed;
    finalSamples = cursor;
    if (finalUrl) detachFinalPlayer();
    attachFinalPlayer();
    resultEl.hidden = false;
  }

  async function synthesizeOne(idx, btn) {
    if (abortCtrl || busy) { api.toast('已有任务正在运行'); return; }
    abortCtrl = new AbortController();
    setBusy(true);
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = '…';
    try {
      await flush();
      await synthesizeShotWithRetry(idx, abortCtrl.signal, 1);
      renderShots();
      rebuildFinalMix();
      playShotInline(idx);
    } catch (e) {
      if (e.name !== 'AbortError') api.toast('镜头 #' + (idx + 1) + ' 失败：' + e.message);
      renderShots();
    } finally {
      abortCtrl = null;
      setBusy(false);
      btn.disabled = false;
      btn.textContent = orig;
    }
  }

  async function runStoryboard(mode) {
    const article = articleEl.value.trim();
    if (!article) { api.toast('请先粘贴或导入文稿'); return false; }
    setStage('plan', mode === 'local' ? '本地规则分镜…' : 'AI 导演思考中…');
    setStatus(mode === 'local' ? '正在按本地规则分镜…' : '正在请求 AI 导演编排分镜与语气…', false);
    const voices = api.getVoices().map(v => ({
      id: v.id,
      displayName: (v.metadata && v.metadata.display_name) || v.id,
      description: v.description || ''
    }));
    const res = await fetch(api.apiBase + '/storyboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        article, style: styleEl.value, mode, voices,
        ...provider.values()
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || '分镜生成失败');
    clearShotUrls();
    storyboard = freshIds(data.storyboard);
    previousReview = null;
    undoReview.hidden = true;
    takes = {};
    if (!projectTitle.value.trim()) projectTitle.value = storyboard.title;
    clearFinal();
    changed();
    await flush();
    renderBoard();
    setStage('plan', '已生成 ' + storyboard.shots.length + ' 镜');
    setStatus('分镜就绪：共 ' + storyboard.shots.length + ' 镜，点「合成全篇」或直接点任意镜头的 ▶ 试听。', false);
    return true;
  }

  async function runSynthesizeBatch(onlyMissing) {
    if (!storyboard || !storyboard.shots.length || abortCtrl || busy) return;
    abortCtrl = new AbortController();
    setBusy(true);
    progWrap.hidden = false;
    setStage('synth', '准备合成…');
    let failed = 0;
    let lastFailReason = '';
    let archived = false;
    const progress = done => core.bus.emit('task:progress', {
      id: 'director', kind: 'director', page: 'plugin:ai-director', label: 'AI 导演 · ' + storyboard.title,
      done, total: storyboard.shots.length, count: done + '/' + storyboard.shots.length + ' 镜',
      stop: () => abortCtrl?.abort()
    });
    let completed = onlyMissing ? storyboard.shots.filter((_, i) => usable(i)).length : 0;
    progress(completed);

    try {
      await flush();
      const total = storyboard.shots.length;
      for (let i = 0; i < total; i++) {
        if (onlyMissing && usable(i)) continue;
        const pct = Math.round((i / total) * 100);
        setProgress(pct);
        setStage('synth', (i + 1) + ' / ' + total + ' 镜');
        setStatus('全自动配音：第 ' + (i + 1) + ' / ' + total + ' 镜（' + storyboard.shots[i].speaker + '）…', false);
        const row = shotsEl.querySelector('[data-shot-idx="' + i + '"]');
        if (row) row.classList.add('is-running');
        try {
          await synthesizeShotWithRetry(i, abortCtrl.signal, 1);
          progress(++completed);
        } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          failed++;
          lastFailReason = e.message || String(e);
        }
        renderShots();
      }
      rebuildFinalMix();
      setProgress(100);
      setStage('export', failed ? ('完成（' + failed + ' 镜失败可重试）') : '全篇已完成');
      let saved = false;
      if (!failed && finalWav && typeof api.saveOutput === 'function') {
        saved = await api.saveOutput({
          title: storyboard.title || 'AI 导演成品',
          source: 'AI 导演',
          voice: storyboard.cast.map(c => c.name).join(' / '),
          text: storyboard.shots.map(s => s.text).join(' ').slice(0, 200),
          durationSec: finalSamples / api.longform.sampleRate,
          format: 'wav',
          audioBlob: finalWav,
          srtText: finalSrt
        });
      }
      archived = Boolean(saved && !failed);
      setStatus(failed
        ? ('合成结束，有 ' + failed + ' 镜失败（' + lastFailReason + '），请点右侧「重试失败 / 继续未完成」补录。')
        : saved ? '已归档至「成品库」，可直接试听并导出。' : '未能自动归档，请手动导出 WAV。', Boolean(failed || !saved));
      if (!failed) api.toast('全篇自动配音完成');
    } catch (e) {
      if (e && e.name === 'AbortError') {
        setStage('synth', '已暂停（可续跑）');
        setStatus('已停止。已生成的镜头已保留，点「继续未完成」可断点续跑。', false);
      } else {
        setStatus(e.message, true);
        api.toast(e.message);
      }
    } finally {
      abortCtrl = null;
      setBusy(false);
      renderShots();
      core.bus.emit('task:finish', { id: 'director', failed: !archived });
      if (failed || !finalWav) rebuildFinalMix();
    }
  }

  q('#aid-plan-llm').onclick = async () => {
    setBusy(true);
    try { await runStoryboard('llm'); }
    catch (e) { setStatus(e.message, true); api.toast(e.message); }
    finally { setBusy(false); }
  };
  q('#aid-plan-local').onclick = async () => {
    setBusy(true);
    try { await runStoryboard('local'); }
    catch (e) { setStatus(e.message, true); api.toast(e.message); }
    finally { setBusy(false); }
  };
  q('#aid-auto-all').onclick = async () => {
    setBusy(true);
    try {
      const ok = await runStoryboard('llm');
      if (ok) { setBusy(false); await runSynthesizeBatch(false); }
      else setBusy(false);
    } catch (e) { setStatus(e.message, true); api.toast(e.message); setBusy(false); }
  };
  q('#aid-synth-all').onclick = () => runSynthesizeBatch(false);
  q('#aid-synth-resume').onclick = () => runSynthesizeBatch(true);

  q('#aid-add-shot').onclick = () => {
    if (!storyboard) return;
    if (storyboard.shots.length >= 1000) { api.toast('单个工程最多 1000 镜。'); return; }
    const idx = storyboard.shots.length;
    storyboard.shots.push({
      id: crypto.randomUUID(), index: idx + 1, scene: '新镜头', speaker: storyboard.cast[0]?.name || '旁白',
      text: '', instruction: '语气自然清晰', cfgScale: 1.6, pauseMs: 550
    });
    expandedSet.add(idx);
    changed();
    renderShots();
  };
  q('#aid-export-json').onclick = () => {
    if (!storyboard) return;
    api.downloadBlob(new Blob([JSON.stringify(storyboard, null, 2) + '\n'], { type: 'application/json;charset=utf-8' }), 'ai-storyboard.json');
  };
  q('#aid-to-chapter').onclick = () => {
    if (!storyboard) return;
    if (storyboard.shots.some(s => !s.text.trim())) return api.toast('请先补齐空镜头。');
    core.bus.emit('chapter:from-director', structuredClone({ ...storyboard, title: projectTitle.value || storyboard.title }));
  };

  const provider = bindProvider(root, q, api, setStatus);
  const synthesizeShotWithRetry = createSynthesis({
    api, getBoard: () => storyboard, autoLockEl, sessionLockedVoices, shotRoute, takesFor: () => takes,
    activeTake, activateTake, getClips: () => shotClips, setStatus
  });
  bindExport(q, api, master, () => ({ finalWav, finalSrt, finalTracks, finalSamples }));
  const review = bindReview({
    getBoard: () => storyboard, getPrevious: () => previousReview,
    setBoard: board => { storyboard = board; }, setPrevious: board => { previousReview = board; },
    articleEl, q, api, projectAction, projectRequest, changed, flush, loadBoard, setStatus, reviewBox, undoReview
  });
  const reverse = document.getElementById('chapter-director');
  if (reverse) reverse.hidden = false;
  const offDrop = core.bus.on('director:from-drop', ({ text, title }) => {
    if (busy) return api.toast('请稍后再导入，导演任务正在进行。');
    projectAction(async () => {
      const record = await projectRequest('/projects', 'POST', { title, article: text, board: null });
      await history(record.id);
      api.switchTab('plugin:ai-director');
      await runStoryboard('local');
    })();
  });
  const offChapter = core.bus.on('director:from-chapter', spec => {
    if (busy) return api.toast('请等当前导演任务完成。');
    projectAction(async () => {
      const cast = spec.roles.map(r => ({ name: r.name, voiceId: r.voiceId, voiceDesign: r.instruction }));
      if (cast.some(c => c.voiceId.length > 128 || c.voiceDesign.length > 2000) || spec.segments.some(s => s.text.length > 1000)) {
        throw new Error('角色或台词超出导演工程限制，请缩短描述并将长段拆到 1000 字以内。');
      }
      const shots = spec.segments.map(s => ({ ...s, speaker: spec.roles.find(r => r.id === s.speakerId)?.name || '旁白', pauseMs: spec.pauseMs }));
      const record = await projectRequest('/projects', 'POST', {
        title: spec.title || '整篇配音', article: spec.source, board: freshIds({ title: spec.title || '整篇配音', cast, shots })
      });
      await history(record.id);
      api.switchTab('plugin:ai-director');
    })();
  });
  const unsubscribe = core.bus.on('page:changed', page => {
    if (page === 'plugin:ai-director') { attachFinalPlayer(); renderShots(); }
    else { stopPreview(); if (finalUrl) detachFinalPlayer(); }
  });
  setBusy(true);
  try {
    await Promise.all([provider.loadConfig(), history()]);
  } catch (error) {
    projectStatus.textContent = '读取工程失败：' + error.message;
    projectSelect.replaceChildren(new Option('读取失败，请重新加载', ''));
    setStatus('请按 Ctrl+R 重新加载，或在插件中心检查更新。', true);
  } finally { setBusy(false); }
  return {
    flush,
    dispose() {
      dead = true;
      unsubscribe();
      offDrop();
      offChapter();
      if (reverse) reverse.hidden = true;
      core.blobRegistry.clear(root);
      clearTimeout(saveTimer);
      abortCtrl?.abort();
      clearShotUrls();
      clearFinal();
    }
  };
});
