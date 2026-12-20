'use strict';
/* 成品库界面与自动归档助手：永久保存各页面与插件生成的音频与字幕，支持筛选、内联试听、下载、重命名与删除 */
(function (global) {
  let cached = { items: [], totalBytes: 0, dir: '' };
  const rowsById = new Map();
  let emptyRow;
  let playingId = '';
  let player;
  let openOrigin;
  let editingItem;
  let downloading = false;
  const selected = new Set();
  const outputRoute = id => '/local/outputs/' + encodeURIComponent(id);

  function toBase64Utf8(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  async function keepOutput(payload, reason) {
    if (global.VoiceTrackPending) {
      try { return await global.VoiceTrackPending.keep(payload, reason); }
      catch { /* The generating page can still offer direct downloads. */ }
    }
    toast(reason + '请先下载新作品。', { duration: 7000 });
  }

  // Index metadata can outlive the file it describes. Compare local bytes
  // in bounded chunks before attaching captions or clearing a pending take.
  async function sameAudio(id, blob) {
    if (!blob?.size) return false;
    const res = await fetch(outputRoute(id) + '/audio', { method: 'GET', cache: 'no-store' });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 404) throw new Error('原成品不存在或音频暂不可用，请恢复原文件后重试。');
      throw new Error('无法核对原音频，请稍后重试。');
    }
    const reader = res.body.getReader();
    let offset = 0;
    try {
      const length = res.headers.get('Content-Length');
      if (length !== null && Number(length) !== blob.size) return false;
      while (true) {
        const { done, value } = await reader.read();
        if (done) return offset === blob.size;
        const end = offset + value.length;
        if (end > blob.size) return false;
        const expected = new Uint8Array(await blob.slice(offset, end).arrayBuffer());
        for (let i = 0; i < value.length; i++) if (value[i] !== expected[i]) return false;
        offset = end;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  // Older pending records have no archive ID. A title alone is never enough
  // to associate a subtitle with an existing output.
  async function existingOutput(take) {
    if (take.outputId) return { id: take.outputId };
    const { items } = await (await request('/local/outputs')).json();
    const key = take.archiveKey || take.id;
    const known = items.filter(row => key && row.archiveKey === key);
    if (known.length > 1) throw new Error('归档编号重复，请检查成品库索引。');
    if (known.length) {
      if (known[0].bytes !== take.audioBlob.size || known[0].format !== (take.format || 'wav')) {
        throw new Error('已有成品和暂存音频不匹配，请核对后再试。');
      }
      return known[0];
    }
    if (take.archiveKey || !/音频已归档|无法确认归档/.test(take.reason)) return null;
    let match;
    for (const row of items) {
      if (row.format !== take.format || row.source !== take.source || row.bytes !== take.audioBlob.size) continue;
      if (!await sameAudio(row.id, take.audioBlob)) continue;
      if (match) throw new Error('存在多条相同的音频，无法确定对应作品。请下载暂存文件核对。');
      match = row;
    }
    if (!match) throw new Error('未找到旧暂存对应的音频，请恢复原文件或下载暂存文件核对。');
    return match;
  }

  async function postAudio(payload) {
    const { title, source, voice, text, durationSec, format, audioBlob } = payload;
    const archiveKey = payload.archiveKey || payload.id;
    let reason = '成品库写入失败，本次未归档。';
    try {
      const meta = {
        title: title || '',
        source: source || '核心合成',
        voice: voice || '',
        voiceRefs: payload.voiceRefs,
        text: String(text || '').slice(0, 320),
        durationSec: Number(durationSec) || 0,
        format: format === 'mp3' ? 'mp3' : 'wav'
      };
      const res = await fetch('/local/outputs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          ...(archiveKey ? { 'X-Output-Request': archiveKey } : {}),
          'X-Output-Meta': toBase64Utf8(meta)
        },
        body: audioBlob
      });
      if (res.status === 409) {
        const detail = await res.json().catch(() => ({}));
        if (detail.error) reason = detail.error;
      } else if (res.ok) {
        const { item } = await res.json();
        if (item?.id) return { item };
      }
    } catch { reason = '无法确认归档结果，请核对成品库。'; }
    return { item: null, reason };
  }

  async function archive(payload, retry) {
    const { srtText } = payload;
    let item = retry ? await existingOutput(payload) : null;
    if (item && (payload.outputId || item.archiveKey === (payload.archiveKey || payload.id))) {
      try {
        if (!await sameAudio(item.id, payload.audioBlob)) {
          return { item: null, reason: '原音频与暂存录音不一致，已保留暂存。请下载核对或恢复原文件。' };
        }
      } catch (error) {
        return { item: null, reason: error.message || '无法核对原音频，已保留暂存。' };
      }
    }
    if (!item) {
      const result = await postAudio(payload);
      if (!result.item) return result;
      item = result.item;
    }
    let reason = '';
    if (srtText && String(srtText).trim()) {
      reason = '音频已归档，字幕保存失败。';
      try {
        const captions = await fetch(outputRoute(item.id) + '/srt', {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'If-None-Match': '*' },
          body: String(srtText)
        });
        if (!captions.ok) {
          if (captions.status === 409) reason = (await captions.json()).error || reason;
          if (captions.status === 404) reason = '原成品已不存在，未重复归档。请下载暂存文件核对。';
          throw new Error(reason);
        }
        const attached = (await captions.json()).item;
        if (!attached?.srtFile || attached.id !== item.id) throw new Error('字幕未关联');
        item = attached;
      } catch {
        item = { ...item, srtFailed: true };
      }
    }
    try {
      if (!retry || !item.srtFailed) VoiceTrackCore.bus.emit('outputs:saved', item);
      const panel = document.querySelector('[data-panel="outputs"]');
      if (panel && !panel.hidden) load();
    } catch { /* Refresh failures do not change what was saved. */ }
    return { item, reason: item.srtFailed ? reason : '' };
  }

  async function saveOutput(payload) {
    if (!payload.audioBlob) return null;
    const take = { ...payload, archiveKey: global.crypto?.randomUUID?.() };
    const { item, reason } = await archive(take, false);
    if (reason) await keepOutput({ ...take, outputId: item?.id }, reason);
    return item;
  }

  function fmtSize(bytes) {
    if (!bytes) return '0 KB';
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
    return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fmtDur(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function bindOrigin(editors) {
    const dialog = $('out-origin');
    const field = $('out-origin-text');
    const submit = $('out-origin-submit');
    const close = $('out-origin-close');
    const status = $('out-origin-status');
    let opening = false;
    close.onclick = () => dialog.close();
    dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
    return async function open({ id, renderId }, cue) {
      if (opening || dialog.open) return;
      opening = true;
      const base = '/api/v1/jobs/' + encodeURIComponent(id);
      const params = new URLSearchParams({ renderId });
      if (cue) {
        params.set('start', Math.round(cue.start * 1000));
        params.set('end', Math.round(cue.end * 1000));
      }
      try {
        const project = await VoiceTrackCore.api.json(base + '/project?' + params);
        const { chapter, editor, segmentIndex } = project;
        const segment = chapter.segments[segmentIndex];
        const role = chapter.roles.find(r => r.id === segment?.speakerId);
        const target = editors[editor.workspace];
        if (!role || !target || project.job.id !== id) throw Error('无法定位这段原稿。');
        if (target.busy()) throw Error('原稿所在的编辑器正在处理任务，请稍后再试。');
        if (target.dirty() && !await VoiceTrackCore.confirmDialog('编辑器里有未保存的修改，确定放弃修改并打开这份原稿？')) return;
        if ($('out-list').closest('[data-panel]').hidden || target.busy()) return;
        switchTab(editor.workspace);
        target.show(project, segmentIndex);
        $('out-origin-title').textContent = project.job.title + ' · 第 ' + (segmentIndex + 1) + ' 段';
        $('out-origin-label').textContent = role.name + ' · 原稿台词';
        field.value = segment.text;
        status.textContent = '沿用原角色和语气，重录成功后自动归档，原成品仍可播放和导出。';
        $('out-origin-form').onsubmit = async event => {
          event.preventDefault();
          if (submit.disabled) return;
          if (!field.value.trim()) return void (status.textContent = '请输入要重录的台词。');
          if (role.voiceId && !state.voices.some(v => v.saved && v.id === role.voiceId)) {
            status.textContent = '原音色缺失，请返回编辑器重新选择。';
            return;
          }
          submit.disabled = close.disabled = field.disabled = true;
          status.textContent = '正在提交重录…';
          try {
            const next = await VoiceTrackCore.api.json(base + '/retake', {
              method: 'POST', json: { renderId, segmentIndex, text: field.value }
            });
            dialog.close();
            target.show(next);
            toast('已提交第 ' + (segmentIndex + 1) + ' 段重录。');
          } catch (error) { status.textContent = error.message; }
          finally { submit.disabled = close.disabled = field.disabled = false; }
        };
        dialog.showModal();
        field.select();
      } catch (error) {
        toast(error.status === 404 ? '找不到原工程。此成品仍可播放和导出。' : error.message);
      } finally { opening = false; }
    };
  }

  function selectView(id) {
    if (id !== 'trim' && !$('out-trim').hidden) $('out-trim-toggle').click();
    $('out-player-box').dataset.view = id;
    for (const button of document.querySelectorAll('.out-edit-tools button')) {
      button.setAttribute('aria-pressed',String(button.id === (id === 'trim' ? 'out-trim-toggle' : 'out-' + id)));
    }
    if (id === 'mix') $('out-master').querySelector('details').open = true;
  }

  function describe(item) {
    $('out-playing-title').textContent = item.title;
    $('out-source').textContent = item.source;
    $('out-return').hidden = !item.projectRef;
    $('out-return').onclick = () => { $('out-player').pause(); openOrigin(item.projectRef); };
    $('out-audio-link').href = outputRoute(item.id) + '/audio?download=1';
    $('out-srt-link').href = outputRoute(item.id) + '/srt';
    $('out-srt-link').hidden = !item.srtFile;
    $('out-mix').hidden = item.format !== 'wav';
    const lines = [fmtTime(item.createdAt),fmtSize(item.bytes),item.voice,(item.tags || []).join(' · '),
      ...(item.voiceRefs || []).map(v=>[v.role,v.displayName,v.voiceId].filter(Boolean).join(' · ')),item.text];
    $('out-properties').replaceChildren(...lines.filter(Boolean).map(line=>VoiceTrackCore.el('p',{},line)));
  }

  function playItem(item) {
    if (playingId !== item.id) selectView(item.srtFile ? 'captions' : 'info');
    playingId = item.id;
    describe(item);
    $('out-master').hidden = item.format !== 'wav';
    $('out-mix').disabled = $('out-master').hidden;
    $('out-mix').title = $('out-master').hidden ? '母带精修仅支持 WAV 成品。' : '调整母带和背景音乐';
    player.open(outputRoute(item.id), Boolean(item.srtFile), item.format,
      item.projectRef ? cue => openOrigin(item.projectRef, cue) : null);
  }

  async function request(route, method = 'GET', payload) {
    const response = await fetch(route, {
      method,
      headers: payload === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload)
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || '成品操作失败。');
    return response;
  }

  async function update(item, patch) {
    const { item: updated } = await (await request(outputRoute(item.id), 'PATCH', patch)).json();
    cached.items = cached.items.map(old => old.id === updated.id ? updated : old);
    if (playingId === updated.id) describe(updated);
    render();
  }

  function showEdit(item) {
    editingItem = item;
    $('out-edit-title').value = item.title;
    $('out-edit-tags').value = item.tags.join('，');
    $('out-edit-status').textContent = '';
    VoiceTrackCore.modal.open($('out-edit'));
  }

  function syncSelection() {
    const button = $('out-zip');
    button.disabled = !selected.size || downloading;
    button.textContent = selected.size ? '下载所选 ZIP（' + selected.size + '）' : '下载所选 ZIP';
  }

  function syncPlayback() {
    const paused = $('out-player').paused;
    for (const row of $('out-list').children) {
      if (!row.dataset.id) continue;
      const active = row.dataset.id === playingId;
      row.classList.toggle('is-playing', active);
      const button = row.querySelector('.out-play-btn');
      const icon = active && !paused ? 'pause' : 'play';
      if (button.dataset.icon !== icon) {
        button.replaceChildren(VoiceTrackCore.icon(icon));
        button.dataset.icon = icon;
        VoiceTrackCore.labelIconButton(button, icon === 'pause' ? '暂停播放' : '播放成品');
      }
    }
  }

  async function downloadSelection() {
    const ids = [...selected];
    const items = ids.map(id => cached.items.find(item => item.id === id));
    downloading = true;
    syncSelection();
    try {
      let archive = await (await request('/local/outputs/zip', 'POST', { ids })).blob();
      if (items.some(item => item?.format === 'mp3')) {
        const bytes = await archive.arrayBuffer();
        const files = [];
        let size = 0;
        for (const entry of await BreezeAudio.zipEntries(bytes)) {
          let data = await BreezeAudio.readEntry(bytes, entry);
          let name = entry.name;
          if (/\.mp3$/i.test(name)) {
            const audio = await BreezeAudio.prepare(new Blob([data], { type: 'audio/mpeg' }));
            data = new Uint8Array(await audio.blob.arrayBuffer());
            name = name.replace(/\.mp3$/i, '.wav');
          }
          size += data.length;
          if (size > 120 * 1024 * 1024) throw new Error('转为 WAV 后超过 120 MiB，请分批下载。');
          files.push({ name, data });
        }
        archive = BreezeAudio.buildZip(files);
      }
      downloadBlob(archive, '声轨工坊-成品.zip');
    } catch (error) {
      toast(error.message);
    } finally {
      downloading = false;
      syncSelection();
    }
  }

  function render() {
    const listEl = $('out-list');
    const statsEl = $('out-stats');
    const filterEl = $('out-filter');
    const searchEl = $('out-search');
    if (!listEl) return;

    const words = (searchEl ? searchEl.value : '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const src = filterEl ? filterEl.value : '';
    const favorites = $('out-favorites').checked;
    const items = (cached.items || []).filter(item => {
      if (src && item.source !== src) return false;
      if (favorites && !item.favorite) return false;
      if (words.length) {
        const hay = [item.title, item.text, item.source, item.voice,
          ...(item.voiceRefs || []).flatMap(ref => [ref.role, ref.displayName, ref.voiceId, ref.voiceId && '#' + shortVoiceId(ref.voiceId)]), ...item.tags].join(' ').toLowerCase();
        if (!words.every(word => hay.includes(word))) return false;
      }
      return true;
    });

    if (statsEl) {
      const count = cached.indexedCount ?? cached.items.length;
      statsEl.textContent = '共 ' + count + ' 条成品 · ' + fmtSize(cached.totalBytes);
      if (count >= cached.maxItems) statsEl.textContent += ' · 成品库已满，新作品请先下载';
      if (cached.warning) statsEl.textContent += ' · ' + cached.warning;
    }

    const active = new Set(cached.items.map(item => item.id));
    for (const [id, row] of rowsById) if (!active.has(id)) { row.node.remove(); rowsById.delete(id); }
    if (!items.length) {
      const empty = emptyRow ||= document.createElement('div');
      empty.className = 'lib-empty';
      if (!cached.items.length && cached.warning) {
        empty.textContent = cached.warning;
        listEl.replaceChildren(empty);
        return;
      }
      empty.textContent = cached.items.length
        ? '没有符合筛选条件的成品。'
        : '还没有成品记录。你在「快速配音」「AI 导演」「英语听力工坊」等页面生成的音频都会自动归档到这里。';
      const action = VoiceTrackCore.el('button', { class: 'btn btn-sm', type: 'button', onclick: () => {
        if (!cached.items.length) { switchTab('design'); return; }
        $('out-search').value = $('out-filter').value = '';
        $('out-favorites').checked = false;
        render();
      } }, cached.items.length ? '清除筛选' : '开始快速配音');
      empty.append(action);
      listEl.replaceChildren(empty);
      return;
    }

    emptyRow?.remove();
    const nodes = new Set(items.map(item => item.id));
    for (const row of [...listEl.children]) if (!nodes.has(row.dataset.id)) row.remove();
    const target = listEl.children.length ? listEl : document.createDocumentFragment();
    let previous = null;
    for (const item of items) {
      const key = JSON.stringify(item);
      const cached = rowsById.get(item.id);
      const expected = previous ? previous.nextSibling : target.firstChild;
      if (cached?.key === key) {
        if (cached.node !== expected) target.insertBefore(cached.node, expected);
        previous = cached.node;
        continue;
      }
      const row = document.createElement('div');
      row.className = 'out-row' + (playingId === item.id ? ' is-playing' : '');
      row.dataset.id = item.id;
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected.has(item.id);
      checkbox.setAttribute('aria-label', '选择 ' + item.title);
      checkbox.onchange = () => {
        if (checkbox.checked && selected.size >= 30) {
          checkbox.checked = false;
          toast('每批最多选择 30 条成品。');
          return;
        }
        if (checkbox.checked) selected.add(item.id);
        else selected.delete(item.id);
        syncSelection();
      };

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn btn-sm out-play-btn' + (playingId === item.id ? ' btn-primary' : '');
      playBtn.textContent = '▶';
      VoiceTrackCore.labelIconButton(playBtn, '播放成品');
      playBtn.onclick = () => playItem(item);

      const main = document.createElement('div');
      main.className = 'out-main';
      const head = document.createElement('div');
      head.className = 'out-head';
      const title = document.createElement('strong');
      title.className = 'out-title';
      title.textContent = item.title;
      const badge = document.createElement('span');
      badge.className = 'out-badge';
      badge.textContent = item.source;
      const meta = document.createElement('span');
      meta.className = 'out-meta';
      const hasVoices = item.voiceRefs?.some(ref => ref.voiceId);
      meta.textContent = [hasVoices ? '' : item.voice, fmtDur(item.durationSec), fmtSize(item.bytes), fmtTime(item.createdAt)].filter(Boolean).join(' · ');
      const star = document.createElement('button');
      star.type = 'button';
      star.className = 'btn btn-sm btn-ghost';
      star.append(VoiceTrackCore.icon('star'));
      VoiceTrackCore.labelIconButton(star, item.favorite ? '取消星标' : '添加星标');
      star.setAttribute('aria-pressed', String(item.favorite));
      star.onclick = () => update(item, { favorite: !item.favorite }).catch(error => toast(error.message));
      head.append(star, title, badge, meta);

      main.appendChild(head);
      if (hasVoices) {
        const details = document.createElement('details');
        details.className = 'out-voices';
        const summary = document.createElement('summary');
        summary.textContent = '生成时的音色 · ' + item.voiceRefs.slice(0, 2).map(ref =>
          [ref.role && ref.role + ' ·', ref.displayName, ref.voiceId && '#' + shortVoiceId(ref.voiceId)].filter(Boolean).join(' ')
        ).join(' / ') + (item.voiceRefs.length > 2 ? ' 等 ' + item.voiceRefs.length + ' 个角色' : '');
        details.append(summary);
        for (const ref of item.voiceRefs) {
          const line = document.createElement('div');
          line.textContent = [ref.role, ref.displayName, ref.voiceId].filter(Boolean).join(' · ');
          details.append(line);
        }
        main.append(details);
      }
      if (item.tags.length) {
        const tags = document.createElement('div');
        tags.className = 'out-meta';
        tags.textContent = item.tags.join(' · ');
        main.append(tags);
      }
      if (item.text) {
        const snippet = document.createElement('div');
        snippet.className = 'out-snippet';
        snippet.textContent = item.text;
        main.appendChild(snippet);
      }

      const actions = document.createElement('div');
      actions.className = 'out-actions';
      if (item.projectRef) {
        const back = VoiceTrackCore.el('button', { type: 'button', class: 'btn btn-sm out-origin' }, '回到原稿');
        back.onclick = () => openOrigin(item.projectRef);
        actions.append(back);
      }

      const dlAudio = document.createElement('a');
      dlAudio.className = 'btn btn-sm btn-ghost';
      dlAudio.textContent = item.format === 'mp3' ? 'MP3' : 'WAV';
      dlAudio.href = '/local/outputs/' + encodeURIComponent(item.id) + '/audio?download=1';
      actions.appendChild(dlAudio);

      if (item.srtFile) {
        const dlSrt = document.createElement('a');
        dlSrt.className = 'btn btn-sm btn-ghost';
        dlSrt.textContent = 'SRT';
        dlSrt.href = '/local/outputs/' + encodeURIComponent(item.id) + '/srt';
        actions.appendChild(dlSrt);
      }

      const route = outputRoute(item.id);
      async function send(page) {
        if (item.bytes > 128 * 1048576) throw Error('请先裁剪到 128 MiB 以内。');
        const body = await (await VoiceTrackCore.api(route + '/audio')).blob();
        const files = [new File([body], item.title + '.' + item.format, { type: body.type })];
        if (page !== 'convert' && item.srtFile) files.push(new File([await (await VoiceTrackCore.api(route + '/srt')).blob()], 'chapter.srt'));
        await VoiceTrackCore.handoff.send(page, files);
      }
      actions.append(VoiceTrackCore.subtitleMenu(item.srtFile ? () => VoiceTrackCore.api(route + '/srt').then(r => r.text()) : null,
        item.title, [['save', '保存到导出目录', async () => {
          const media = await VoiceTrackCore.api(route + '/audio');
          await VoiceTrackCore.quickSave(await media.blob(), item.title + '.' + item.format);
        }], ['mix', '送入场景混音台', () => send('plugin:soundscape-mixer')],
          ['convert', '送入变声转换', () => send('convert')]]));
      const renBtn = document.createElement('button');
      renBtn.type = 'button';
      renBtn.className = 'btn btn-sm btn-ghost';
      renBtn.textContent = '标题与标签';
      renBtn.onclick = () => showEdit(item);
      actions.appendChild(renBtn);

      const reveal = document.createElement('button');
      reveal.type = 'button';
      reveal.className = 'btn btn-sm btn-ghost';
      reveal.append(VoiceTrackCore.icon('folder'));
      reveal.title = '在资源管理器中定位';
      reveal.setAttribute('aria-label', reveal.title);
      reveal.onclick = () => request(outputRoute(item.id) + '/reveal', 'POST').catch(error => toast(error.message));
      actions.appendChild(reveal);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-sm btn-ghost';
      delBtn.append(VoiceTrackCore.icon('trash'));
      VoiceTrackCore.labelIconButton(delBtn, '删除成品');
      delBtn.onclick = async () => {
        if (!await VoiceTrackCore.confirmDialog({ message: '删除成品「' + item.title + '」及其音频和字幕？', danger: true })) return;
        try {
          await request(outputRoute(item.id), 'DELETE');
          selected.delete(item.id);
          if (playingId === item.id) {
            playingId = '';
            player.clear();
          }
          await load();
          toast('已删除成品');
        } catch (error) { toast(error.message); }
      };
      actions.appendChild(delBtn);

      const more = VoiceTrackCore.el('details',{class:'row-more'},
        VoiceTrackCore.el('summary',{'aria-label':'更多操作 ' + item.title,title:'更多操作'},'···'),actions);
      const cover = Studio.art(item.id,true);
      row.append(checkbox, cover, playBtn, main, more);
      row.onclick = event => {
        if (!event.target.closest('button,input,details,a,select')) playBtn.click();
      };
      if (cached?.node === expected && expected) expected.replaceWith(row);
      else { target.insertBefore(row, expected); cached?.node.remove(); }
      rowsById.set(item.id, { key, node: row });
      previous = row;
    }
    if (target !== listEl) listEl.append(target);
    syncPlayback();
  }

  let loadSequence = 0;
  async function load() {
    const sequence = ++loadSequence;
    try {
      const next = await (await request('/local/outputs')).json();
      if (sequence !== loadSequence) return;
      if (!Array.isArray(next?.items)) throw new Error('成品列表格式错误');
      cached = next;
      const active = new Set(cached.items.map(item => item.id));
      for (const id of selected) if (!active.has(id)) selected.delete(id);
      const filter = $('out-filter');
      const current = filter.value;
      const sources = [...new Set(cached.items.map(item => item.source))].sort();
      filter.replaceChildren(new Option('全部来源', ''), ...sources.map(source => new Option(source, source)));
      if (sources.includes(current)) filter.value = current;
      syncSelection();
      render();
      return true;
    } catch (error) {
      if (sequence !== loadSequence) return;
      $('out-stats').textContent = '成品库读取失败：' + error.message;
      return false;
    }
  }

  function bind(editors) {
    openOrigin = bindOrigin(editors);
    global.VoiceTrackPending?.restore();
    const audio = $('out-player');
    const host = $('out-master');
    const remaster = VoiceTrackMaster.bind(host);
    host.querySelector('summary').textContent = '母带 / 配乐精修';
    VoiceTrackCore.handoff.receive('outputs', async ({ id }) => {
      await load();
      const item = cached.items.find(entry => entry.id === id);
      if (!item) throw Error('该作品已不存在。');
      if (item.format !== 'wav') throw Error('母带精修仅支持 WAV 成品。');
      switchTab('outputs');
      playItem(item);
      selectView('mix');
      host.scrollIntoView({ block: 'nearest' });
    });
    const save = VoiceTrackCore.el('button', { type: 'button', class: 'btn btn-primary btn-sm' }, '母带另存为新成品');
    host.querySelector('details').append(save);
    save.onclick = async () => {
      if (!remaster.enabled()) return toast('请选择母带预设或背景音乐。');
      save.disabled = true;
      try {
        const { item } = await remaster.exportAudio('wav', { outputId: playingId });
        VoiceTrackCore.bus.emit('outputs:saved', item);
        await load();
        toast('已另存「' + item.title + '」，原成品未修改。');
      } catch (error) { toast(error.message); }
      finally { save.disabled = false; }
    };
    VoiceTrackCore.bus.on('page:changed', page => { if (page !== 'outputs') audio.pause(); });
    player = VoiceTrackOutputPlayer.bind({
      box: $('out-player-box'), audio, canvas: $('out-wave'), subtitles: $('out-subtitles'),
      status: $('out-wave-status'), rate: $('out-rate')
    });
    for (const event of ['play', 'pause', 'ended']) audio.addEventListener(event, syncPlayback);
    for (const id of ['captions','mix','info']) $('out-' + id).onclick = () => selectView(id);
    $('out-trim-toggle').addEventListener('click', () => selectView($('out-trim').hidden ? 'captions' : 'trim'));
    const toggle = Studio.glyph('play','播放',()=>audio.paused ? audio.play().catch(()=>toast('播放失败')) : audio.pause());
    toggle.classList.add('playing');
    for (const event of ['play','pause']) audio.addEventListener(event,()=>{
      toggle.replaceChildren(VoiceTrackCore.icon(audio.paused ? 'play' : 'pause'));
      VoiceTrackCore.labelIconButton(toggle,audio.paused ? '播放' : '暂停');
    });
    const skip = seconds => Studio.button(seconds > 0 ? '+3s' : '−3s',()=> {
      if (audio.duration) audio.currentTime = Math.min(audio.duration,Math.max(0,audio.currentTime + seconds));
    },'glyph');
    $('out-clock').before(skip(-3),toggle,skip(3));
    $('out-volume').oninput = e => { audio.volume = Number(e.target.value); };
    $('out-favorites').onchange = render;
    $('out-zip').onclick = downloadSelection;
    $('out-edit-cancel').onclick = () => VoiceTrackCore.modal.close($('out-edit'));
    $('out-edit-form').onsubmit = async event => {
      event.preventDefault();
      const submit = event.submitter;
      if (submit) submit.disabled = true;
      try {
        await update(editingItem, { title: $('out-edit-title').value, tags: $('out-edit-tags').value.split(/[,，\n]/) });
        VoiceTrackCore.modal.close($('out-edit'));
      } catch (error) {
        $('out-edit-status').textContent = error.message;
      } finally {
        if (submit) submit.disabled = false;
      }
    };
    const search = $('out-search');
    const filter = $('out-filter');
    const refreshBtn = $('out-refresh');
    const openDirBtn = $('out-open-dir');
    if (search) search.oninput = VoiceTrackCore.debounce(render);
    if (filter) filter.onchange = render;
    if (refreshBtn) refreshBtn.onclick = async () => {
      refreshBtn.disabled = true;
      try {
        const ok = await load();
        if (ok !== undefined) toast(ok ? '成品库已刷新' : $('out-stats').textContent);
      } finally { refreshBtn.disabled = false; }
    };
    if (openDirBtn) openDirBtn.onclick = () => VoiceTrackCore.api('/local/outputs-dir', { method: 'POST' })
      .catch(error => toast('打开成品文件夹失败：' + error.message));
  }

  global.VoiceTrackOutputs = { bind, load, save: saveOutput, retry: take => archive(take, true) };
})(window);
