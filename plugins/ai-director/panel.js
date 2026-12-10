'use strict';
VoiceTrackPlugins.register('ai-director', function (root, api) {
  const q = sel => root.querySelector(sel);
  const urlEl = q('#aid-url');
  const modelEl = q('#aid-model');
  const keyEl = q('#aid-key');
  const cfgBox = q('#aid-cfg-box');
  const cfgStatus = q('#aid-cfg-status');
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
  let shotClips = []; // { clip, blobUrl, durSec, error }
  const expandedSet = new Set();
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
  let proposal = null;
  let takes = {};
  let saveTimer;
  let pendingEdit = false;
  let saving = Promise.resolve();
  let busy = false;
  let dead = false;

  function freshIds(board) {
    return { ...board, shots: board.shots.map(shot => ({ ...shot, id: crypto.randomUUID() })) };
  }

  async function projectRequest(route, method = 'GET', value, signal) {
    const response = await fetch(api.apiBase + route, {
      method, signal, headers: value === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: value === undefined ? undefined : JSON.stringify(value)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '工程操作失败。');
    return result;
  }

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
            projectSelect.add(new Option(created.title, created.id), 0);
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
    if (shotClips[index]?.blobUrl) URL.revokeObjectURL(shotClips[index].blobUrl);
    const clip = { chunks: [pcm], samples: pcm.byteLength / 2 };
    shotClips[index] = { shotId: shot.id, take, clip, blob, blobUrl: URL.createObjectURL(blob), durSec: take.duration, error: '' };
    if (usable(index) && autoLockEl.checked && !take.voiceId && take.duration >= 1.5 && !sessionLockedVoices.has(take.speaker)) {
      sessionLockedVoices.set(take.speaker, { blob, text: take.spokenText || take.text });
    }
  }

  function clearFinal() {
    resultEl.hidden = true;
    playerEl.pause();
    playerEl.removeAttribute('src');
    playerEl.load();
    if (finalUrl) URL.revokeObjectURL(finalUrl);
    finalUrl = finalWav = null;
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
    articleEl.value = record?.article ?? SAMPLE_ARTICLE;
    styleEl.value = record?.style || 'audiobook';
    autoLockEl.checked = record?.autoLock !== false;
    previousReview = record?.previous || null;
    takes = record?.media || {};
    pendingEdit = false;
    reviewBox.hidden = true;
    proposal = null;
    projectSelect.value = record?.id || '';
    projectStatus.textContent = record ? '已保存' : '';
    updateCharCount();
    setStage(record?.board ? 'plan' : 'input', '');
    await loadBoard(record?.board || null);
  }

  async function history(selected) {
    const { projects } = await projectRequest('/projects');
    projectSelect.replaceChildren(new Option('选择工程', ''), ...projects.map(item => new Option(item.title, item.id)));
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
    const record = await projectRequest('/projects', 'POST', { title: '新工程', article: '', board: null });
    await history(record.id);
  });
  q('#aid-project-delete').onclick = projectAction(async () => {
    if (project && confirm('删除当前工程及其镜头录音？')) {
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
    projectSelect.disabled = projectTitle.disabled = articleEl.disabled = styleEl.disabled = autoLockEl.disabled = busy;
    boardEl.inert = busy;
    stopBtn.disabled = !abortCtrl;
  }

  function stopPreview() {
    if (previewAudio) { try { previewAudio.pause(); } catch {} previewAudio = null; }
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = '';
    playingIdx = -1;
  }

  function clearShotUrls() {
    stopPreview();
    for (const item of shotClips) {
      if (item && item.blobUrl) URL.revokeObjectURL(item.blobUrl);
    }
    shotClips = [];
    expandedSet.clear();
    sessionLockedVoices.clear();
  }

  // ---------- 1. 模型配置 & 扫描 ----------
  async function loadConfig() {
    try {
      const res = await fetch(api.apiBase + '/config');
      if (!res.ok) return;
      const data = await res.json();
      if (data.baseURL) urlEl.value = data.baseURL;
      if (data.model) modelEl.value = data.model;
      if (data.baseURL && data.model) {
        cfgStatus.textContent = data.model + (data.hasKey ? ' · 已存密钥' : '');
        cfgBox.open = false;
      }
    } catch {}
  }

  for (const chip of root.querySelectorAll('#aid-presets .aid-pill')) {
    chip.onclick = () => {
      for (const c of root.querySelectorAll('#aid-presets .aid-pill')) c.classList.toggle('is-on', c === chip);
      urlEl.value = chip.dataset.url || '';
      modelEl.value = chip.dataset.model || '';
      if (/openrouter\.ai/i.test(urlEl.value) && !keyEl.value.trim()) {
        keyEl.focus();
        setStatus('已选 ' + chip.textContent + '，如需修改密钥请在右侧粘贴并保存。', false);
      }
    };
  }

  q('#aid-save-cfg').onclick = async () => {
    try {
      const res = await fetch(api.apiBase + '/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseURL: urlEl.value, model: modelEl.value, apiKey: keyEl.value })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '保存失败');
      keyEl.value = '';
      cfgStatus.textContent = data.model + (data.hasKey ? ' · 已存密钥' : '');
      cfgBox.open = false;
      api.toast('模型配置已持久化保存');
    } catch (e) { setStatus(e.message, true); api.toast(e.message); }
  };

  const scanBtn = q('#aid-scan-models');
  const modelDrawer = q('#aid-model-drawer');
  const modelFilter = q('#aid-model-filter');
  const modelFreeChk = q('#aid-model-free');
  const modelCountEl = q('#aid-model-count');
  const modelListEl = q('#aid-model-list');
  let scannedModels = [];

  function fmtCtx(n) {
    if (!n) return '';
    if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1000) return Math.round(n / 1000) + 'K';
    return String(n);
  }

  function renderScannedModels() {
    const kw = (modelFilter.value || '').trim().toLowerCase();
    const onlyFree = modelFreeChk.checked;
    const filtered = scannedModels.filter(m => {
      if (onlyFree && !m.isFree) return false;
      if (kw && !m.id.toLowerCase().includes(kw) && !m.name.toLowerCase().includes(kw)) return false;
      return true;
    });
    const freeTotal = scannedModels.filter(m => m.isFree).length;
    modelCountEl.textContent = filtered.length + '/' + scannedModels.length + '（免' + freeTotal + '）';
    modelListEl.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'aid-hint';
      empty.style.padding = '6px';
      empty.textContent = '无匹配模型';
      modelListEl.appendChild(empty);
      return;
    }
    const cur = modelEl.value.trim();
    for (const m of filtered.slice(0, 120)) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'aid-model-item' + (m.id === cur ? ' is-selected' : '');
      const left = document.createElement('span');
      left.className = 'aid-model-id';
      left.textContent = m.id;
      const right = document.createElement('span');
      right.className = 'aid-model-tags';
      if (m.isFree) {
        const b = document.createElement('span');
        b.className = 'aid-tag-free';
        b.textContent = '免费';
        right.appendChild(b);
      }
      const c = fmtCtx(m.contextLength);
      if (c) { const s = document.createElement('span'); s.className = 'aid-tag-ctx'; s.textContent = c; right.appendChild(s); }
      item.append(left, right);
      item.onclick = () => {
        modelEl.value = m.id;
        renderScannedModels();
        setStatus('已选用模型：' + m.id, false);
      };
      modelListEl.appendChild(item);
    }
  }

  scanBtn.onclick = async () => {
    if (!urlEl.value.trim()) { api.toast('请先填写或选择 API 地址'); return; }
    scanBtn.disabled = true;
    scanBtn.textContent = '扫描中…';
    try {
      const res = await fetch(api.apiBase + '/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseURL: urlEl.value.trim(), apiKey: keyEl.value.trim() || undefined })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '扫描失败');
      scannedModels = data.models || [];
      modelFreeChk.checked = Boolean(data.isOpenRouter && data.freeCount > 0);
      modelDrawer.hidden = false;
      renderScannedModels();
      api.toast('发现 ' + data.total + ' 个模型（免费 ' + data.freeCount + ' 个）');
    } catch (e) { setStatus(e.message, true); api.toast(e.message); }
    finally { scanBtn.disabled = false; scanBtn.textContent = '扫描可用模型'; }
  };
  modelFilter.oninput = renderScannedModels;
  modelFreeChk.onchange = renderScannedModels;
  q('#aid-model-close').onclick = () => { modelDrawer.hidden = true; };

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
  q('#aid-load-sample').onclick = () => { articleEl.value = SAMPLE_ARTICLE; updateCharCount(); changed(); };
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
    if (!item || !item.blobUrl) return;
    if (playingIdx === idx && previewAudio) {
      stopPreview();
      renderShots();
      return;
    }
    stopPreview();
    playingIdx = idx;
    previewAudio = new Audio(item.blobUrl);
    previewAudio.onended = () => { playingIdx = -1; previewAudio = null; renderShots(); };
    previewAudio.play().catch(() => { playingIdx = -1; renderShots(); });
    renderShots();
  }

  async function audition(index, shot, take) {
    try {
      const blob = await takeBlob(shot, take.id);
      if (storyboard?.shots[index]?.id !== shot.id) return;
      stopPreview();
      previewObjectUrl = URL.createObjectURL(blob);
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

  function renderShots() {
    shotsEl.replaceChildren();
    if (!storyboard) return;
    const total = storyboard.shots.length;
    const doneCount = storyboard.shots.filter((_, i) => usable(i)).length;
    const failedCount = storyboard.shots.filter((_, i) => shotClips[i] && shotClips[i].error).length;
    const remainCount = total - doneCount;
    boardTitle.textContent = storyboard.title;
    boardMeta.textContent = storyboard.cast.length + ' 角色 · ' + doneCount + '/' + total + ' 镜完成' +
      (failedCount ? (' · ' + failedCount + ' 镜失败') : '');
    resumeBtn.hidden = !((doneCount > 0 || failedCount > 0) && remainCount > 0);
    resumeBtn.textContent = doneCount === 0 && failedCount > 0
      ? ('重试失败（' + failedCount + '）')
      : ('继续未完成（剩 ' + remainCount + ' 镜）');
    toggleAllBtn.textContent = expandedSet.size >= total ? '全部收起' : '全部展开';

    storyboard.shots.forEach((shot, idx) => {
      const info = shotClips[idx];
      const ready = usable(idx);
      const isExpanded = expandedSet.has(idx);
      const card = document.createElement('div');
      card.className = 'aid-shot' + (info && info.error ? ' is-error' : '');
      card.dataset.shotIdx = String(idx);

      // 紧凑 1 行摘要
      const row = document.createElement('div');
      row.className = 'aid-shot-row';
      row.onclick = () => {
        if (expandedSet.has(idx)) expandedSet.delete(idx);
        else expandedSet.add(idx);
        renderShots();
      };

      const num = document.createElement('span');
      num.className = 'aid-shot-num';
      num.textContent = '#' + (idx + 1);

      const spk = document.createElement('span');
      spk.className = 'aid-shot-spk';
      spk.textContent = shot.speaker;

      const prev = document.createElement('span');
      prev.className = 'aid-shot-preview';
      prev.textContent = shot.text || '（空台词）';

      const st = document.createElement('span');
      st.className = 'aid-shot-state' + (ready ? ' is-done' : (info && info.error ? ' is-err' : ''));
      st.textContent = ready ? fmtSec(info.durSec) : (info && info.error ? '失败' : '待生成');
      if (info && info.error) st.title = info.error;

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'aid-icon-btn' + (playingIdx === idx ? ' is-playing' : '');
      playBtn.textContent = playingIdx === idx ? '■' : '▶';
      playBtn.title = ready ? '试听本镜' : '生成并试听本镜';
      playBtn.onclick = e => {
        e.stopPropagation();
        if (usable(idx)) playShotInline(idx);
        else synthesizeOne(idx, playBtn);
      };

      const expBtn = document.createElement('button');
      expBtn.type = 'button';
      expBtn.className = 'aid-icon-btn';
      expBtn.textContent = isExpanded ? '收起 ▴' : '精调 ▾';
      expBtn.onclick = e => {
        e.stopPropagation();
        if (expandedSet.has(idx)) expandedSet.delete(idx);
        else expandedSet.add(idx);
        renderShots();
      };

      row.append(num, spk, prev, st, playBtn, expBtn);
      card.appendChild(row);

      // 展开后的精细调整区
      const detail = document.createElement('div');
      detail.className = 'aid-shot-detail';
      detail.hidden = !isExpanded;

      if (isExpanded) {
        const g = document.createElement('div');
        g.className = 'aid-detail-grid';

        const spkSel = document.createElement('select');
        for (const c of storyboard.cast) spkSel.add(new Option(c.name, c.name));
        spkSel.value = shot.speaker;
        spkSel.onchange = () => { shot.speaker = spkSel.value; changed(); renderShots(); rebuildFinalMix(); };

        const sceneIn = document.createElement('input');
        sceneIn.type = 'text';
        sceneIn.value = shot.scene || '';
        sceneIn.placeholder = '分镜场景备注';
        sceneIn.oninput = () => { shot.scene = sceneIn.value; changed(); };

        const instIn = document.createElement('input');
        instIn.type = 'text';
        instIn.value = shot.instruction || '';
        instIn.placeholder = '表演语气指令（如：低沉缓慢、略带焦急）';
        instIn.oninput = () => { shot.instruction = instIn.value; changed(); };

        g.append(spkSel, sceneIn, instIn);

        const ta = document.createElement('textarea');
        ta.rows = 2;
        ta.value = shot.text;
        ta.maxLength = 1000;
        ta.oninput = () => { shot.text = ta.value; prev.textContent = ta.value || '（空台词）'; changed(); clearFinal(); };
        ta.onchange = () => { st.textContent = usable(idx) ? fmtSec(info.durSec) : '待生成'; rebuildFinalMix(); };

        const foot = document.createElement('div');
        foot.className = 'aid-detail-foot';

        const cfgLbl = document.createElement('span'); cfgLbl.className = 'aid-hint'; cfgLbl.textContent = '引导';
        const cfgIn = document.createElement('input');
        cfgIn.className = 'aid-detail-num'; cfgIn.type = 'number'; cfgIn.step = '0.1'; cfgIn.min = '1.0'; cfgIn.max = '3.0';
        cfgIn.value = String(shot.cfgScale || 1.6);
        cfgIn.oninput = () => { shot.cfgScale = Math.min(3, Math.max(1, Number(cfgIn.value) || 1.6)); changed(); };

        const pLbl = document.createElement('span'); pLbl.className = 'aid-hint'; pLbl.textContent = '停顿ms';
        const pauseIn = document.createElement('input');
        pauseIn.className = 'aid-detail-num'; pauseIn.type = 'number'; pauseIn.step = '50'; pauseIn.min = '100'; pauseIn.max = '3000';
        pauseIn.value = String(shot.pauseMs || 550);
        pauseIn.oninput = () => { shot.pauseMs = Math.min(3000, Math.max(0, Number(pauseIn.value) || 0)); changed(); };
        pauseIn.onchange = rebuildFinalMix;

        const rerunBtn = document.createElement('button');
        rerunBtn.type = 'button'; rerunBtn.className = 'btn btn-sm';
        rerunBtn.textContent = ready ? '重录本镜' : '生成本镜';
        rerunBtn.onclick = () => synthesizeOne(idx, rerunBtn);

        const delBtn = document.createElement('button');
        delBtn.type = 'button'; delBtn.className = 'btn btn-sm btn-ghost';
        delBtn.textContent = '删除';
        delBtn.onclick = () => {
          if (shotClips[idx]?.blobUrl) URL.revokeObjectURL(shotClips[idx].blobUrl);
          storyboard.shots.splice(idx, 1);
          shotClips.splice(idx, 1);
          delete takes[shot.id];
          expandedSet.clear();
          changed();
          renderShots();
          rebuildFinalMix();
        };

        foot.append(cfgLbl, cfgIn, pLbl, pauseIn, rerunBtn, delBtn);
        if (info && info.error) {
          const errLine = document.createElement('div');
          errLine.className = 'aid-status is-err';
          errLine.textContent = '失败原因：' + info.error;
          detail.append(errLine);
        }
        detail.append(g, ta, foot, takeControls(shot, idx));
      }

      card.appendChild(detail);
      shotsEl.appendChild(card);
    });
  }

  function renderBoard() {
    emptyEl.hidden = true;
    boardEl.hidden = false;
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
  async function synthesizeShotCore(idx, signal) {
    const shot = storyboard.shots[idx];
    if (!shot.text.trim()) throw new Error('请先填写本镜台词。');
    const role = storyboard.cast.find(c => c.name === shot.speaker) || { name: shot.speaker, voiceId: '', voiceDesign: '' };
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
    takes[shot.id] = stored;
    const take = activeTake(shot.id);
    if (shotClips[idx]?.take?.id !== take.id) {
      await activateTake(idx, shot, take, take.id === stored.takes[0].id ? singleBlob : null);
    } else shotClips[idx].error = '';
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
    shotClips[idx] = { ...shotClips[idx], error: lastErr.message };
    throw lastErr;
  }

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
    if (finalUrl) URL.revokeObjectURL(finalUrl);
    finalUrl = URL.createObjectURL(finalWav);
    playerEl.src = finalUrl;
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
        baseURL: urlEl.value.trim() || undefined,
        model: modelEl.value.trim() || undefined,
        apiKey: keyEl.value.trim() || undefined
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

    try {
      await flush();
      const total = storyboard.shots.length;
      for (let i = 0; i < total; i++) {
        if (onlyMissing && usable(i)) continue;
        const pct = Math.round((i / total) * 100);
        progFill.style.width = pct + '%';
        setStage('synth', (i + 1) + ' / ' + total + ' 镜');
        setStatus('全自动配音：第 ' + (i + 1) + ' / ' + total + ' 镜（' + storyboard.shots[i].speaker + '）…', false);
        const row = shotsEl.querySelector('[data-shot-idx="' + i + '"]');
        if (row) row.classList.add('is-running');
        try {
          await synthesizeShotWithRetry(i, abortCtrl.signal, 1);
        } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          failed++;
          lastFailReason = e.message || String(e);
        }
        renderShots();
      }
      rebuildFinalMix();
      progFill.style.width = '100%';
      setStage('export', failed ? ('完成（' + failed + ' 镜失败可重试）') : '全篇已完成');
      if (!failed && finalWav && typeof api.saveOutput === 'function') {
        const totalSec = storyboard.shots.reduce((s, _, idx) => s + ((shotClips[idx] && shotClips[idx].durSec) || 0), 0);
        api.saveOutput({
          title: storyboard.title || 'AI 导演成品',
          source: 'AI 导演',
          voice: storyboard.cast.map(c => c.name).join(' / '),
          text: storyboard.shots.map(s => s.text).join(' ').slice(0, 200),
          durationSec: totalSec,
          format: 'wav',
          audioBlob: finalWav,
          srtText: finalSrt
        });
      }
      setStatus(failed
        ? ('合成结束，有 ' + failed + ' 镜失败（' + lastFailReason + '），请点右侧「重试失败 / 继续未完成」补录。')
        : '全篇自动合成完成！已自动归档至「成品库」，上方播放器可直接试听并导出。', Boolean(failed));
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
  async function makeStems(clips, samples) {
    const tracks = Map.groupBy(clips, clip => clip.speaker);
    if (tracks.size * samples * 2 > 120 * 1024 * 1024) throw new Error('分轨过大，请分段导出。');
    const entries = [];
    for (const [speaker, lines] of tracks) {
      const pcm = new Uint8Array(samples * 2);
      for (const line of lines) {
        let offset = line.start * 2;
        for (const chunk of line.chunks) {
          pcm.set(chunk, offset);
          offset += chunk.byteLength;
        }
      }
      const wav = new Blob([api.longform.wavHeader(pcm.length), pcm]);
      const name = speaker.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
      entries.push({ name: String(entries.length + 1).padStart(2, '0') + '-' + name + '.wav', data: new Uint8Array(await wav.arrayBuffer()) });
    }
    return api.audio.buildZip(entries);
  }

  async function exportAudio(format) {
    if (!finalWav) return;
    const wav = finalWav;
    const srt = finalSrt;
    const tracks = finalTracks;
    const samples = finalSamples;
    try {
      const blob = master && (master.enabled() || format === 'mp3' || format === 'zip')
        ? await master.exportAudio(format, { wav: () => wav, srt: () => srt, stems: () => makeStems(tracks, samples) })
        : format === 'wav' ? wav : new Blob([srt], { type: 'text/plain;charset=utf-8' });
      api.downloadBlob(blob, 'ai-director.' + format);
    } catch (error) {
      api.toast(error.message);
    }
  }
  for (const [format, button] of [['wav', 'wav'], ['srt', 'srt'], ['mp3', 'mp3'], ['zip', 'stems']]) {
    const element = q('#aid-dl-' + button);
    if (!element) continue;
    element.hidden = !master && (format === 'mp3' || format === 'zip');
    element.onclick = () => exportAudio(format);
  }
  q('#aid-to-chapter').onclick = () => {
    if (!storyboard) return;
    api.sendToChapter(storyboard.shots.map(s => s.speaker + '：' + s.text).join('\n'), storyboard.title);
  };

  q('#aid-critic').onclick = projectAction(async () => {
    if (!storyboard?.shots.length) { api.toast('请先生成分镜。'); return; }
    const current = JSON.stringify([articleEl.value, storyboard]);
    const result = await projectRequest('/critic', 'POST', {
      article: articleEl.value, board: storyboard, useModel: q('#aid-critic-model').checked
    });
    proposal = { ...result, current };
    const { split, missing, directions, roles, examples } = result.summary;
    q('#aid-review-summary').textContent = '拆分 ' + split + ' 镜 · 补回 ' + missing +
      ' 处 · 清理 ' + directions + ' 镜 · 规范 ' + roles + ' 个角色标记';
    q('#aid-review-examples').replaceChildren(...examples.map(message => {
      const li = document.createElement('li');
      li.textContent = message;
      return li;
    }));
    q('#aid-review-apply').hidden = !(split || missing || directions || roles);
    reviewBox.hidden = false;
    setStatus('质检完成，请核对变更。', false);
  });
  q('#aid-review-dismiss').onclick = () => { proposal = null; reviewBox.hidden = true; };
  q('#aid-review-apply').onclick = projectAction(async () => {
    if (proposal?.current !== JSON.stringify([articleEl.value, storyboard])) throw new Error('分镜已编辑，请重新质检。');
    previousReview = storyboard;
    storyboard = proposal.board;
    reviewBox.hidden = true;
    proposal = null;
    changed();
    await flush();
    await loadBoard(storyboard);
  });
  undoReview.onclick = projectAction(async () => {
    if (!previousReview) return;
    storyboard = previousReview;
    previousReview = null;
    changed();
    await flush();
    await loadBoard(storyboard);
  });
  setBusy(true);
  Promise.all([loadConfig(), history()]).catch(error => setStatus(error.message, true)).finally(() => setBusy(false));
  return {
    flush,
    dispose() {
      dead = true;
      clearTimeout(saveTimer);
      abortCtrl?.abort();
      clearShotUrls();
      clearFinal();
    }
  };
});
