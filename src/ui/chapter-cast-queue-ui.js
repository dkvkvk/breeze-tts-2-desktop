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

  VoiceTrackCore.bus.on('backup:restored', () => loadCastSheets());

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

  const { el, modal } = VoiceTrackCore;
  const book = view('book-dialog'), album = view('album-dialog');
  let sourceFile, previews = [], generation = 0, albumAbort;
  const chosen = host => [...host.querySelectorAll('input:checked')].map(field => Number(field.value));
  function controls(host, list, count) {
    const update = () => { count.textContent = '已选 ' + chosen(list).length + ' / ' + list.children.length + ' 章'; };
    list.onchange = update;
    host.querySelector('[data-all]').onclick = () => {
      for (const box of list.querySelectorAll('input')) box.checked = true;
      update();
    };
    host.querySelector('[data-flip]').onclick = () => {
      for (const box of list.querySelectorAll('input')) box.checked = !box.checked;
      update();
    };
    host.querySelector('[data-range]').onclick = () => {
      const input = host.querySelector('[data-range-input]');
      const match = input.value.match(/^\s*(\d{1,3})\s*(?:[-–—至]\s*(\d{1,3}))?\s*$/u);
      const lo = Number(match?.[1]), hi = Number(match?.[2] || lo);
      if (!(lo >= 1 && hi >= lo && hi <= list.children.length)) {
        input.focus();
        count.textContent = '请输入有效范围，例如 1–10。';
        return;
      }
      [...list.querySelectorAll('input')].forEach((box, i) => { box.checked = i + 1 >= lo && i + 1 <= hi; });
      update();
    };
    return update;
  }
  const list = view('book-list'), albumList = view('album-list');
  const update = controls(book, list, view('book-count'));
  const updateAlbum = controls(album, albumList, view('album-count'));
  function entry(part, i, checked) {
    return el('li', {}, el('label', {}, el('input', { type: 'checkbox', value: i, checked }),
      el('span', {}, part.title), el('small', {}, part.text ? part.text.length.toLocaleString() + ' 字' : '')));
  }
  async function split(file, rule, prefix) {
    if (!file?.size || file.size > 15 * 1048576) throw new Error('请选择非空且不超过 15 MiB 的文档。');
    const params = new URLSearchParams({ filename: file.name, rule });
    if (rule === 'prefix') params.set('prefix', prefix);
    const response = await request('/local/book/split?' + params, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file
    });
    return (await response.json()).chapters;
  }
  function showParts(parts) {
    previews = parts;
    list.replaceChildren(...parts.map((part, i) => entry(part, i, true)));
    update();
    view('book-queue').disabled = view('book-drafts').disabled = !parts.length;
  }
  async function previewBook() {
    const id = ++generation;
    showParts([]);
    const rule = view('book-rule').value;
    const prefix = view('book-prefix');
    prefix.hidden = rule !== 'prefix';
    if (!sourceFile) return;
    const name = sourceFile.name;
    if (!prefix.hidden && !prefix.value.trim()) {
      view('book-status').textContent = '填写章节标题开头的固定文字，再点「重新拆章」。';
      prefix.focus();
      return;
    }
    view('book-status').textContent = '正在本机解析 ' + name;
    try {
      const parts = await split(sourceFile, rule, prefix.value.trim());
      if (generation !== id) return;
      showParts(parts);
      view('book-status').textContent = name + ' · 可调整拆章规则后重新预览。';
    } catch (error) {
      if (generation === id) view('book-status').textContent = error.message;
    }
  }
  function showDialog(single) {
    view('book-rules').hidden = !single;
    const cast = view('book-cast');
    cast.replaceChildren(new Option('不套用剧组表', ''), ...castSheets.map(sheet => new Option(sheet.name, sheet.name)));
    cast.value = view('cast-list').value;
    view('book-mode').value = single ? 'novel' : mode.value;
    showParts([]);
    modal.open(book);
  }
  async function batchImportChapters(fileList) {
    const files = Array.from(fileList || []).filter(f => /\.(?:txt|md|docx)$/i.test(f.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    if (!files.length || files.length > 20) return toast('请选择 1–20 份 TXT、Markdown 或 DOCX 文件。');
    sourceFile = null;
    const id = ++generation;
    showDialog(false);
    const parts = [], failed = [];
    for (const file of files) {
      if (generation !== id) return;
      view('book-status').textContent = '正在读取 ' + file.name;
      try {
        const [part] = await split(file, 'single');
        parts.push({ ...part, title: file.name.replace(/\.[^.]+$/u, '').slice(0, 100) });
      } catch (error) { failed.push(file.name + '：' + error.message); }
    }
    if (generation !== id) return;
    showParts(parts);
    view('book-status').textContent = failed.length ? '已跳过 ' + failed.join('；') : '多文件导入 · 每份文件对应一章。';
  }

  async function submitParts(onlyDrafts) {
    const parts = chosen(list).map(i => previews[i]);
    if (!parts.length) { view('book-count').textContent = '请至少选择一章。'; return; }
    const selectedSheet = castSheets.find(sheet => sheet.name === view('book-cast').value);
    const selectedMode = view('book-mode').value;
    const pauseMs = Number(gap.value);
    const includeSpeakers = view('include-speakers').checked;
    modal.close(book);
    setSubmitting(true);
    refresh('正在准备章节…');
    const failures = [];
    let queued = 0, drafts = 0;
    try {
      await loadVoices();
      const savedIds = state.voices.filter(v => v.saved).map(v => v.id);
      for (const part of parts) {
        refresh('正在提交 ' + part.title);
        try {
          const parsed = VoiceTrackChapter.readDocument(part.text, selectedMode);
          if (selectedSheet) VoiceTrackChapter.applyCastSheet(parsed.roles, selectedSheet.roles, savedIds, false);
          VoiceTrackChapter.fillDefaultVoices(parsed.roles, savedIds);
          const pending = parsed.segments.some(s => s.speakerId === null) ||
            parsed.roles.some(r => r.id !== VoiceTrackChapter.narratorId && (!r.voiceId || !savedIds.includes(r.voiceId)));
          let draft = onlyDrafts || pending;
          const body = {
            title: part.title.slice(0, 100), source: parsed.source, mode: parsed.mode, pauseMs, includeSpeakers,
            roles: parsed.roles, bookBatch: true, ranges: parsed.segments.map(({ start, end }) => [start, end]),
            segments: parsed.segments.map(({ text, speakerId }) => ({ text, speakerId }))
          };
          const send = () => request(api, {
            method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, json: { ...body, draft }
          });
          try { await send(); }
          catch (error) {
            if (draft || ![409, 429, 503].includes(error.status)) throw error;
            draft = true;
            await send();
          }
          draft ? drafts++ : queued++;
        } catch (error) { failures.push(part.title + '：' + error.message); }
      }
      await refreshHistory();
    } finally { setSubmitting(false); }
    const summary = '已入队 ' + queued + ' 章，草稿 ' + drafts + ' 章' +
      (failures.length ? '。失败 ' + failures.length + ' 章：' + failures.slice(0, 3).join('；') : '。');
    refresh(summary);
    toast(summary, 5000);
  }
  view('book-open').onclick = () => view('book-file').click();
  view('book-file').onchange = async event => {
    sourceFile = event.target.files[0];
    if (!sourceFile) return;
    event.target.value = '';
    view('book-rule').value = 'auto';
    showDialog(true);
    await previewBook();
  };
  view('book-rule').onchange = view('book-resplit').onclick = previewBook;
  view('book-prefix').oninput = () => { generation++; showParts([]); };
  view('book-drafts').onclick = () => submitParts(true).catch(error => toast(error.message));
  view('book-queue').onclick = () => submitParts(false).catch(error => toast(error.message));
  view('book-close').onclick = () => modal.close(book);
  book.addEventListener('close', () => { generation++; previews = []; sourceFile = null; list.replaceChildren(); });

  view('album-open').onclick = async () => {
    try {
      const items = (await (await request(api)).json()).filter(item => item.state === 'complete')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      albumList.replaceChildren(...items.map((item, i) => {
        const row = entry(item, i, false);
        row.dataset.job = item.id;
        for (const [direction, label] of [[-1, '上移'], [1, '下移']]) {
          row.append(el('button', { type: 'button', class: 'btn btn-sm', 'aria-label': label + item.title, onclick: () => {
            if (direction === -1) row.previousElementSibling?.before(row);
            else row.nextElementSibling?.after(row);
          } }, label));
        }
        return row;
      }));
      updateAlbum();
      view('album-status').textContent = items.length
        ? '按列表顺序导出，最多 200 章、合计 512 MiB 源音频。' : '还没有已完成的章节，请先生成配音。';
      view('album-export').disabled = !items.length;
      modal.open(album);
    } catch (error) { toast(error.message); }
  };
  view('album-export').onclick = async () => {
    const ids = [...albumList.children].filter(row => row.querySelector('input').checked).map(row => row.dataset.job);
    const status = view('album-status');
    if (!ids.length || ids.length > 200) { status.textContent = '请选择 1–200 章。'; return; }
    const controller = albumAbort = new AbortController();
    view('album-fields').disabled = true;
    view('album-close').textContent = '取消导出';
    status.textContent = '正在统一各章响度并打包…';
    try {
      const response = await request('/local/book/album', { method: 'POST', signal: controller.signal, json: {
        ids, mode: view('album-mode').value, preset: view('album-preset').value, format: view('album-format').value
      } });
      const blob = await response.blob();
      controller.signal.throwIfAborted();
      downloadBlob(blob, '有声书专辑.zip');
      modal.close(album);
    } catch (error) { if (!controller.signal.aborted) status.textContent = error.message; }
    finally {
      if (albumAbort === controller) albumAbort = null;
      view('album-fields').disabled = false;
      view('album-close').textContent = '关闭';
    }
  };
  album.addEventListener('close', () => albumAbort?.abort());
  view('album-close').onclick = () => modal.close(album);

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
