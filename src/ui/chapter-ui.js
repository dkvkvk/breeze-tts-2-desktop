'use strict';

function bindChapter() {
  const view = name => $('chapter-' + name);
  const source = view('source');
  const title = view('title');
  const mode = view('mode');
  const editor = view('editor');
  const status = view('status');
  const review = view('review');
  const file = view('file');
  const gap = view('gap');
  const entry = view('entry');
  const output = view('output');
  const history = view('history');
  const api = '/api/v1/jobs';
  const labels = { draft: '草稿', queued: '排队中', running: '生成中', complete: '已完成',
    canceled: '已停止', failed: '生成失败', interrupted: '可继续' };
  let chapter;
  let job;
  let saved = '';
  let submitting = false;
  let timer;
  let undoStack = [];
  let redoStack = [];

  const request = VoiceTrackCore.api;
  const jobPath = () => api + '/' + job.id;
  const busy = () => job && (job.state === 'queued' || job.state === 'running');
  const { player, play, partial, download, downloadStems } = createChapterExports({
    view, request, jobPath, getJob: () => job, getTitle: () => title.value, dirty: () => dirty(), refresh, toast
  });

  function recordUndo(snapshot) {
    if (!chapter) return;
    undoStack.push(snapshot || structuredClone({ roles: chapter.roles, segments: chapter.segments }));
    if (undoStack.length > 40) undoStack.shift();
    redoStack = [];
  }

  function applyHistory(fromStack, toStack) {
    if (!chapter || editor.disabled || !fromStack.length) return;
    toStack.push(structuredClone({ roles: chapter.roles, segments: chapter.segments }));
    const snap = fromStack.pop();
    chapter.roles = snap.roles;
    chapter.segments = snap.segments;
    renderRoles();
    renderDocument();
    refresh();
  }

  function payload() {
    return {
      title: title.value.trim(), source: chapter.source, mode: chapter.mode, pauseMs: Number(gap.value),
      roles: chapter.roles.map(({ id, name, voiceId, instruction }) => ({ id, name, voiceId, instruction })),
      ranges: chapter.segments.map(({ start, end }) => [start, end]),
      segments: chapter.segments.map(({ text, speakerId, slot, instruction, cfgScale, seed }) => {
        const entry = { text, speakerId, slot };
        if (typeof instruction === 'string' && instruction.trim()) entry.instruction = instruction.trim();
        if (typeof cfgScale === 'number' && cfgScale !== 1) entry.cfgScale = cfgScale;
        if (Number.isInteger(seed)) entry.seed = seed;
        return entry;
      })
    };
  }
  const dirty = () => Boolean(chapter) && (JSON.stringify(payload()) !== saved ||
    source.value !== chapter.source || mode.value !== chapter.mode);

  const { resetAIReview } = createChapterAIControls({
    view, request, currentChapter: () => chapter,
    editable: () => chapter && !editor.disabled && source.value === chapter.source && mode.value === chapter.mode,
    payload, recordUndo, voiceDisplayName, voices: () => state.voices,
    onApply: () => { renderRoles(); renderDocument(); refresh(); }
  });

  function prepared() {
    if (!chapter || chapter.source !== source.value || chapter.mode !== mode.value) {
      throw new Error('点击「解析章节」以应用当前原文和格式。');
    }
    return VoiceTrackChapter.prepare({ ...chapter, pauseMs: Number(gap.value) });
  }

  const setSubmitting = value => { submitting = value; };
  const { renderRoles, renderDocument, dismissTools, updateTools, jumpNextPending, resetRoles } = createChapterEditor({
    view, editor, getChapter: () => chapter, getJob: () => job, isSubmitting: () => submitting,
    setSubmitting, refresh, request, recordUndo, dirty, prepared, play, jobPath, submit
  });
  const { loadCastSheets, hasSheets, selected: selectedCast } = createChapterCastQueue({
    view, mode, gap, editor, getChapter: () => chapter, setSubmitting, request, api, refresh,
    refreshHistory, recordUndo, renderRoles, renderDocument
  });

  function refresh(message) {
    const active = Boolean(busy());
    const locked = submitting || active;
    editor.disabled = locked;
    history.disabled = submitting || history.options.length < 2;
    view('open-history').disabled = submitting || !history.value;
    const delHist = view('delete-history');
    if (delHist) delHist.disabled = submitting || !history.value || (job && history.value === job.id && active);
    const undoBtn = view('undo');
    const redoBtn = view('redo');
    if (undoBtn) undoBtn.disabled = locked || !undoStack.length;
    if (redoBtn) redoBtn.disabled = locked || !redoStack.length;
    const batchBtn = view('batch-btn');
    if (batchBtn) batchBtn.disabled = submitting;
    view('book-open').disabled = view('album-open').disabled = submitting;
    const castList = view('cast-list');
    if (castList) {
      castList.disabled = locked || !hasSheets();
      if (view('cast-apply')) view('cast-apply').disabled = locked || !castList.value;
      if (view('cast-delete')) view('cast-delete').disabled = locked || !castList.value;
      if (view('cast-save')) view('cast-save').disabled = locked || !chapter;
    }
    view('new').disabled = submitting;
    view('refresh-history').disabled = submitting;
    const edited = dirty();
    const unchanged = job && !edited;
    const ready = new Set(job?.readySegments || []);
    const hasAudio = unchanged && job.hasPrefix;
    view('play').disabled = view('wav').disabled = view('srt').disabled = !hasAudio;
    if (view('mp3')) view('mp3').disabled = !hasAudio;
    view('srt').nextElementSibling.disabled = !hasAudio;
    if (view('stems')) view('stems').disabled = !hasAudio;
    view('play').textContent = job?.state === 'complete' ? '试听整章' : '试听已生成片段';
    view('stop').disabled = submitting || !active;
    output.hidden = !active && !hasAudio;
    if (!chapter) {
      status.textContent = message || '';
      return;
    }

    view('page-title').textContent = title.value.trim() || '章节正文';
    let warning;
    try {
      const pieces = prepared();
      const missing = pieces.find(piece => piece.voiceId &&
        !state.voices.some(item => item.saved && item.id === piece.voiceId));
      if (missing) throw new Error('「' + missing.speakerName + '」的参考音色缺失，请重新选择。');
    } catch (error) { warning = error.message; }

    view('save').disabled = locked || !edited || chapter.source !== source.value || chapter.mode !== mode.value;
    view('go').disabled = locked || Boolean(warning) || (unchanged && job.state === 'complete');
    view('go').textContent = unchanged && ['canceled', 'failed', 'interrupted'].includes(job.state)
      ? '继续生成' : '生成整章';
    let detail = '';
    if (unchanged) {
      const count = ready.size + ' / ' + chapter.segments.length + ' 段';
      if (job.state === 'running' && job.currentSegment) detail = '正在生成第 ' + job.currentSegment + ' 段 · ' + count;
      else if (job.state === 'draft') detail = '草稿已保存';
      else detail = labels[job.state] + ' · ' + count;
      if (job.error) detail += '。' + job.error;
      if (job.archiveWarning) detail += '。' + job.archiveWarning;
    }
    status.textContent = message || [detail, active ? '' : warning].filter(Boolean).join('。');
    updateTools();
  }

  function showProject(nextChapter, nextJob) {
    clearTimeout(timer);
    resetAIReview();
    undoStack = [];
    redoStack = [];
    chapter = nextChapter;
    job = nextJob;
    saved = job ? JSON.stringify(payload()) : '';
    resetRoles();
    entry.hidden = true;
    player.clear();
    review.hidden = false;
    for (const b of $('chapter-links').children) b.classList.toggle('selected', b.dataset.job === job?.id);
    if (!review.closest('[data-panel]').hidden) $('workspace-name').textContent = view('title').value;
    renderRoles();
    renderDocument();
    refresh();
    schedulePoll();
  }

  function hasUnsavedChanges() {
    return chapter ? dirty() : Boolean(source.value.trim() || title.value.trim());
  }

  view('director').onclick = () => {
    if (!chapter || submitting || busy()) return toast('请等待当前任务完成。');
    if (chapter.segments.some(s => !s.speakerId)) return toast('请先确认全部说话人。');
    VoiceTrackCore.bus.emit('director:from-chapter', payload());
  };
  VoiceTrackCore.bus.on('chapter:from-director', async board => {
    if (submitting || busy()) return toast('请先等待章节任务完成。');
    try {
      const roles = board.cast.map((c, i) => ({
        id: c.name === '旁白' ? VoiceTrackChapter.narratorId : 'role-' + i,
        name: c.name, voiceId: c.voiceId || '', instruction: c.voiceDesign || ''
      }));
      if (!roles.some(r => r.id === VoiceTrackChapter.narratorId)) roles.unshift({
        id: VoiceTrackChapter.narratorId, name: '旁白', voiceId: '', instruction: ''
      });
      const segments = board.shots.map(s => ({
        text: s.text, speakerId: roles.find(r => r.name === s.speaker)?.id, cfgScale: s.cfgScale, instruction: s.instruction
      }));
      const spec = { roles, pauseMs: 500, mode: 'script', ...VoiceTrackChapter.restoreDocument('', segments) };
      VoiceTrackChapter.validate(spec);
      if (hasUnsavedChanges() && !await VoiceTrackCore.confirmDialog('整篇配音有未保存的修改。替换为新的分镜草稿？')) return;
      source.value = spec.source;
      title.value = board.title;
      gap.value = '500';
      mode.value = spec.mode;
      history.value = '';
      showProject(spec);
      switchTab('chapter');
      await submit(true);
      toast(job ? '已另存为章节草稿，保留剧组与表演指令。章节统一停顿 500 ms。' : '草稿尚未保存，请在整篇配音中检查。');
    } catch (error) { toast(error.message); }
  });

  VoiceTrackCore.bus.on('chapter:from-drop', async ({ text, title: importedTitle }) => {
    if (submitting || busy()) return toast('请先等待章节任务结束。');
    try {
      const nextChapter = VoiceTrackChapter.readDocument(text, 'novel');
      if (hasUnsavedChanges() && !await VoiceTrackCore.confirmDialog({
        title: '打开导入文档？', message: '整篇配音已有未保存的修改，继续将替换当前草稿。', confirmText: '打开文档'
      })) return;
      if (submitting || busy()) return toast('已有章节任务在运行，暂未导入。');
      source.value = nextChapter.source;
      title.value = importedTitle;
      gap.value = '500';
      mode.value = nextChapter.mode;
      history.value = '';
      view('include-speakers').checked = false;
      showProject(nextChapter);
      switchTab('chapter');
      toast('文档已送入整篇配音，可校对角色后保存。');
    } catch (error) { toast(error.message); }
  });

  view('parse').onclick = async () => {
    try {
      if (chapter && chapter.source === source.value && chapter.mode === mode.value) {
        entry.hidden = true;
        review.hidden = false;
        return;
      }
      const result = VoiceTrackChapter.readDocument(source.value, mode.value);
      if (chapter && !await VoiceTrackCore.confirmDialog('重新识别会重建正文的音色批注。继续？')) return;
      for (const role of result.roles) {
        const previous = chapter?.roles.find(item => item.name === role.name);
        if (previous) Object.assign(role, { voiceId: previous.voiceId, instruction: previous.instruction });
      }
      const selectedSheet = selectedCast();
      if (selectedSheet) {
        const savedIds = state.voices.filter(v => v.saved).map(v => v.id);
        VoiceTrackChapter.applyCastSheet(result.roles, selectedSheet.roles, savedIds, false);
      }
      source.value = result.source;
      showProject(result);
    } catch (error) { refresh(error.message); }
  };
  source.oninput = mode.onchange = title.oninput = () => refresh();
  gap.onchange = () => refresh();
  file.onchange = async () => {
    const selectedFile = QuickSpeech.fileOf(file);
    if (!selectedFile) return;
    file.disabled = true;
    try {
      const params = new URLSearchParams({ filename: selectedFile.name, rule: 'single' });
      const response = await request('/local/book/split?' + params, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: selectedFile
      });
      source.value = (await response.json()).chapters[0].text;
      if (!title.value.trim()) title.value = selectedFile.name.replace(/\.[^.]+$/u, '').slice(0, 100);
      refresh();
    } catch (error) { toast(error.message); }
    finally {
      file.disabled = false;
      file.value = '';
    }
  };

  async function refreshHistory() {
    loadCastSheets();
    try {
      const entries = await (await request(api)).json();
      const previous = history.value || job?.id;
      const options = entries.map(entry => new Option(
        (entry.source === 'agent' ? 'Agent' : '桌面') + ' · ' + entry.title + ' · ' + labels[entry.state], entry.id
      ));
      history.replaceChildren(new Option(entries.length ? '选择章节项目' : '暂无已保存章节', ''), ...options);
      if (entries.some(entry => entry.id === previous)) history.value = previous;
      const directory = $('chapter-links');
      directory.replaceChildren(...entries.map((entry, i) => {
        const link = Studio.button(String(i + 1).padStart(2,'0') + '　' + entry.title, () => {
          if (history.disabled) return;
          history.value = entry.id;
          history.dispatchEvent(new Event('change'));
          view('open-history').click();
        },'chapter-link');
        link.title = entry.title;
        link.dataset.job = entry.id;
        link.classList.toggle('selected',entry.id === job?.id);
        return link;
      }));
      if (!entries.length) directory.append(VoiceTrackCore.el('small',{},'保存项目后在此显示'));
      history.disabled = submitting || !entries.length;
      view('open-history').disabled = submitting || !history.value;
      const delHist = view('delete-history');
      if (delHist) delHist.disabled = submitting || !history.value || (job && history.value === job.id && Boolean(busy()));
    } catch (error) {
      refresh('无法加载章节历史。' + error.message);
    }
  }

  function schedulePoll() {
    clearTimeout(timer);
    if (busy()) {
      const id = job.id;
      timer = setTimeout(() => poll(id), 750);
    }
  }

  async function poll(id) {
    try {
      const next = await (await request(api + '/' + id)).json();
      if (job?.id !== id || submitting) return;
      job = next;
      refresh();
      if (!busy()) refreshHistory();
    } catch (error) {
      if (job?.id !== id || submitting) return;
      refresh('暂时无法读取任务状态。' + error.message);
    }
    schedulePoll();
  }

  function restoreProject({ chapter: spec, editor: meta, job: record, includeSpeakers }) {
    const document = VoiceTrackChapter.restoreDocument(meta.source || '', spec.segments, meta.ranges);
    source.value = document.source;
    mode.value = meta.mode || 'script';
    title.value = meta.title || '';
    gap.value = String(spec.pauseMs);
    view('include-speakers').checked = Boolean(includeSpeakers);
    showProject({ ...spec, ...document, mode: mode.value }, record);
  }

  async function openProject() {
    if (!history.value || (hasUnsavedChanges() && !await VoiceTrackCore.confirmDialog('当前有未保存的内容，确定离开？'))) return;
    const id = history.value;
    submitting = true;
    refresh();
    try {
      restoreProject(await (await request(api + '/' + id + '/project')).json());
      // Voice IDs are stored in the project, while the library may have changed.
      await loadVoices();
      renderRoles();
      refresh();
    } catch (error) { toast(error.message); }
    finally {
      submitting = false;
      refresh();
      schedulePoll();
    }
  }

  async function submit(draft, segmentIndex = null) {
    if (submitting || busy() || !chapter || (draft && !dirty())) return;
    if (source.value !== chapter.source || mode.value !== chapter.mode) return;
    const spec = payload();
    try {
      if (draft) VoiceTrackChapter.validate(spec);
      else prepared();
    } catch (error) { refresh(error.message); return; }
    const resume = !draft && segmentIndex === null && job && !dirty() &&
      ['canceled', 'failed', 'interrupted'].includes(job.state);
    const route = resume ? jobPath() + '/resume' : job ? jobPath() : api;
    const headers = { 'Content-Type': 'application/json' };
    if (!job) headers['Idempotency-Key'] = crypto.randomUUID();
    submitting = true;
    refresh();
    let message;
    try {
      job = await (await request(route, {
        method: job && !resume ? 'PATCH' : 'POST', headers,
        body: resume ? undefined : JSON.stringify({
          ...spec, draft, redoSegment: segmentIndex, includeSpeakers: view('include-speakers').checked
        })
      })).json();
      saved = JSON.stringify(spec);
      player.clear();
      await refreshHistory();
      history.value = job.id;
    } catch (error) { message = error.message; }
    finally {
      submitting = false;
      refresh(message);
      schedulePoll();
    }
  }

  async function stop() {
    if (submitting || !busy()) return;
    const id = job.id;
    clearTimeout(timer);
    submitting = true;
    refresh();
    let message;
    try { job = await (await request(jobPath() + '/cancel', { method: 'POST' })).json(); }
    catch (error) { message = error.message; }
    finally {
      submitting = false;
      refresh(message);
      schedulePoll();
      if (job.id === id && !busy()) refreshHistory();
    }
  }

  async function deleteProject() {
    const id = history.value;
    if (!id || submitting) return;
    const label = history.selectedOptions[0]?.textContent || id;
    if (!await VoiceTrackCore.confirmDialog('永久删除章节项目「' + label + '」及其已生成的音频缓存？')) return;
    submitting = true;
    refresh();
    try {
      await request(api + '/' + id, { method: 'DELETE' });
      if (job?.id === id) {
        clearTimeout(timer);
        resetAIReview();
        undoStack = [];
        redoStack = [];
        chapter = job = null;
        source.value = title.value = '';
        saved = '';
        review.hidden = true;
        entry.hidden = false;
        dismissTools();
        player.clear();
      }
      await refreshHistory();
      toast('已删除章节项目。');
    } catch (error) { toast(error.message); }
    finally {
      submitting = false;
      refresh();
    }
  }

  history.onchange = () => {
    view('open-history').disabled = submitting || !history.value;
    const delHist = view('delete-history');
    if (delHist) delHist.disabled = submitting || !history.value || (job && history.value === job.id && Boolean(busy()));
  };
  view('open-history').onclick = openProject;
  if (view('delete-history')) view('delete-history').onclick = deleteProject;
  view('refresh-history').onclick = refreshHistory;
  if (view('undo')) view('undo').onclick = () => applyHistory(undoStack, redoStack);
  if (view('redo')) view('redo').onclick = () => applyHistory(redoStack, undoStack);
  view('new').onclick = async () => {
    if (hasUnsavedChanges() && !await VoiceTrackCore.confirmDialog('当前有未保存的内容，确定离开？')) return;
    clearTimeout(timer);
    resetAIReview();
    undoStack = [];
    redoStack = [];
    chapter = job = null;
    source.value = title.value = history.value = '';
    mode.value = 'novel';
    gap.value = '500';
    saved = '';
    review.hidden = true;
    entry.hidden = false;
    dismissTools();
    view('include-speakers').checked = false;
    player.clear();
    refresh();
    source.focus();
  };
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !submitting) dismissTools();
    const panel = document.querySelector('[data-panel="chapter"]');
    if (!panel || panel.hidden || !chapter || editor.disabled) return;
    const tag = document.activeElement?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (event.altKey && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      jumpNextPending();
    } else if (!typing && (event.ctrlKey || event.metaKey) && !event.altKey) {
      if (event.key.toLowerCase() === 'z' && !event.shiftKey && undoStack.length) {
        event.preventDefault();
        applyHistory(undoStack, redoStack);
      } else if ((event.key.toLowerCase() === 'y' || (event.key.toLowerCase() === 'z' && event.shiftKey)) && redoStack.length) {
        event.preventDefault();
        applyHistory(redoStack, undoStack);
      }
    }
  });
  view('edit-source').onclick = () => {
    dismissTools();
    entry.hidden = false;
    review.hidden = true;
    source.focus();
  };
  view('go').onclick = () => submit(false);
  view('save').onclick = () => submit(true);
  view('stop').onclick = stop;
  view('play').onclick = () => play(partial('wav'), true);
  view('wav').onclick = () => download('wav');
  if (view('mp3')) view('mp3').onclick = () => download('mp3');
  if (view('stems')) view('stems').onclick = downloadStems;
  view('srt').onclick = () => download('srt');

  const origin = {
    busy: () => submitting || busy() || file.disabled,
    dirty: hasUnsavedChanges,
    show(project, index) {
      restoreProject(project);
      history.value = job.id;
      if (index === undefined) return;
      const mark = view('document').querySelector('[data-index="' + index + '"]');
      if (mark) {
        mark.scrollIntoView({ block: 'center' });
        getSelection().selectAllChildren(mark);
      }
    }
  };
  return { refreshHistory, origin };
}
