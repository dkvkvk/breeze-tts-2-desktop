export function bindEditor({
    session, api, root, core, q, sessionLockedVoices, setStage, setBusy, setStatus, clearShotUrls,
    articleEl, updateCharCount, undoReview, fileInput, dropzone, SAMPLE_ARTICLE, stopBtn, runStoryboard,
    castEl, castSummaryEl, stopPreview, rebuildFinalMix, selection, expandedSet, arrange, paintShots,
    shotsEl, boardTitle, boardMeta, resumeBtn, toggleAllBtn, synthesizeOne, emptyEl, boardEl,
    freshIds, projectRequest, shotRoute, flush, changed, activeTake, usable,
    takeBlob, activateTake, detachFinalPlayer, attachFinalPlayer, clearFinal, loadBoard, history, projectAction
}) {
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
    if (!file || session.busy || session.abortCtrl) return;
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
        session.storyboard = freshIds(data.storyboard);
        session.previousReview = null;
        undoReview.hidden = true;
        clearFinal();
        renderBoard();
        setStage('plan', '已导入分镜 JSON');
        setStatus('已直接还原分镜项目（' + session.storyboard.shots.length + ' 镜）', false);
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
  stopBtn.onclick = () => { if (session.abortCtrl) session.abortCtrl.abort(); };

  // ---------- 3. 紧凑剧组条 & 可展开分镜列表 ----------
  function voiceLabel(voiceId) {
    if (!voiceId) return '自动捏声';
    const v = api.getVoices().find(x => x.id === voiceId);
    return (v && v.metadata && v.metadata.display_name) || voiceId;
  }

  function renderCast() {
    castSummaryEl.replaceChildren();
    castEl.replaceChildren();
    if (!session.storyboard) return;
    const voices = api.getVoices();

    for (const role of session.storyboard.cast) {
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
    const item = session.shotClips[idx];
    if (!item?.blob) return;
    if (session.playingIdx === idx && session.previewAudio) {
      stopPreview();
      renderShots();
      return;
    }
    stopPreview();
    session.playingIdx = idx;
    session.previewObjectUrl = core.blobRegistry.create(item.blob, root);
    const audio = session.previewAudio = new Audio(session.previewObjectUrl);
    const finish = () => {
      if (session.previewAudio !== audio) return;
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
      if (session.storyboard?.shots[index]?.id !== shot.id) return;
      stopPreview();
      session.previewObjectUrl = core.blobRegistry.create(blob, root);
      session.previewAudio = new Audio(session.previewObjectUrl);
      session.playingIdx = index;
      session.previewAudio.onended = stopPreview;
      await session.previewAudio.play();
    } catch (error) { api.toast(error.message); }
  }

  async function chooseTake(index, shot, id) {
    if (session.busy || session.abortCtrl) return;
    setBusy(true);
    try {
      await flush();
      session.takes[shot.id] = await projectRequest(shotRoute(shot) + '/lock', 'PUT', { takeId: id });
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
    const group = session.takes[shot.id];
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
    q('#aid-qa').hidden = !session.storyboard?.shots.length;
    q('#aid-critic').disabled = session.busy || !session.storyboard?.shots.length;
    q('#aid-to-chapter').disabled = !session.storyboard?.shots.length;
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
    session.storyboard.shots = session.storyboard.shots.map(shot => !selection.has(shot.id) ? shot : {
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
      const old = session.storyboard.shots;
      const next = arrange(old, i, action, offset);
      const removed = action === 'merge' ? old[i + 1] : action === 'delete' ? old[i] : null;
      if (removed && session.takes[removed.id]?.takes.length && !await core.confirmDialog('此操作会移除镜头 #' + removed.index + ' 的录音，继续？')) return;
      if (session.busy || session.storyboard.shots !== old) return;
      stopPreview();
      if (removed) selection.delete(removed.id);
      const open = new Set([...expandedSet].map(index => old[index]?.id));
      const clips = new Map(old.map((shot, index) => [shot.id, session.shotClips[index]]));
      session.storyboard.shots = next;
      session.shotClips = next.map(shot => clips.get(shot.id));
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
    paintShots({ storyboard: session.storyboard, shotClips: session.shotClips, expandedSet, playingIdx: session.playingIdx, shotsEl, boardTitle, boardMeta, resumeBtn, toggleAllBtn, usable, fmtSec, playShotInline, synthesizeOne, changed, renderShots, rebuildFinalMix, clearFinal, takes: session.takes, takeControls, selection, refreshBatch, editShot });
  }

  function renderBoard() {
    emptyEl.hidden = true;
    boardEl.hidden = false;
    q('#aid-batch-role').replaceChildren(new Option('不改说话人', ''), ...session.storyboard.cast.map(c => new Option(c.name, c.name)));
    renderCast();
    renderShots();
  }

  toggleAllBtn.onclick = () => {
    if (!session.storyboard) return;
    if (expandedSet.size >= session.storyboard.shots.length) expandedSet.clear();
    else session.storyboard.shots.forEach((_, i) => expandedSet.add(i));
    renderShots();
  };

  return { renderBoard, renderShots, syncControls, playShotInline };
}
