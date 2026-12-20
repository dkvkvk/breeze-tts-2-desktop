'use strict';

function shortVoiceId(id) {
  return id.length > 16 ? id.slice(-8) : id;
}

function labelVoices(voices) {
  const counts = new Map(), codes = new Map();
  for (const v of voices) {
    const name = v.metadata.display_name;
    counts.set(name, (counts.get(name) || 0) + 1);
    const code = shortVoiceId(v.id);
    codes.set(code, (codes.get(code) || 0) + 1);
  }
  for (const v of voices) {
    const name = v.metadata.display_name;
    const code = shortVoiceId(v.id);
    v.shortId = codes.get(code) > 1 ? v.id : code;
    v.label = counts.get(name) > 1 ? name + ' · #' + v.shortId : name;
  }
  return voices;
}

function restoreVoiceSelection(select, id) {
  if (id && !Array.from(select.options).some(o => o.value === id)) {
    const missing = new Option('音色缺失 · #' + shortVoiceId(id) + '（请重选）', id);
    missing.dataset.missing = 'true';
    missing.title = id;
    select.add(missing);
  }
  select.value = id || '';
}

function filterLibrary(voices, { query = '', tag = '', favorites = false }) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return voices.filter(v => {
    const m = v.library || {};
    if (!v.saved || (favorites && !m.favorite) || (tag && !m.tags?.includes(tag))) return false;
    const haystack = [v.id, v.shortId && '#' + v.shortId, v.description, v.metadata?.display_name, m.note, ...(m.tags || [])].join(' ').toLowerCase();
    return terms.every(term => haystack.includes(term));
  }).sort((a, b) => Number(Boolean(b.library?.favorite)) - Number(Boolean(a.library?.favorite)));
}

function createPreviewCache(limit = 24, dispose = () => {}) {
  const items = new Map();
  function remove(key) {
    if (!items.has(key)) return;
    dispose(items.get(key));
    items.delete(key);
  }
  return {
    get(key) {
      const value = items.get(key);
      if (value) { items.delete(key); items.set(key, value); }
      return value;
    },
    set(key, value) {
      remove(key);
      items.set(key, value);
      if (items.size > limit) remove(items.keys().next().value);
    },
    clear() { for (const key of items.keys()) remove(key); }
  };
}
if (typeof module === 'object') module.exports = { labelVoices, shortVoiceId, filterLibrary, createPreviewCache };

