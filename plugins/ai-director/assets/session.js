export function bindSession({
    session, api, root, core, q, autoLockEl, articleEl, styleEl, sessionLockedVoices,
    projectTitle, projectSelect, projectStatus, undoReview, boardEl, emptyEl, playerEl, resultEl,
    projectRequests, setStage, setBusy, updateCharCount, clearShotUrls, rebuildFinalMix, dismissReview, renderBoard
}) {
  function freshIds(board) {
    return { ...board, shots: board.shots.map(shot => ({ ...shot, id: crypto.randomUUID() })) };
  }

  const projectRequest = projectRequests(api.apiBase, core);
  function projectRoute() { return '/projects/' + session.project.id; }
  function shotRoute(shot) { return projectRoute() + '/shots/' + shot.id; }
  function snapshot() {
    return { title: projectTitle.value, article: articleEl.value, style: styleEl.value,
      autoLock: autoLockEl.checked, board: session.storyboard, previous: session.previousReview };
  }

  function flush() {
    clearTimeout(session.saveTimer);
    session.saving = session.saving.catch(() => {}).then(async () => {
      while (session.pendingEdit && !session.dead) {
        session.pendingEdit = false;
        projectStatus.textContent = '保存中…';
        try {
          const body = snapshot();
          if (session.project) {
            const updated = await projectRequest(projectRoute(), 'PUT', { ...body, revision: session.project.revision });
            session.project.revision = updated.revision;
            const option = Array.from(projectSelect.options).find(item => item.value === session.project.id);
            if (option) option.textContent = updated.title;
          } else {
            const created = await projectRequest('/projects', 'POST', body);
            session.project = { id: created.id, revision: created.revision };
            projectSelect.replaceChildren(new Option(created.title, created.id));
            projectSelect.disabled = session.busy;
            projectSelect.value = created.id;
            q('#aid-project-delete').disabled = session.busy;
          }
          projectStatus.textContent = '已保存';
        } catch (error) {
          session.pendingEdit = true;
          projectStatus.textContent = '保存失败：' + error.message;
          throw error;
        }
      }
    });
    return session.saving;
  }

  function changed() {
    session.pendingEdit = true;
    clearTimeout(session.saveTimer);
    session.saveTimer = setTimeout(() => flush().catch(() => {}), 220);
  }

  function activeTake(shotId) {
    const group = session.takes[shotId];
    return group?.takes.find(take => take.id === group.locked) || group?.takes[0];
  }

  function usable(index) {
    const info = session.shotClips[index];
    const shot = session.storyboard?.shots[index];
    const take = info?.take;
    return info?.clip && shot && info.shotId === shot.id && take?.text === shot.text && take.speaker === shot.speaker &&
      take.voiceId === (session.storyboard.cast.find(role => role.name === shot.speaker)?.voiceId || '');
  }

  async function takeBlob(shot, takeId, signal) {
    const response = await fetch(api.apiBase + shotRoute(shot) + '/takes/' + takeId, { signal });
    if (!response.ok) throw new Error('找不到保存的单镜 WAV。');
    return response.blob();
  }

  async function activateTake(index, shot, take, knownBlob) {
    const blob = knownBlob || await takeBlob(shot, take.id);
    const pcm = new Uint8Array(await blob.arrayBuffer(), 44);
    if (session.storyboard?.shots[index]?.id !== shot.id) return;
    const clip = { chunks: [pcm], samples: pcm.byteLength / 2 };
    session.shotClips[index] = { shotId: shot.id, take, clip, blob, durSec: take.duration, error: '' };
    if (usable(index) && autoLockEl.checked && !take.voiceId && take.duration >= 1.5 && !sessionLockedVoices.has(take.speaker)) {
      sessionLockedVoices.set(take.speaker, { blob, text: take.spokenText || take.text });
    }
  }

  function detachFinalPlayer() {
    playerEl.pause();
    playerEl.removeAttribute('src');
    playerEl.load();
    if (session.finalUrl) core.blobRegistry.revoke(session.finalUrl);
    session.finalUrl = null;
  }

  function attachFinalPlayer() {
    if (session.finalUrl || !session.finalWav || root.closest('[data-panel]')?.hidden) return;
    session.finalUrl = core.blobRegistry.create(session.finalWav, root);
    playerEl.src = session.finalUrl;
  }

  function clearFinal() {
    resultEl.hidden = true;
    detachFinalPlayer();
    session.finalWav = null;
    session.finalSrt = '';
    session.finalTracks = [];
    session.finalSamples = 0;
  }

  async function loadBoard(board) {
    clearShotUrls();
    clearFinal();
    session.storyboard = board;
    undoReview.hidden = !session.previousReview;
    boardEl.hidden = !session.storyboard;
    emptyEl.hidden = Boolean(session.storyboard);
    if (!session.storyboard) return;
    const load = async worker => {
      for (let index = worker; index < board.shots.length && !session.dead; index += 4) {
        const shot = board.shots[index];
        const take = activeTake(shot.id);
        if (take) await activateTake(index, shot, take).catch(error => {
          session.shotClips[index] = { error: error.message };
        });
      }
    };
    await Promise.all(Array.from({ length: 4 }, (_, worker) => load(worker)));
    sessionLockedVoices.clear();
    if (autoLockEl.checked) {
      for (const [index, clip] of session.shotClips.entries()) {
        if (usable(index) && !clip.take.voiceId && clip.durSec >= 1.5 && !sessionLockedVoices.has(clip.take.speaker)) {
          sessionLockedVoices.set(clip.take.speaker, { blob: clip.blob, text: clip.take.spokenText || clip.take.text });
        }
      }
    }
    if (!session.dead) { renderBoard(); rebuildFinalMix(); }
  }

  async function showProject(record) {
    session.project = record ? { id: record.id, revision: record.revision } : null;
    projectTitle.value = record?.title || '';
    articleEl.value = record?.article ?? '';
    styleEl.value = record?.style || 'audiobook';
    autoLockEl.checked = record?.autoLock !== false;
    session.previousReview = record?.previous || null;
    session.takes = record?.media || {};
    session.pendingEdit = false;
    dismissReview();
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
      if (session.busy || session.abortCtrl) return;
      const selected = projectSelect.value;
      setBusy(true);
      try { await flush(); await action(selected); }
      catch (error) { api.toast(error.message); projectSelect.value = session.project?.id || ''; }
      finally { setBusy(false); }
    };
  }

  projectSelect.onchange = projectAction(async id => {
    if (id) await showProject(await projectRequest('/projects/' + id));
    else projectSelect.value = session.project?.id || '';
  });
  q('#aid-project-new').onclick = projectAction(async () => {
    const record = await projectRequest('/projects', 'POST', { title: '新工程 ' + (projectSelect.value ? projectSelect.length + 1 : 1), article: '', board: null });
    await history(record.id);
  });
  q('#aid-project-delete').onclick = projectAction(async () => {
    if (session.project && await core.confirmDialog('删除当前工程及其镜头录音？')) {
      await projectRequest(projectRoute(), 'DELETE');
      await history();
    }
  });
  projectTitle.oninput = changed;
  styleEl.onchange = autoLockEl.onchange = changed;

  return { freshIds, projectRequest, shotRoute, flush, changed, activeTake, usable,
    takeBlob, activateTake, detachFinalPlayer, attachFinalPlayer, clearFinal, loadBoard, history, projectAction };
}
