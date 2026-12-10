'use strict';

function createChapterCastQueue({ view, mode, gap, editor, getChapter, setSubmitting, request, api,
  refresh, refreshHistory, recordUndo, renderRoles, renderDocument }) {
  let castSheets = [];

  async function loadCastSheets(selectedName) {
    const list = view('cast-list');
    if (!list) return;
    try {
      castSheets = await (await request('/local/cast-sheets')).json();
      const prev = selectedName !== undefined ? selectedName : list.value;
      list.replaceChildren(new Option(castSheets.length ? '选择跨章节剧组表' : '暂无已保存剧组表', ''));
      for (const sheet of castSheets) list.add(new Option(sheet.name + '（' + sheet.roles.length + ' 角色）', sheet.name));
      if (prev && castSheets.some(s => s.name === prev)) list.value = prev;
    } catch { /* Non-fatal if offline. */ }
    refresh();
  }

  async function saveCastSheet() {
    if (!getChapter()) return;
    const nameInput = view('cast-name');
    const name = nameInput.value.trim();
    if (!name) { toast('请先输入剧组表名称。'); nameInput.focus(); return; }
    try {
      const roles = getChapter().roles.map(({ name: rn, voiceId, instruction }) => ({ name: rn, voiceId, instruction }));
      await request('/local/cast-sheets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, roles })
      });
      nameInput.value = '';
      await loadCastSheets(name);
      toast('已保存剧组表「' + name + '」。');
    } catch (error) { toast(error.message); }
  }

  async function applySelectedCastSheet() {
    if (!getChapter() || editor.disabled) return;
    const sheet = castSheets.find(s => s.name === view('cast-list')?.value);
    if (!sheet) return;
    await loadVoices();
    const before = structuredClone({ roles: getChapter().roles, segments: getChapter().segments });
    const savedIds = state.voices.filter(v => v.saved).map(v => v.id);
    const matched = VoiceTrackChapter.applyCastSheet(getChapter().roles, sheet.roles, savedIds, true);
    if (matched > 0) {
      recordUndo(before);
    }
    renderRoles();
    renderDocument();
    refresh(matched ? '已套用剧组表「' + sheet.name + '」，匹配 ' + matched + ' 个角色。' : '剧组表「' + sheet.name + '」中没有匹配的角色或可用音色。');
  }

  async function deleteSelectedCastSheet() {
    const selected = view('cast-list')?.value;
    if (!selected || !await VoiceTrackCore.confirmDialog('删除剧组表「' + selected + '」？')) return;
    try {
      await request('/local/cast-sheets?name=' + encodeURIComponent(selected), { method: 'DELETE' });
      await loadCastSheets('');
      toast('已删除剧组表「' + selected + '」。');
    } catch (error) { toast(error.message); }
  }

  async function batchImportChapters(fileList) {
    const files = Array.from(fileList || []).filter(f => /\.txt$/i.test(f.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    if (!files.length) return;
    if (files.length > 20) { toast('单次最多批量导入 20 个章节文件。'); return; }
    setSubmitting(true);
    refresh('正在批量解析并加入队列…');
    let queuedCount = 0;
    let draftCount = 0;
    let failCount = 0;
    try {
      await loadVoices();
      const savedIds = state.voices.filter(v => v.saved).map(v => v.id);
      const selectedSheet = castSheets.find(s => s.name === view('cast-list')?.value);
      const pauseMs = Number(gap.value);
      const includeSpeakers = view('include-speakers').checked;
      for (const f of files) {
        try {
          if (f.size > 4 * VoiceTrackChapter.maxChars + 3) throw new Error('文件超长');
          const raw = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer());
          const parsed = VoiceTrackChapter.readDocument(raw, mode.value);
          if (selectedSheet) VoiceTrackChapter.applyCastSheet(parsed.roles, selectedSheet.roles, savedIds, false);
          VoiceTrackChapter.fillDefaultVoices(parsed.roles, savedIds);
          const hasPending = parsed.segments.some(s => s.speakerId === null);
          const missingVoice = parsed.roles.some(r => r.id !== VoiceTrackChapter.narratorId && (!r.voiceId || !savedIds.includes(r.voiceId)));
          const asDraft = hasPending || missingVoice;
          const chapterTitle = f.name.replace(/\.txt$/i, '').slice(0, 100);
          await request(api, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
            body: JSON.stringify({
              title: chapterTitle,
              source: parsed.source,
              mode: parsed.mode,
              pauseMs,
              includeSpeakers,
              draft: asDraft,
              roles: parsed.roles,
              ranges: parsed.segments.map(({ start, end }) => [start, end]),
              segments: parsed.segments.map(({ text: t, speakerId }) => ({ text: t, speakerId }))
            })
          });
          if (asDraft) draftCount++;
          else queuedCount++;
        } catch { failCount++; }
      }
      await refreshHistory();
      const parts = [];
      if (queuedCount) parts.push(queuedCount + ' 章已进入后台队列');
      if (draftCount) parts.push(draftCount + ' 章存为草稿待核对');
      if (failCount) parts.push(failCount + ' 章导入失败');
      const summary = '批量导入完成：' + (parts.join('，') || '无有效文件') + '。';
      toast(summary, 4000);
      refresh(summary);
    } finally {
      setSubmitting(false);
      refresh();
    }
  }

  if (view('batch-btn') && view('batch-files')) {
    view('batch-btn').onclick = () => view('batch-files').click();
    view('batch-files').onchange = async event => {
      await batchImportChapters(event.target.files);
      event.target.value = '';
    };
  }
  if (view('cast-list')) view('cast-list').onchange = () => refresh();
  if (view('cast-save')) view('cast-save').onclick = saveCastSheet;
  if (view('cast-apply')) view('cast-apply').onclick = applySelectedCastSheet;
  if (view('cast-delete')) view('cast-delete').onclick = deleteSelectedCastSheet;
  return { loadCastSheets, hasSheets: () => castSheets.length > 0,
    selected: () => castSheets.find(sheet => sheet.name === view('cast-list')?.value) };
}