function createVoicesUI({ $, state, toast, fmtSec, fmtSize, getSpeech }) {
  const { api, el, bus, blobRegistry } = VoiceTrackCore;
  const route = id => '/local/voices-meta/' + encodeURIComponent(id);
  const memory = createPreviewCache(24, item => blobRegistry.revoke(item.url));
  const cacheName = 'voice-preview-24k-v1';
  let generation = 0, libraryLoad = 0, tag = '', libPreviewAudio, libPreviewAbort;
  async function invalidate() {
    generation++;
    stopLibPreview();
    memory.clear();
    await window.caches?.delete(cacheName).catch(() => {});
  }
  bus.on('lexicon:changed', invalidate);
  bus.on('models:changed', invalidate);

  async function keepReference(id, blob) {
    await invalidate();
    try { await api.json(route(id) + '/reference', { method: 'PUT', body: blob }); }
    catch (error) { toast('音色已保存，参考原声未保存：' + error.message); }
  }

  async function loadVoices({ notify = false } = {}) {
    const request = ++libraryLoad;
    let list, meta;
    try {
      [list, meta] = await Promise.all([api.json('/api/voices'), api.json('/local/voices-meta')]);
      if (!Array.isArray(list) || !meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('音色列表格式错误');
    } catch (error) {
      if (request === libraryLoad && (notify || document.querySelector('.main')?.dataset.page === 'library')) {
        toast('音色库刷新失败：' + error.message);
      }
      return state.voices;
    }
    if (request !== libraryLoad) return state.voices;
    state.voices = labelVoices(list.map(v => {
      const library = Object.hasOwn(meta, v.id) ? meta[v.id] : {};
      return { ...v, library, metadata: { ...v.metadata, display_name: library.displayName || v.metadata?.display_name || v.id } };
    }));
    renderVoices();
    bus.emit('voices:changed', state.voices);
    if (notify) toast('音色库已刷新');
    return state.voices;
  }

  const voiceDisplayName = v => v?.label || v?.metadata?.display_name || v?.id || '';

  function stopLibPreview() {
    libPreviewAbort?.abort();
    libPreviewAbort = null;
    libPreviewAudio?.pause();
    libPreviewAudio = null;
    $('lib-player').replaceChildren();
  }

  function play(audio, voice) {
    libPreviewAudio = audio;
    if (audio instanceof Node) {
      audio.controls = true;
      $('lib-player').replaceChildren(Studio.art(voice.id), el('strong',{},voiceDisplayName(voice)),audio);
    }
    audio.currentTime = 0;
    audio.play().catch(() => { if (libPreviewAudio === audio) toast('音频无法播放，请刷新音色库。'); });
  }

  async function previewLibraryVoice(v, btn) {
    stopLibPreview();
    const sample = $('lib-sample').value.trim() || '你好，这是当前音色的试听效果。';
    const key = JSON.stringify([v.id, sample]);
    const hit = memory.get(key);
    if (hit) return play(hit.audio, v);
    const ac = libPreviewAbort = new AbortController();
    const epoch = generation;
    btn.disabled = true;
    btn.textContent = '准备中…';
    try {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
      const path = '/voice-preview/' + Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
      const cache = await window.caches?.open(cacheName).catch(() => null);
      const response = await cache?.match(path).catch(() => null);
      ac.signal.throwIfAborted();
      let blob;
      if (response) blob = await response.blob();
      else {
        if (getSpeech().busy()) return toast('已有合成任务，请稍后试听。');
        btn.textContent = '合成中…';
        const res = await api('/api/speech', {
          method: 'POST', body: getSpeech().buildSpeechForm(sample, '', v.id, null, ''), signal: ac.signal
        });
        const clip = await BreezeLongform.readPcm(res, BreezeLongform.sampleRate * 30, ac.signal);
        blob = BreezeLongform.wav([{ ...clip, start: 0 }], 0);
        if (cache && epoch === generation) cache.put(path, new Response(blob)).then(async () => {
          const keys = await cache.keys();
          for (const old of keys.slice(0, -24)) await cache.delete(old);
        }).catch(() => {});
      }
      ac.signal.throwIfAborted();
      const url = blobRegistry.create(blob, 'voice-preview');
      const audio = new Audio(url);
      memory.set(key, { url, audio });
      play(audio, v);
    } catch (error) {
      if (!ac.signal.aborted) toast('试听失败：' + error.message);
    } finally {
      if (libPreviewAbort === ac) libPreviewAbort = null;
      if (btn.id === 'voice-trial') {
        btn.disabled = !selectedVoice;
        btn.replaceChildren(VoiceTrackCore.icon('play'), '生成试读');
      } else {
        btn.disabled = false;
        btn.textContent = '试听合成';
      }
    }
  }

  async function patchVoice(v, json) {
    await api.json(route(v.id), { method: 'PATCH', json });
    await loadVoices();
  }
  function edit(v) {
    const m = v.library;
    const name = el('input', { value: v.metadata.display_name, maxlength: 80, required: true });
    const tags = el('input', { value: (m.tags || []).join('，'), placeholder: '女声，旁白，英语' });
    const note = el('textarea', { maxlength: 500, rows: 3 }, m.note || '');
    const save = el('button', { class: 'btn btn-primary', type: 'submit' }, '保存');
    const form = el('form', {}, el('h2', {}, '编辑音色资料'),
      el('label', { class: 'field' }, '显示名', name),
      el('label', { class: 'field' }, '标签 · 以逗号分隔，最多 12 个', tags),
      el('label', { class: 'field' }, '用途备注', note),
      el('footer', {}, el('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, '取消'), save));
    const dialog = el('dialog', { class: 'panel core-dialog', 'aria-label': '编辑音色资料' }, form);
    document.body.append(dialog);
    VoiceTrackCore.modal.open(dialog, () => dialog.remove());
    form.onsubmit = async event => {
      event.preventDefault();
      save.disabled = true;
      try {
        await patchVoice(v, { displayName: name.value.trim(), tags: tags.value.split(/[,，]/).map(t => t.trim()).filter(Boolean), note: note.value });
        dialog.close();
      } catch (error) { save.disabled = false; toast(error.message); }
    };
  }

  let selectedVoice, libraryMode = 'lib-all';
  function remember(id) {
    if (id) Studio.save('recent', [id,...Studio.pref('recent',[]).filter(key => key !== id)].slice(0,32));
  }

  function showVoice(v, row, actions) {
    if (v?.id !== selectedVoice) stopLibPreview();
    selectedVoice = v?.id;
    $('libList').querySelector('.selected')?.classList.remove('selected');
    row?.classList.add('selected');
    const head = $('voice-preview'), more = $('voice-actions');
    head.replaceChildren();
    more.replaceChildren();
    const use = $('voice-use'), trial = $('voice-trial');
    use.disabled = trial.disabled = !v;
    if (!v) {
      head.textContent = '选择音色后可试听或用于配音。';
      use.onclick = trial.onclick = null;
      return;
    }
    const { ref, remove, purge } = actions;
    head.append(Studio.art(v.id),el('h3',{},voiceDisplayName(v)),el('p',{},'#' + v.shortId + ' · ' + fmtSec(v.seconds || 0)),
      el('p',{},v.description || v.ref_text || v.library.note || '暂无描述'),
      Studio.button(ref.disabled ? '无原声' : '试听原声',() => ref.click()));
    head.lastChild.disabled = ref.disabled;
    head.lastChild.title = ref.title;
    more.append(Studio.button('编辑',()=>edit(v)), Studio.button('移除',()=>remove.click()),
      Studio.button('彻底删除',()=>purge.click(),'btn btn-sm btn-danger'));
    trial.onclick = () => { remember(v.id); previewLibraryVoice(v,trial); };
    use.onclick = () => {
      const select = $('r-voice');
      if (![...select.options].some(opt => opt.value === v.id)) return toast('请刷新音色库后重试。');
      select.value = v.id; select.dispatchEvent(new Event('change')); switchTab('direct');
      $('r-text').focus();
    };
  }

  function renderVoices() {
    const tags = [...new Set(state.voices.flatMap(v => v.saved ? v.library.tags || [] : []))];
    if (!tags.includes(tag)) tag = '';
    $('lib-tags').replaceChildren(...(tags.length ? ['', ...tags] : []).map(t => el('button', {
      type: 'button', class: 'btn btn-sm' + (t === tag ? ' btn-primary' : ''), 'aria-pressed': String(t === tag),
      onclick: () => { tag = t; renderVoices(); }
    }, t || '全部标签')));
    let lib = filterLibrary(state.voices, { query: $('lib-search').value, favorites: libraryMode === 'lib-fav', tag });
    if (libraryMode === 'lib-recent') {
      const ids = Studio.pref('recent',[]);
      lib = lib.filter(v => ids.includes(v.id)).sort((a,b)=>ids.indexOf(a.id)-ids.indexOf(b.id));
    }
    for (const button of $('voice-modes').children) button.setAttribute('aria-pressed', String(button.id === libraryMode));
    $('libCount').textContent = String(lib.length);
    var list = $('libList');
    list.innerHTML = '';
    if (!lib.length) {
      var e = document.createElement('div');
      e.className = 'lib-empty';
      e.textContent = state.voices.some(v => v.saved) ? '没有匹配的音色，试试清除筛选。' :
        '还没有保存的音色。在「快速配音 → 录音克隆」上传或录制一段音频并保存。';
      list.appendChild(e);
      showVoice(null);
    }
    const nextVoice = lib.some(v => v.id === selectedVoice) ? selectedVoice : lib[0]?.id;
    lib.forEach(function (v) {
      var row = document.createElement('div');
      row.className = 'lib-row';
      var left = document.createElement('div');
      var id = document.createElement('div');
      id.className = 'lib-id';
      id.textContent = voiceDisplayName(v);
      if (!v.saved) { var c = document.createElement('span'); c.className = 'lib-cached'; c.textContent = '缓存'; id.appendChild(c); }
      id.title = v.id;
      left.appendChild(id);
      const imported = new Date(v.metadata.imported_at || '');
      const info = [];
      if (v.label === v.metadata.display_name) info.push('#' + v.shortId);
      if (Number.isFinite(imported.getTime())) info.push('导入于 ' + imported.toLocaleString('zh-CN', { hour12: false }));
      if (info.length) left.append(el('div', { class: 'lib-desc', title: v.id }, info.join(' · ')));
      var d = document.createElement('div');
      d.className = 'lib-desc';
      d.textContent = v.description || (v.ref_text ? ('「' + String(v.ref_text).slice(0, 40) + '」') : '无描述');
      left.appendChild(d);
      if (v.library.tags?.length) left.append(el('div', { class: 'lib-tags' }, v.library.tags.join(' · ')));
      if (v.library.note) left.append(el('div', { class: 'lib-desc' }, v.library.note));
      left.className = 'lib-info';
      row.append(Studio.art(v.id), left);
      var len = document.createElement('div');
      len.className = 'lib-len';
      len.textContent = fmtSec(v.seconds || 0);
      row.appendChild(len);
      var actions = document.createElement('div');
      actions.className = 'lib-actions';
      var playBtn = document.createElement('button');
      playBtn.className = 'btn btn-sm';
      playBtn.type = 'button';
      const fav = Boolean(v.library.favorite);
      const label = fav ? '取消收藏' : '收藏置顶';
      actions.append(el('button', { class: 'btn btn-sm' + (fav ? ' btn-primary' : ''), type: 'button',
        title: label, 'aria-label': label, 'aria-pressed': String(fav),
        onclick: () => patchVoice(v, { favorite: !fav }).catch(error => toast(error.message)) }, VoiceTrackCore.icon('star')));
      const ref = el('button', { class: 'btn btn-sm', type: 'button', disabled: !v.library.hasReference,
          title: v.library.hasReference ? '直接播放保存的参考录音' : '此音色仅有编码，没有参考录音',
          onclick: () => { stopLibPreview(); play(new Audio(route(v.id) + '/reference'), v); }
        }, v.library.hasReference ? '听原声' : '无原声');
      playBtn.textContent = '试听合成';
      playBtn.onclick = async function () {
        select();
        remember(v.id);
        const pending = previewLibraryVoice(v, playBtn);
        if (!playBtn.disabled) return pending;
        pick.disabled = true;
        pick.setAttribute('aria-busy', 'true');
        pick.replaceChildren(VoiceTrackCore.icon('refresh'));
        VoiceTrackCore.labelIconButton(pick, '正在准备试听 ' + voiceDisplayName(v));
        try { await pending; }
        finally {
          pick.disabled = false;
          pick.removeAttribute('aria-busy');
          pick.replaceChildren(VoiceTrackCore.icon('play'));
          VoiceTrackCore.labelIconButton(pick, '试听合成 ' + voiceDisplayName(v));
        }
      };
      var del = document.createElement('button');
      del.className = 'btn btn-sm btn-ghost';
      del.type = 'button';
      del.textContent = '移除';
      del.onclick = async function () {
        if (!await VoiceTrackCore.confirmDialog('从列表移除「' + voiceDisplayName(v) + '」？磁盘文件会保留。')) return;
        try {
          const response = await api('/api/voices/' + encodeURIComponent(v.id), { method: 'DELETE' });
          const result = await response.json().catch(() => null);
          if (result?.ok === false) throw new Error(result.error || '服务未移除该音色');
          await loadVoices();
          toast('已移除 ' + voiceDisplayName(v));
        } catch (error) { toast('移除失败：' + error.message); }
      };
      var purge = document.createElement('button');
      purge.className = 'btn btn-sm btn-ghost';
      purge.type = 'button';
      purge.textContent = '彻底删除';
      purge.onclick = async function () {
        if (!await VoiceTrackCore.confirmDialog('确定彻底删除「' + voiceDisplayName(v) + '」？将同时删除 .breeze 文件、原声和音色资料，无法恢复。')) return;
        fetch('/local/voices/' + encodeURIComponent(v.id), { method: 'DELETE' })
          .then(function (r) { return r.json(); })
          .then(function (res) {
            if (!res.ok) throw new Error(res.error || '删除失败');
            return invalidate().then(loadVoices).then(function () { toast('已彻底删除 ' + voiceDisplayName(v)); });
          })
          .catch(function (err) { toast(String(err.message || err)); });
      };
      function select() { showVoice(v, row, { ref, remove: del, purge }); }
      const pick = Studio.glyph('play','试听合成 ' + voiceDisplayName(v),()=>playBtn.click());
      const detail = Studio.button('···', select, 'glyph voice-more');
      const menu = el('div', { class: 'voice-menu', popover: 'auto', role: 'group',
        'aria-label': voiceDisplayName(v) + '的操作' },
        el('strong', {}, voiceDisplayName(v)),
        Studio.button('使用此音色', () => $('voice-use').click()), playBtn, ref,
        Studio.button('编辑音色资料', () => edit(v)), del, purge);
      VoiceTrackCore.labelIconButton(detail, '更多操作 ' + voiceDisplayName(v));
      detail.popoverTargetElement = menu;
      detail.setAttribute('aria-expanded', 'false');
      menu.onbeforetoggle = event => detail.setAttribute('aria-expanded', String(event.newState === 'open'));
      menu.addEventListener('click', event => {
        if (event.target.closest('button') && menu.matches(':popover-open')) menu.hidePopover();
      }, true);
      row.onclick = event => { if (!event.target.closest('button,.voice-menu')) select(); };
      row.append(pick, actions, detail, menu);
      list.appendChild(row);
      if (v.id === nextVoice) select();
    });

    var opts = state.voices.map(function (v) {
      return { id: v.id, t: voiceDisplayName(v) + '  ·  ' + fmtSec(v.seconds || 0) + (v.saved ? '' : '（缓存）') };
    });
    [['c-voice', opts], ['v-voice', opts]].forEach(function (pair) {
      var sel = $(pair[0]);
      var prev = sel.value;
      sel.innerHTML = '';
      if (!opts.length && !prev) {
        var o = document.createElement('option');
        o.value = ''; o.textContent = '（音色库为空）';
        sel.appendChild(o);
        return;
      }
      opts.forEach(function (o1) {
        var o = document.createElement('option');
        o.value = o1.id; o.textContent = o1.t;
        sel.appendChild(o);
      });
      if (prev) restoreVoiceSelection(sel, prev);
    });
    [['r-voice', '不使用（仅靠指令）'], ['b-voice', '使用模型默认音色']].forEach(function (pair) {
      var select = $(pair[0]);
      var previous = select.value;
      select.replaceChildren(new Option(pair[1], ''));
      opts.forEach(function (option) { select.add(new Option(option.t, option.id)); });
      restoreVoiceSelection(select, previous);
    });
  }

  /* ---------------- 导入音色 ---------------- */
  var impQueue = [];
  var IMP_MAX_SECONDS = 30;

  // A removed voice may still be referenced by projects or retained on disk.
  function appendVoiceIdentity(form, displayName) {
    const id = 'voice-' + crypto.randomUUID();
    form.set('name', id);
    form.set('metadata', JSON.stringify({ display_name: displayName, imported_at: new Date().toISOString() }));
    return id;
  }

  function importLabel(file) {
    return file.name.replace(/\.[^.]+$/, '').trim() || impStem(file.name);
  }

  function impStem(name) {
    var s = String(name || '').replace(/\.[^.]+$/, '');
    s = s.replace(/[^\w\-]+/g, '_').replace(/^_+|_+$/g, '');
    return s || ('voice_' + (impQueue.length + 1));
  }

  function impRow(it) {
    var row = document.createElement('div');
    row.className = 'imp-row';
    var head = document.createElement('div');
    head.className = 'imp-row-head';
    var nm = document.createElement('input');
    nm.type = 'text';
    nm.maxLength = 80;
    nm.setAttribute('aria-label', '导入音色名称');
    nm.oninput = () => { it.name = nm.value.trim(); };
    nm.className = 'imp-row-name';
    nm.value = it.name = it.name.slice(0, 80);
    nm.title = it.file ? it.file.name : it.name;
    var meta = document.createElement('div');
    meta.className = 'imp-row-meta';
    meta.textContent = '读取中…';
    head.appendChild(nm); head.appendChild(meta);

    var txt = document.createElement('input');
    txt.type = 'text';
    txt.placeholder = '参考文本（与录音逐字一致）';
    txt.value = it.refText || '';
    txt.oninput = function () { it.refText = txt.value; };

    var st = document.createElement('span');
    st.className = 'imp-state';
    st.textContent = '读取中';

    row.appendChild(head); row.appendChild(txt); row.appendChild(st);
    it.el = { name: nm, row: row, meta: meta, state: st, text: txt };
    $('imp-list').appendChild(row);
    return it;
  }

  function impUpdate(it) {
    if (!it.el) return;
    var st = it.el.state, meta = it.el.meta;
    it.el.name.disabled = it.status !== 'ready';
    if (it.status === 'reading') { st.className = 'imp-state'; st.textContent = '读取中'; meta.textContent = '解码中…'; return; }
    if (it.status === 'error') { st.className = 'imp-state err'; st.textContent = '失败'; meta.textContent = it.error || '无法解码'; return; }
    if (it.status === 'running') { st.className = 'imp-state'; st.textContent = '导入中'; return; }
    if (it.status === 'done') { st.className = 'imp-state ok'; st.textContent = '已导入'; return; }
    st.className = 'imp-state';
    st.textContent = '待导入';
    meta.textContent = it.seconds.toFixed(1) + ' 秒 · ' + fmtSize(it.blob.size) + (it.trimmed ? ' · 已截断到 ' + IMP_MAX_SECONDS + ' 秒' : '');
  }

  function impRefreshActions() {
    var live = impQueue.filter(function (it) { return it.status === 'ready' || it.status === 'error' || it.status === 'done'; });
    $('imp-actions').hidden = impQueue.length === 0;
    $('imp-go').disabled = !impQueue.some(function (it) { return it.status === 'ready'; });
    $('imp-clear').disabled = live.length === 0 && impQueue.length === 0;
  }

  function impAddFile(f) {
    var it = { file: f, name: importLabel(f), refText: '', status: 'reading' };
    impQueue.push(it);
    impRow(it); impUpdate(it); impRefreshActions();
    BreezeAudio.prepare(f, IMP_MAX_SECONDS).then(function (res) {
      it.blob = res.blob; it.seconds = res.seconds; it.trimmed = res.trimmed; it.status = 'ready';
      impUpdate(it); impRefreshActions();
    }).catch(function (e) {
      it.status = 'error'; it.error = '解码失败：' + String((e && e.message) || e);
      impUpdate(it); impRefreshActions();
    });
  }

  function impAddPack(f) {
    var holder = { file: f, name: importLabel(f), refText: '', status: 'reading' };
    impQueue.push(holder);
    impRow(holder); impUpdate(holder); impRefreshActions();
    holder.el.meta.textContent = '解析音色包…';
    f.arrayBuffer().then(function (buf) {
      return BreezeAudio.zipEntries(buf).then(function (entries) {
        var json = entries.filter(function (e) { return /(^|\/)voice\.json$/i.test(e.name); })[0];
        var audio = entries.filter(function (e) { return /\.(wav|mp3|m4a|flac|ogg)$/i.test(e.name); })[0];
        if (!audio) throw new Error('音色包里没有音频文件');
        var metaP = json ? BreezeAudio.readEntry(buf, json).then(function (u8) {
          try { return JSON.parse(new TextDecoder().decode(u8)); } catch (e) { return {}; }
        }) : Promise.resolve({});
        return metaP.then(function (meta) {
          return BreezeAudio.readEntry(buf, audio).then(function (u8) {
            var mime = /\.mp3$/i.test(audio.name) ? 'audio/mpeg' : (/\.(m4a)$/i.test(audio.name) ? 'audio/mp4' : 'audio/wav');
            return { meta: meta || {}, file: new File([u8], audio.name, { type: mime }) };
          });
        });
      });
    }).then(function (pack) {
      var meta = pack.meta || {};
      holder.file = pack.file;
      if (typeof meta.name === 'string' && meta.name.trim()) holder.name = meta.name.trim().slice(0, 80);
      if (typeof meta.description === 'string') holder.description = meta.description.trim();
      holder.refText = meta.ref_text || '';
      if (holder.el.text) holder.el.text.value = holder.refText;
      holder.el.name.value = holder.name;
      return BreezeAudio.prepare(pack.file, IMP_MAX_SECONDS);
    }).then(function (res) {
      holder.blob = res.blob; holder.seconds = res.seconds; holder.trimmed = res.trimmed; holder.status = 'ready';
      impUpdate(holder); impRefreshActions();
    }).catch(function (e) {
      holder.status = 'error'; holder.error = '音色包读取失败：' + String((e && e.message) || e);
      impUpdate(holder); impRefreshActions();
    });
  }

  function impFiles(fileList) {
    if ($('imp-box').hidden) $('lib-import').click();
    Array.prototype.slice.call(fileList).forEach(function (f) {
      if (/\.(btv|zip)$/i.test(f.name)) impAddPack(f);
      else impAddFile(f);
    });
  }

  function impClear() {
    impQueue = [];
    $('imp-list').innerHTML = '';
    $('imp-log').textContent = '';
    impRefreshActions();
  }

  function impRun() {
    var todo = impQueue.filter(function (it) { return it.status === 'ready'; });
    if (!todo.length) { toast('没有待导入的文件'); return; }
    const unnamed = todo.find(it => !it.name);
    if (unnamed) { toast('请填写音色名称。'); unnamed.el.name.focus(); return; }
    var missingText = todo.filter(function (it) { return !String(it.refText || '').trim(); });
    if (missingText.length) {
      toast('还有 ' + missingText.length + ' 个文件未填写参考文本，请先补全逐字稿。');
      if (missingText[0].el && missingText[0].el.text) missingText[0].el.text.focus();
      return;
    }
    $('imp-go').disabled = true;
    var ok = 0, fail = 0;
    var chain = Promise.resolve();
    todo.forEach(function (it) {
      chain = chain.then(function () {
        it.status = 'running'; impUpdate(it);
        var fd = new FormData();
        const id = appendVoiceIdentity(fd, it.name);
        fd.append('ref_audio', it.blob, id + '.wav');
        fd.append('ref_text', it.refText || '');
        if (it.description) fd.append('description', it.description.slice(0, 1000));
        return fetch('/api/voices', { method: 'POST', body: fd }).then(function (r) {
          if (!r.ok) return r.text().then(function (t) { throw new Error(t.slice(0, 160) || ('HTTP ' + r.status)); });
          return r.json().catch(function () { return {}; });
        }).then(saved => keepReference(saved?.id || id, it.blob)).then(function () {
          it.status = 'done'; ok++; impUpdate(it);
        }).catch(function (e) {
          it.status = 'error'; it.error = String((e && e.message) || e); fail++; impUpdate(it);
        });
      });
    });
    chain.then(function () {
      $('imp-log').textContent = '完成：成功 ' + ok + ' 个' + (fail ? ('，失败 ' + fail + ' 个') : '') + '。';
      impRefreshActions();
      return loadVoices();
    }).then(function () { toast(fail ? ('导入完成，' + fail + ' 个失败') : '音色导入完成'); });
  }

  function bindImport() {
    $('lib-search').oninput = VoiceTrackCore.debounce(renderVoices, 150);
    for (const button of $('voice-modes').children) button.onclick = () => {
      libraryMode = button.id;
      renderVoices();
    };
    for (const id of ['r-voice','b-voice','v-voice','c-voice']) $(id).addEventListener('change', e => remember(e.target.value));
    function layout(grid) {
      $('libList').classList.toggle('as-grid',grid);
      $('lib-lines').setAttribute('aria-pressed',String(!grid));
      $('lib-grid').setAttribute('aria-pressed',String(grid));
    }
    layout(Studio.pref('cards',false));
    for (const grid of [true,false]) $(grid?'lib-grid':'lib-lines').onclick = () => {
      Studio.save('cards',grid); layout(grid);
    };
    $('lib-import').onclick = () => {
      $('imp-box').hidden = !$('imp-box').hidden;
      $('lib-import').setAttribute('aria-expanded',String(!$('imp-box').hidden));
    };
    VoiceTrackMicrophone.bind($('lib-mic'), impAddFile);
    const clone = VoiceTrackMicrophone.bind($('clone-mic'), file => {
      const transfer = new DataTransfer();
      transfer.items.add(file);
      $('c-file').files = transfer.files;
      $('c-file').dispatchEvent(new Event('change'));
      $('c-reftext').focus();
    });
    $('c-src').querySelector('[data-mode="library"]').addEventListener('click', clone.cancel);
    var drop = $('imp-drop'), pick = $('imp-pick'), input = $('imp-file');
    pick.onclick = function (e) { e.preventDefault(); input.click(); };
    drop.onclick = function (e) { if (e.target !== pick) input.click(); };
    input.onchange = function () { if (input.files && input.files.length) impFiles(input.files); input.value = ''; };
    ['dragenter', 'dragover'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('drag'); });
    });
    drop.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) impFiles(e.dataTransfer.files);
    });
    $('imp-go').onclick = impRun;
    $('imp-clear').onclick = impClear;
    impRefreshActions();
  }

  return { appendVoiceIdentity, keepReference, impFiles, loadVoices, voiceDisplayName, impStem, bindImport, stopLibPreview };
}
