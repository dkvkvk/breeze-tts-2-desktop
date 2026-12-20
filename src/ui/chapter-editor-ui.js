'use strict';

function createChapterEditor({ view, editor, getChapter, getJob, isSubmitting, setSubmitting, refresh,
  request, recordUndo, dirty, prepared, play, jobPath, submit }) {
  const roleList = view('roles');
  const paper = view('document');
  const note = view('margin-note');
  const tools = view('selection-tools');
  const choice = view('speaker-choice');
  const createForm = view('create-form');
  const instForm = view('inst-form');
  const voiceOptions = view('voice-options');
  const aliasSource = view('alias-source');
  const aliasTarget = view('alias-target');
  const chapterDocument = createChapterDocument({ paper, legend: view('legend'), pendingCount: view('pending-count'),
    nextPending: view('next-pending'), narratorId: VoiceTrackChapter.narratorId, narratorVoice: VoiceTrackChapter.narratorVoice });
  const { colorRole, hasNarratorMark, textPosition } = chapterDocument;
  let designPresets = [];
  let range = null;
  let nextRoleNumber;

  function selectRoles(select, value, placeholder) {
    const options = getChapter().roles.map(role => new Option(role.name, role.id));
    select.replaceChildren(...(placeholder ? [new Option(placeholder, '')] : []), ...options);
    select.value = value || '';
  }

  function renderRoles() {
    const roles = getChapter().roles.map(role => {
      const row = document.createElement('div');
      const name = document.createElement('input');
      const voice = document.createElement('select');
      const instruction = document.createElement('input');
      row.className = 'chapter-role';
      colorRole(row, role.id);
      name.type = 'text';
      name.value = role.name;
      name.maxLength = 32;
      name.setAttribute('aria-label', '角色名称');
      name.onchange = () => {
        try {
          const next = VoiceTrackChapter.roleName(name.value);
          if (getChapter().roles.some(other => other.id !== role.id && other.name === next)) throw new Error('角色名已存在。');
          role.name = next;
          renderRoles();
          renderDocument();
          refresh();
        } catch (error) {
          name.value = role.name;
          toast(error.message);
        }
      };
      const defaultLabel = role.id === VoiceTrackChapter.narratorId ? '模型默认音色' : '请选择参考音色';
      voice.add(new Option(defaultLabel, ''));
      for (const item of state.voices.filter(item => item.saved)) voice.add(new Option(voiceDisplayName(item), item.id));
      if (role.voiceId && !Array.from(voice.options).some(option => option.value === role.voiceId)) {
        voice.add(new Option(role.voiceId + '（音色缺失）', role.voiceId));
      }
      voice.value = role.voiceId;
      voice.setAttribute('aria-label', role.name + '参考音色');
      voice.onchange = () => {
        role.voiceId = voice.value;
        row.querySelector('.avatar').replaceWith(Studio.art(role.voiceId || role.id));
        renderDocument();
        refresh();
      };
      instruction.type = 'text';
      instruction.placeholder = '表演指令（可选）';
      instruction.maxLength = 8192;
      instruction.value = role.instruction;
      instruction.setAttribute('aria-label', role.name + '表演指令');
      instruction.oninput = () => { role.instruction = instruction.value; refresh(); };
      row.dataset.role = role.id;
      row.append(Studio.art(role.voiceId || role.id), name, voice, instruction);
      return row;
    });
    roleList.replaceChildren(...roles);
    selectRoles(aliasSource, aliasSource.value, '选择别名');
    const narrator = aliasSource.querySelector('option[value="narrator"]');
    if (narrator) narrator.disabled = true;
    selectRoles(aliasTarget, aliasTarget.value, '保留的角色');
    updateAlias();
  }

  function dismissTools() {
    tools.hidden = note.hidden = true;
    CSS.highlights?.delete('studio-line');
    roleList.querySelector('.current-role')?.classList.remove('current-role');
    range = null;
    voiceOptions.hidden = createForm.hidden = true;
    if (instForm) instForm.hidden = true;
  }

  function renderDocument() {
    dismissTools();
    chapterDocument.render(getChapter());
  }

  function positionTools() {
    if (!range || tools.hidden) return;
    const bounds = range.anchor.getBoundingClientRect();
    if (!note.hidden) {
      const page = paper.parentElement.getBoundingClientRect();
      note.style.top = Math.max(8, Math.min(bounds.top - page.top - 3, page.height - note.offsetHeight - 8)) + 'px';
    }
    const width = tools.offsetWidth;
    const height = tools.offsetHeight;
    const margin = 12;
    const below = bounds.bottom + 6;
    const top = below + height <= innerHeight - margin ? below : bounds.top - height - 8;
    tools.style.left = Math.max(margin, Math.min(bounds.left, innerWidth - width - margin)) + 'px';
    tools.style.top = Math.max(margin, Math.min(top >= margin ? top : bounds.bottom + 8,
      innerHeight - height - margin)) + 'px';
  }

  function showTools(start, end, anchor) {
    if (!getChapter().source.slice(start, end).trim()) return;
    const index = getChapter().segments.findIndex(segment => segment.start === start && segment.end === end);
    dismissTools();
    range = { start, end, index, anchor };
    const segment = getChapter().segments[index];
    const role = getChapter().roles.find(item => item.id === segment?.speakerId);
    if (index >= 0) {
      const line = paper.querySelector('[data-index="' + index + '"]');
      if (line && CSS.highlights) {
        const highlight = document.createRange();
        highlight.selectNodeContents(line);
        CSS.highlights.set('studio-line', new Highlight(highlight));
      }
      Array.from(roleList.children).find(row => row.dataset.role === role?.id)?.classList.add('current-role');
    }
    note.hidden = !segment || (role?.id === VoiceTrackChapter.narratorId && !hasNarratorMark(role) && !segment.instruction);
    if (!note.hidden) {
      colorRole(note, segment.speakerId);
      view('note-role').textContent = role?.name || '待确认说话人';
      const voice = state.voices.find(item => item.id === role?.voiceId);
      view('note-voice').textContent = voice ? voiceDisplayName(voice) : role?.voiceId || '尚未指定音色';
      const noteInst = view('note-inst');
      if (noteInst) {
        noteInst.textContent = segment.instruction ? ('语气：' + segment.instruction) : '';
        noteInst.hidden = !segment.instruction;
      }
    }
    voiceOptions.hidden = createForm.hidden = true;
    if (instForm) instForm.hidden = true;
    updateTools();
    tools.hidden = false;
    positionTools();
  }

  function updateTools() {
    const index = range?.index ?? -1;
    const lineInst = view('line-inst');
    if (lineInst) lineInst.hidden = index < 0;
    view('preview-mark').hidden = index < 0 || dirty() || !getJob()?.readySegments.includes(index);
    view('rerun-mark').hidden = index < 0 || !getJob() || getJob().state === 'draft' || !canGenerate();
  }

  function captureSelection(event) {
    if (!getChapter() || editor.disabled) return;
    const selected = getSelection();
    if (selected.rangeCount && !selected.isCollapsed) {
      const selection = selected.getRangeAt(0);
      if (paper.contains(selection.startContainer) && paper.contains(selection.endContainer)) {
        showTools(textPosition(selection.startContainer, selection.startOffset),
          textPosition(selection.endContainer, selection.endOffset), selection.cloneRange());
        return;
      }
    }
    if (event.type !== 'pointerup') return;
    const mark = event.target.closest('[data-index]');
    if (!mark || !paper.contains(mark)) return;
    const segment = getChapter().segments[Number(mark.dataset.index)];
    showTools(segment.start, segment.end, mark);
  }

  function canGenerate() {
    try {
      const pieces = prepared();
      return !pieces.some(piece => piece.voiceId &&
        !state.voices.some(item => item.saved && item.id === piece.voiceId));
    } catch (error) { return false; }
  }

  function applyRole(id, skipUndo = false) {
    const nextSegments = VoiceTrackChapter.assignRange(getChapter(), range.start, range.end, id);
    if (!skipUndo) recordUndo();
    getChapter().segments = nextSegments;
    getSelection().removeAllRanges();
    renderDocument();
    refresh();
  }

  function addRole(name, voiceId = '') {
    if (getChapter().roles.length >= VoiceTrackChapter.maxRoles) throw new Error('角色数量已达到上限。');
    const role = { id: 'role-' + nextRoleNumber++, name, voiceId, instruction: '' };
    getChapter().roles.push(role);
    return role;
  }

  function openVoiceOptions() {
    const roles = document.createElement('optgroup');
    roles.label = '章节角色';
    for (const role of getChapter().roles) roles.append(new Option(role.name, 'role:' + role.id));
    const voices = document.createElement('optgroup');
    voices.label = '已保存的音色';
    for (const voice of state.voices.filter(item => item.saved)) voices.append(new Option(voiceDisplayName(voice), 'voice:' + voice.id));
    choice.replaceChildren(new Option('选择角色或音色', ''), roles);
    if (voices.children.length) choice.append(voices);
    view('apply-voice').disabled = true;
    createForm.hidden = true;
    if (instForm) instForm.hidden = true;
    voiceOptions.hidden = false;
    positionTools();
    choice.focus();
  }

  function applyVoice() {
    if (!range || !choice.value) return;
    const [kind, ...rest] = choice.value.split(':');
    const value = rest.join(':');
    try {
      if (kind === 'role') return applyRole(value);
      const speakers = new Set(getChapter().segments.filter(segment =>
        segment.start < range.end && segment.end > range.start).map(segment => segment.speakerId));
      let role = speakers.size === 1 && getChapter().roles.find(item =>
        item.id !== VoiceTrackChapter.narratorId && !item.voiceId && speakers.has(item.id));
      let pushedUndo = false;
      if (role) {
        VoiceTrackChapter.assignRange(getChapter(), range.start, range.end, role.id);
        recordUndo();
        pushedUndo = true;
        role.voiceId = value;
        renderRoles();
      } else role = getChapter().roles.find(item => item.voiceId === value);
      if (!role) {
        let name = '音色 ' + nextRoleNumber;
        try { name = VoiceTrackChapter.roleName(state.voices.find(item => item.id === value)?.metadata?.display_name); } catch (error) { /* Voice IDs may contain punctuation. */ }
        if (getChapter().roles.some(item => item.name === name)) name = '音色 ' + nextRoleNumber;
        VoiceTrackChapter.assignRange(getChapter(), range.start, range.end, 'role-' + nextRoleNumber);
        recordUndo();
        pushedUndo = true;
        role = addRole(name, value);
        renderRoles();
      }
      applyRole(role.id, pushedUndo);
    } catch (error) { toast(error.message); }
  }

  async function openCreateForm() {
    createForm.reset();
    const roleId = getChapter().segments[range.index]?.speakerId;
    const role = getChapter().roles.find(item => item.id === roleId && !item.voiceId &&
      item.id !== VoiceTrackChapter.narratorId);
    view('voice-name').value = role?.name || '';
    view('create-status').textContent = '';
    voiceOptions.hidden = true;
    if (instForm) instForm.hidden = true;
    createForm.hidden = false;
    view('design-label').hidden = true;
    positionTools();
    view('voice-name').focus();
    try {
      designPresets = await (await request('/local/design-presets')).json();
      const select = view('design-choice');
      select.replaceChildren(new Option('自定义音色描述', ''), ...designPresets.map(
        (preset, index) => new Option(preset.name, String(index))));
      view('design-label').hidden = !designPresets.length;
      positionTools();
    } catch (error) { /* Custom descriptions remain available. */ }
  }

  async function createVoice(event) {
    event.preventDefault();
    if (!range || isSubmitting()) return;
    let name;
    let role;
    const instruction = view('voice-instruction').value.trim();
    if (!instruction) { toast('请填写音色描述。'); return; }
    const selection = range;
    try {
      name = VoiceTrackChapter.roleName(view('voice-name').value);
      role = getChapter().roles.find(item => item.name === name);
      if (role?.voiceId || state.voices.some(item => item.saved && item.metadata?.display_name === name)) {
        throw new Error('该名称已有音色，可选择已有音色或换一个名称。');
      }
      if (!role && getChapter().roles.length >= VoiceTrackChapter.maxRoles) throw new Error('角色数量已达到上限。');
      VoiceTrackChapter.assignRange(getChapter(), selection.start, selection.end, role?.id || 'role-' + nextRoleNumber);
    } catch (error) { toast(error.message); return; }

    setSubmitting(true);
    refresh();
    view('create-status').textContent = '正在生成参考音色…';
    try {
      const text = '天色渐亮，窗外传来轻轻的脚步声。我们先到门口看看，再决定往哪里走。';
      const signal = AbortSignal.timeout(180000);
      const response = await request('/api/speech', {
        method: 'POST', body: QuickSpeech.buildSpeechForm(text, instruction, '', null, ''), signal,
        headers: { 'X-VoiceTrack-Spoken': '1' }
      });
      const clip = await BreezeLongform.readPcm(response, BreezeLongform.sampleRate * 30, signal);
      const reference = BreezeLongform.wav([{ ...clip, start: 0 }], 0);
      const form = new FormData();
      form.append('ref_audio', reference, 'chapter-reference.wav');
      form.append('ref_text', QuickSpeech.spokenText(response, text));
      form.append('description', Array.from(instruction).slice(0, 1000).join(''));
      form.append('metadata', JSON.stringify({ display_name: name }));
      form.append('name', 'chapter-' + crypto.randomUUID());
      const voice = await (await request('/api/voices', { method: 'POST', body: form, signal })).json();
      if (!voice.id) throw new Error('未收到新音色的编号。');
      if (!role) role = addRole(name);
      role.voiceId = voice.id;
      await loadVoices();
      range = selection;
      applyRole(role.id);
      renderRoles();
      toast('已创建并应用「' + name + '」。');
    } catch (error) { view('create-status').textContent = error.message; }
    finally {
      setSubmitting(false);
      refresh();
    }
  }
  function updateAlias() {
    view('merge-role').disabled = !aliasSource.value || !aliasTarget.value ||
      aliasSource.value === VoiceTrackChapter.narratorId || aliasSource.value === aliasTarget.value;
  }

  function jumpNextPending() {
    if (!getChapter() || editor.disabled) return;
    const marks = Array.from(paper.querySelectorAll('.chapter-mark.is-unassigned[data-index]'));
    if (!marks.length) { toast('当前没有待确认的对白。'); return; }
    const current = range?.index ?? -1;
    const target = marks.find(el => Number(el.dataset.index) > current) || marks[0];
    const index = Number(target.dataset.index);
    const segment = getChapter().segments[index];
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showTools(segment.start, segment.end, target);
  }

  function openLineInst() {
    if (!range || range.index < 0 || !instForm) return;
    const seg = getChapter().segments[range.index];
    view('line-inst-input').value = seg?.instruction || '';
    voiceOptions.hidden = createForm.hidden = true;
    instForm.hidden = false;
    positionTools();
    view('line-inst-input').focus();
  }

  function applyLineInst(event) {
    event.preventDefault();
    if (!range || range.index < 0) return;
    const seg = getChapter().segments[range.index];
    if (!seg) return;
    const next = view('line-inst-input').value.trim();
    if ((seg.instruction || '') !== next) {
      recordUndo();
      if (next) seg.instruction = next;
      else delete seg.instruction;
      dismissTools();
      refresh();
      toast(next ? '已设置单句语气。' : '已清除单句语气。');
    } else {
      dismissTools();
    }
  }

  view('add-role').onclick = () => {
    const input = view('new-role');
    try {
      if (getChapter().roles.length >= VoiceTrackChapter.maxRoles) throw new Error('角色数量已达到上限。');
      const name = VoiceTrackChapter.roleName(input.value);
      if (getChapter().roles.some(role => role.name === name)) throw new Error('角色名已存在。');
      addRole(name);
      input.value = '';
      renderRoles();
      renderDocument();
      refresh();
    } catch (error) { toast(error.message); }
  };
  aliasSource.onchange = aliasTarget.onchange = updateAlias;
  view('merge-role').onclick = async () => {
    const from = getChapter().roles.find(role => role.id === aliasSource.value);
    const to = getChapter().roles.find(role => role.id === aliasTarget.value);
    if (!await VoiceTrackCore.confirmDialog('把「' + from.name + '」的全部台词分给「' + to.name + '」？')) return;
    recordUndo();
    for (const segment of getChapter().segments) {
      if (segment.speakerId === from.id) segment.speakerId = to.id;
    }
    getChapter().roles = getChapter().roles.filter(role => role.id !== from.id);
    renderRoles();
    renderDocument();
    refresh();
  };
  view('refresh-voices').onclick = async () => {
    await loadVoices();
    renderRoles();
    refresh();
  };
  view('voice-defaults').onclick = async () => {
    const current = getChapter();
    await loadVoices();
    if (getChapter() !== current || editor.disabled) return;
    const before = structuredClone({ roles: getChapter().roles, segments: getChapter().segments });
    const count = VoiceTrackChapter.fillDefaultVoices(getChapter().roles, state.voices.filter(voice => voice.saved).map(voice => voice.id));
    if (count > 0) {
      recordUndo(before);
    }
    renderRoles();
    renderDocument();
    refresh(count ? '已为 ' + count + ' 个角色分配默认音色。' : '没有角色需要补配默认音色。');
  };
  if (view('next-pending')) view('next-pending').onclick = jumpNextPending;
  if (view('line-inst')) view('line-inst').onclick = openLineInst;
  if (instForm) instForm.onsubmit = applyLineInst;
  paper.addEventListener('pointerdown', () => { if (!isSubmitting()) dismissTools(); });
  paper.addEventListener('pointerup', captureSelection);
  paper.addEventListener('keyup', captureSelection);
  document.addEventListener('pointerdown', event => {
    if (!isSubmitting() && !paper.contains(event.target) && !tools.contains(event.target)) dismissTools();
  });
  window.addEventListener('scroll', positionTools, { passive: true });
  window.addEventListener('resize', positionTools);
  view('use-voice').onclick = openVoiceOptions;
  view('new-voice').onclick = openCreateForm;
  view('dismiss-tools').onclick = dismissTools;
  view('preview-mark').onclick = () => play(jobPath() + '/preview/' + range.index);
  view('rerun-mark').onclick = () => {
    const index = range.index;
    if (getChapter()?.segments?.[index]) {
      getChapter().segments[index].seed = Math.floor(Math.random() * 999999) + 1;
    }
    dismissTools();
    submit(false, index);
  };
  view('apply-voice').onclick = applyVoice;
  choice.onchange = () => { view('apply-voice').disabled = !choice.value; };
  view('design-choice').onchange = event => {
    const preset = designPresets[event.target.value];
    if (event.target.value && preset) view('voice-instruction').value = preset.instruction;
  };
  createForm.onsubmit = createVoice;
  function resetRoles() {
    nextRoleNumber = 1 + Math.max(0, ...getChapter().roles.map(role => Number(/^role-(\d+)$/.exec(role.id)?.[1]) || 0));
  }
  return { renderRoles, renderDocument, dismissTools, updateTools, jumpNextPending, resetRoles };
}
