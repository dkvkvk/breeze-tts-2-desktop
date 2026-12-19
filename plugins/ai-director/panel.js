'use strict';
VoiceTrackPlugins.register('ai-director', async function (root, api) {
  if (!api.core?.api) {
    root.textContent = '当前桌面端缺少工程管理组件。请先升级声轨工坊，再打开 AI 导演，已有工程无需删除。';
    return;
  }
  const load = name => import(api.apiBase.replace(/\/api$/, '/assets/') + name + '.js?v=' + encodeURIComponent(api.version || '3.1.0'));
  const [{ bindProvider }, { paintShots, arrange }, { bindExport }, { createSynthesis }, { projectRequests }, { bindReview }, { bindSession }, { bindEditor }] =
    await Promise.all(['provider', 'shots', 'export', 'synthesis', 'projects', 'review', 'session', 'editor'].map(load));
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

  const session = {
    storyboard: null,
    shotClips: [],
    finalWav: null,
    finalSrt: '',
    finalTracks: [],
    finalSamples: 0,
    finalUrl: null,
    abortCtrl: null,
    previewAudio: null,
    playingIdx: -1,
    previewObjectUrl: '',
    project: null,
    previousReview: null,
    takes: {},
    saveTimer: undefined,
    pendingEdit: false,
    saving: Promise.resolve(),
    busy: false,
    dead: false,
  };
  const expandedSet = new Set();
  const selection = new Set();
  const sessionLockedVoices = new Map();
  const { freshIds, projectRequest, shotRoute, flush, changed, activeTake, usable,
    takeBlob, activateTake, detachFinalPlayer, attachFinalPlayer, clearFinal, loadBoard, history, projectAction } = bindSession({
    session, api, root, core, q, autoLockEl, articleEl, styleEl, sessionLockedVoices,
    projectTitle, projectSelect, projectStatus, undoReview, boardEl, emptyEl, playerEl, resultEl,
    projectRequests, setStage, setBusy, updateCharCount, clearShotUrls, rebuildFinalMix,
    dismissReview: () => review.dismiss(), renderBoard: () => renderBoard()
  });
  const { renderBoard, renderShots, syncControls, playShotInline } = bindEditor({
    session, api, root, core, q, sessionLockedVoices, setStage, setBusy, setStatus, clearShotUrls,
    articleEl, updateCharCount, undoReview, fileInput, dropzone, SAMPLE_ARTICLE, stopBtn, runStoryboard,
    castEl, castSummaryEl, stopPreview, rebuildFinalMix, selection, expandedSet, arrange, paintShots,
    shotsEl, boardTitle, boardMeta, resumeBtn, toggleAllBtn, synthesizeOne, emptyEl, boardEl,
    freshIds, projectRequest, shotRoute, flush, changed, activeTake, usable,
    takeBlob, activateTake, detachFinalPlayer, attachFinalPlayer, clearFinal, loadBoard, history, projectAction
  });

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
    session.busy = state;
    for (const id of ['#aid-auto-all', '#aid-plan-llm', '#aid-plan-local', '#aid-synth-all', '#aid-synth-resume', '#aid-critic',
      '#aid-import-btn', '#aid-load-sample', '#aid-project-new', '#aid-review-apply', '#aid-review-undo']) {
      const el = q(id);
      if (el) el.disabled = session.busy;
    }
    q('#aid-project-delete').disabled = session.busy || !session.project;
    projectSelect.disabled = session.busy || !session.project;
    projectTitle.disabled = articleEl.disabled = styleEl.disabled = autoLockEl.disabled = session.busy;
    boardEl.inert = session.busy;
    stopBtn.disabled = stopBtn.hidden = !session.abortCtrl;
    syncControls();
  }

  function stopPreview() {
    if (session.previewAudio) { try { session.previewAudio.pause(); } catch {} session.previewAudio = null; }
    if (session.previewObjectUrl) core.blobRegistry.revoke(session.previewObjectUrl);
    session.previewObjectUrl = '';
    session.playingIdx = -1;
  }

  function setProgress(percent) {
    progFill.style.width = percent + '%';
    progWrap.setAttribute('aria-valuenow', String(percent));
  }

  function clearShotUrls() {
    stopPreview();
    progWrap.hidden = true;
    setProgress(0);
    session.shotClips = [];
    expandedSet.clear();
    selection.clear();
    sessionLockedVoices.clear();
  }

  // ---------- 4. 自动逐镜合成（自动重试 + 断点续跑 + 混音拼接） ----------
  function rebuildFinalMix() {
    if (!session.storyboard) return;
    const valid = session.storyboard.shots
      .map((s, idx) => (usable(idx) ? { ...session.shotClips[idx].clip, text: s.text, speaker: s.speaker, pauseMs: s.pauseMs ?? 550 } : null))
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
    session.finalWav = new Blob([api.longform.wavHeader(pcm.byteLength), new Uint8Array(pcm.buffer)], { type: 'audio/wav' });
    session.finalSrt = api.longform.srt(processed, { maxLineChars: 22 });
    session.finalTracks = processed;
    session.finalSamples = cursor;
    if (session.finalUrl) detachFinalPlayer();
    attachFinalPlayer();
    resultEl.hidden = false;
  }

  async function synthesizeOne(idx, btn) {
    if (session.abortCtrl || session.busy) { api.toast('已有任务正在运行'); return; }
    session.abortCtrl = new AbortController();
    setBusy(true);
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = '…';
    try {
      await flush();
      await synthesizeShotWithRetry(idx, session.abortCtrl.signal, 1);
      renderShots();
      rebuildFinalMix();
      playShotInline(idx);
    } catch (e) {
      if (e.name !== 'AbortError') api.toast('镜头 #' + (idx + 1) + ' 失败：' + e.message);
      renderShots();
    } finally {
      session.abortCtrl = null;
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
    session.storyboard = freshIds(data.storyboard);
    session.previousReview = null;
    undoReview.hidden = true;
    session.takes = {};
    if (!projectTitle.value.trim()) projectTitle.value = session.storyboard.title;
    clearFinal();
    changed();
    await flush();
    renderBoard();
    setStage('plan', '已生成 ' + session.storyboard.shots.length + ' 镜');
    setStatus('分镜就绪：共 ' + session.storyboard.shots.length + ' 镜，点「合成全篇」或直接点任意镜头的 ▶ 试听。', false);
    return true;
  }

  async function runSynthesizeBatch(onlyMissing) {
    if (!session.storyboard || !session.storyboard.shots.length || session.abortCtrl || session.busy) return;
    session.abortCtrl = new AbortController();
    setBusy(true);
    progWrap.hidden = false;
    setStage('synth', '准备合成…');
    let failed = 0;
    let lastFailReason = '';
    let archived = false;
    const title = projectTitle.value.trim() || session.storyboard.title || 'AI 导演成品';
    const progress = done => core.bus.emit('task:progress', {
      id: 'director', kind: 'director', page: 'plugin:ai-director', label: 'AI 导演 · ' + title,
      done, total: session.storyboard.shots.length, count: done + '/' + session.storyboard.shots.length + ' 镜',
      stop: () => session.abortCtrl?.abort()
    });
    let completed = onlyMissing ? session.storyboard.shots.filter((_, i) => usable(i)).length : 0;
    progress(completed);

    try {
      await flush();
      const total = session.storyboard.shots.length;
      for (let i = 0; i < total; i++) {
        if (onlyMissing && usable(i)) continue;
        const pct = Math.round((i / total) * 100);
        setProgress(pct);
        setStage('synth', (i + 1) + ' / ' + total + ' 镜');
        setStatus('全自动配音：第 ' + (i + 1) + ' / ' + total + ' 镜（' + session.storyboard.shots[i].speaker + '）…', false);
        const row = shotsEl.querySelector('[data-shot-idx="' + i + '"]');
        if (row) row.classList.add('is-running');
        try {
          await synthesizeShotWithRetry(i, session.abortCtrl.signal, 1);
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
      if (!failed && session.finalWav && typeof api.saveOutput === 'function') {
        saved = await api.saveOutput({
          title,
          source: 'AI 导演',
          voice: session.storyboard.cast.map(c => c.name).join(' / '),
          text: session.storyboard.shots.map(s => s.text).join(' ').slice(0, 200),
          durationSec: session.finalSamples / api.longform.sampleRate,
          format: 'wav',
          audioBlob: session.finalWav,
          srtText: session.finalSrt
        });
      }
      archived = Boolean(saved && !saved.srtFailed && !failed);
      setStatus(failed
        ? ('合成结束，有 ' + failed + ' 镜失败（' + lastFailReason + '），请点右侧「重试失败 / 继续未完成」补录。')
        : saved?.srtFailed ? '音频已归档，字幕未保存，请下载 SRT。'
        : saved ? '已归档至「成品库」，可直接试听并导出。' : '未能自动归档，请下载 WAV 和 SRT。', !archived);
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
      session.abortCtrl = null;
      setBusy(false);
      renderShots();
      core.bus.emit('task:finish', { id: 'director', failed: !archived });
      if (failed || !session.finalWav) rebuildFinalMix();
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
    if (!session.storyboard) return;
    if (session.storyboard.shots.length >= 1000) { api.toast('单个工程最多 1000 镜。'); return; }
    const idx = session.storyboard.shots.length;
    session.storyboard.shots.push({
      id: crypto.randomUUID(), index: idx + 1, scene: '新镜头', speaker: session.storyboard.cast[0]?.name || '旁白',
      text: '', instruction: '语气自然清晰', cfgScale: 1.6, pauseMs: 550
    });
    expandedSet.add(idx);
    changed();
    renderShots();
  };
  q('#aid-export-json').onclick = () => {
    if (!session.storyboard) return;
    api.downloadBlob(new Blob([JSON.stringify(session.storyboard, null, 2) + '\n'], { type: 'application/json;charset=utf-8' }), 'ai-storyboard.json');
  };
  q('#aid-to-chapter').onclick = () => {
    if (!session.storyboard) return;
    if (session.storyboard.shots.some(s => !s.text.trim())) return api.toast('请先补齐空镜头。');
    core.bus.emit('chapter:from-director', structuredClone({ ...session.storyboard, title: projectTitle.value || session.storyboard.title }));
  };

  const provider = bindProvider(root, q, api, setStatus);
  const synthesizeShotWithRetry = createSynthesis({
    api, getBoard: () => session.storyboard, autoLockEl, sessionLockedVoices, shotRoute, takesFor: () => session.takes,
    activeTake, activateTake, getClips: () => session.shotClips, setStatus
  });
  bindExport(q, api, master, () => ({ finalWav: session.finalWav, finalSrt: session.finalSrt, finalTracks: session.finalTracks, finalSamples: session.finalSamples }));
  const review = bindReview({
    getBoard: () => session.storyboard, getPrevious: () => session.previousReview,
    setBoard: board => { session.storyboard = board; }, setPrevious: board => { session.previousReview = board; },
    articleEl, q, api, projectAction, projectRequest, changed, flush, loadBoard, setStatus, reviewBox, undoReview
  });
  const reverse = document.getElementById('chapter-director');
  if (reverse) reverse.hidden = false;
  const offDrop = core.bus.on('director:from-drop', ({ text, title }) => {
    if (session.busy) return api.toast('请稍后再导入，导演任务正在进行。');
    projectAction(async () => {
      const record = await projectRequest('/projects', 'POST', { title, article: text, board: null });
      await history(record.id);
      api.switchTab('plugin:ai-director');
      await runStoryboard('local');
    })();
  });
  const offChapter = core.bus.on('director:from-chapter', spec => {
    if (session.busy) return api.toast('请等当前导演任务完成。');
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
    else { stopPreview(); if (session.finalUrl) detachFinalPlayer(); }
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
      session.dead = true;
      unsubscribe();
      offDrop();
      offChapter();
      if (reverse) reverse.hidden = true;
      core.blobRegistry.clear(root);
      clearTimeout(session.saveTimer);
      session.abortCtrl?.abort();
      clearShotUrls();
      clearFinal();
    }
  };
});
