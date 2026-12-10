'use strict';

function createVoicesUI({ $, state, toast, fmtSec, fmtSize, getSpeech }) {
  /* ---------------- 音色库 ---------------- */
  function loadVoices() {
    return fetch('/api/voices').then(function (r) { return r.json(); }).then(function (list) {
      state.voices = Array.isArray(list) ? list : [];
      renderVoices();
      VoiceTrackCore.bus.emit('voices:changed', state.voices);
      return state.voices;
    }).catch(function () { state.voices = []; renderVoices(); });
  }

  function voiceDisplayName(voice) {
    return voice?.metadata?.display_name || voice?.id || '';
  }

  var libPreviewAudio = null;
  var libPreviewUrl = null;
  var libPreviewAbort = null;

  function stopLibPreview() {
    if (libPreviewAbort) { try { libPreviewAbort.abort(); } catch (e) {} libPreviewAbort = null; }
    if (libPreviewAudio) { try { libPreviewAudio.pause(); } catch (e) {} libPreviewAudio = null; }
    if (libPreviewUrl) { VoiceTrackCore.blobRegistry.revoke(libPreviewUrl); libPreviewUrl = null; }
  }

  function previewLibraryVoice(v, btn) {
    if (getSpeech().busy()) { toast('已有合成任务正在运行，请稍后试听。'); return; }
    stopLibPreview();
    var orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = '生成中…';
    var ac = new AbortController();
    libPreviewAbort = ac;
    var sampleText = '你好，这是当前音色的试听效果。';
    fetch('/api/speech', {
      method: 'POST',
      body: getSpeech().buildSpeechForm(sampleText, '', v.id, null, ''),
      signal: ac.signal
    }).then(function (res) {
      return BreezeLongform.readPcm(res, BreezeLongform.sampleRate * 15, ac.signal);
    }).then(function (clip) {
      var blob = BreezeLongform.wav([{ chunks: clip.chunks, samples: clip.samples, start: 0 }], 0);
      libPreviewUrl = VoiceTrackCore.blobRegistry.create(blob, "voice-preview");
      libPreviewAudio = new Audio(libPreviewUrl);
      libPreviewAudio.onended = function () { stopLibPreview(); };
      return libPreviewAudio.play();
    }).catch(function (e) {
      if (e && e.name !== 'AbortError') toast('试听失败：' + String(e.message || e));
    }).finally(function () {
      btn.disabled = false;
      btn.textContent = orig;
      if (libPreviewAbort === ac) libPreviewAbort = null;
    });
  }

  function renderVoices() {
    var lib = state.voices.filter(function (v) { return v.saved; });
    $('libCount').textContent = String(lib.length);
    var list = $('libList');
    list.innerHTML = '';
    if (!lib.length) {
      var e = document.createElement('div');
      e.className = 'lib-empty';
      e.textContent = '还没有保存的音色。到「音色克隆」上传一段录音并保存。';
      list.appendChild(e);
    }
    lib.forEach(function (v) {
      var row = document.createElement('div');
      row.className = 'lib-row';
      var left = document.createElement('div');
      var id = document.createElement('div');
      id.className = 'lib-id';
      id.textContent = voiceDisplayName(v);
      if (!v.saved) { var c = document.createElement('span'); c.className = 'lib-cached'; c.textContent = '缓存'; id.appendChild(c); }
      left.appendChild(id);
      var d = document.createElement('div');
      d.className = 'lib-desc';
      d.textContent = v.description || (v.ref_text ? ('「' + String(v.ref_text).slice(0, 40) + '」') : '无描述');
      left.appendChild(d);
      row.appendChild(left);
      var len = document.createElement('div');
      len.className = 'lib-len';
      len.textContent = fmtSec(v.seconds || 0);
      row.appendChild(len);
      var actions = document.createElement('div');
      actions.className = 'lib-actions';
      var playBtn = document.createElement('button');
      playBtn.className = 'btn btn-sm';
      playBtn.type = 'button';
      playBtn.textContent = '试听';
      playBtn.onclick = function () { previewLibraryVoice(v, playBtn); };
      actions.appendChild(playBtn);
      var del = document.createElement('button');
      del.className = 'btn btn-sm btn-ghost';
      del.type = 'button';
      del.textContent = '移除';
      del.onclick = async function () {
        if (!await VoiceTrackCore.confirmDialog('从列表移除「' + voiceDisplayName(v) + '」？磁盘文件会保留。')) return;
        fetch('/api/voices/' + encodeURIComponent(v.id), { method: 'DELETE' }).then(loadVoices).then(function () { toast('已移除 ' + voiceDisplayName(v)); });
      };
      actions.appendChild(del);
      var purge = document.createElement('button');
      purge.className = 'btn btn-sm btn-ghost';
      purge.type = 'button';
      purge.textContent = '彻底删除';
      purge.onclick = async function () {
        if (!await VoiceTrackCore.confirmDialog('确定彻底删除「' + voiceDisplayName(v) + '」？将同时删除磁盘上的 .breeze 文件，无法恢复。')) return;
        fetch('/local/voices/' + encodeURIComponent(v.id), { method: 'DELETE' })
          .then(function (r) { return r.json(); })
          .then(function (res) {
            if (!res.ok) throw new Error(res.error || '删除失败');
            return loadVoices().then(function () { toast('已彻底删除 ' + voiceDisplayName(v)); });
          })
          .catch(function (err) { toast(String(err.message || err)); });
      };
      actions.appendChild(purge);
      row.appendChild(actions);
      list.appendChild(row);
    });

    var opts = state.voices.map(function (v) {
      return { id: v.id, t: voiceDisplayName(v) + '  ·  ' + fmtSec(v.seconds || 0) + (v.saved ? '' : '（缓存）') };
    });
    [['c-voice', opts], ['v-voice', opts]].forEach(function (pair) {
      var sel = $(pair[0]);
      var prev = sel.value;
      sel.innerHTML = '';
      if (!opts.length) {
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
      if (prev && opts.some(function (x) { return x.id === prev; })) sel.value = prev;
    });
    [['r-voice', '不使用（仅靠指令）'], ['b-voice', '使用模型默认音色']].forEach(function (pair) {
      var select = $(pair[0]);
      var previous = select.value;
      select.replaceChildren(new Option(pair[1], ''));
      opts.forEach(function (option) { select.add(new Option(option.t, option.id)); });
      if (opts.some(function (option) { return option.id === previous; })) select.value = previous;
    });
  }

  /* ---------------- 导入音色 ---------------- */
  var impQueue = [];
  var IMP_MAX_SECONDS = 30;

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
    var nm = document.createElement('div');
    nm.className = 'imp-row-name';
    nm.textContent = it.name;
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
    it.el = { row: row, meta: meta, state: st, text: txt };
    $('imp-list').appendChild(row);
    return it;
  }

  function impUpdate(it) {
    if (!it.el) return;
    var st = it.el.state, meta = it.el.meta;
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
    var it = { file: f, name: impStem(f.name), refText: '', status: 'reading' };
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
    var holder = { file: f, name: impStem(f.name), refText: '', status: 'reading' };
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
      holder.name = impStem(meta.name || holder.name);
      holder.refText = meta.ref_text || '';
      if (holder.el.text) holder.el.text.value = holder.refText;
      if (holder.el.row.firstChild.firstChild) holder.el.row.firstChild.firstChild.textContent = holder.name;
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
        fd.append('ref_audio', it.blob, (it.name || 'ref') + '.wav');
        fd.append('ref_text', it.refText || '');
        fd.append('name', it.name);
        return fetch('/api/voices', { method: 'POST', body: fd }).then(function (r) {
          if (!r.ok) return r.text().then(function (t) { throw new Error(t.slice(0, 160) || ('HTTP ' + r.status)); });
          return r.json().catch(function () { return {}; });
        }).then(function () {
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

  return { loadVoices, voiceDisplayName, impStem, bindImport, stopLibPreview };
}
