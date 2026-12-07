'use strict';
/* Breeze TTS 2 — 中文界面逻辑 */
var SR = 24000;
var $ = function (id) { return document.getElementById(id); };
var state = { voices: [], audioCtx: null, playHead: 0, abort: null, gain: null, nodes: [] };

function toast(msg, ms) {
  var t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._h);
  t._h = setTimeout(function () { t.hidden = true; }, ms || 2600);
}

function fmtSec(s) {
  if (!isFinite(s)) return '—';
  if (s < 60) return s.toFixed(2) + ' 秒';
  var m = Math.floor(s / 60);
  return m + ' 分 ' + (s - m * 60).toFixed(1) + ' 秒';
}
function fmtSize(b) {
  if (!b) return '0 MB';
  return (b / 1048576).toFixed(1) + ' MB';
}

/* ---------------- WAV ---------------- */
function wavBlob(parts, total) {
  var buf = new ArrayBuffer(44 + total * 2);
  var v = new DataView(buf);
  function str(off, s) { for (var i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); }
  str(0, 'RIFF'); v.setUint32(4, 36 + total * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SR, true); v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, total * 2, true);
  var off = 44;
  for (var p = 0; p < parts.length; p++) {
    var a = parts[p];
    for (var i = 0; i < a.length; i++) { v.setInt16(off, a[i], true); off += 2; }
  }
  return new Blob([buf], { type: 'audio/wav' });
}

/* ---------------- 播放 ---------------- */
function audioCtx() {
  if (!state.audioCtx) {
    var C = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new C({ sampleRate: SR });
  }
  if (state.audioCtx.state === 'suspended') state.audioCtx.resume();
  return state.audioCtx;
}

function resetPlayback() {
  state.nodes.forEach(function (n) { try { n.stop(); } catch (e) {} });
  state.nodes = [];
  state.playHead = 0;
  if (state.audioCtx) state.playHead = state.audioCtx.currentTime + 0.08;
}

function queuePCM(int16) {
  var ctx = audioCtx();
  if (!state.playHead) state.playHead = ctx.currentTime + 0.08;
  var f = new Float32Array(int16.length);
  var peak = 0;
  for (var i = 0; i < int16.length; i++) {
    var x = int16[i] / 32768;
    f[i] = x;
    if (Math.abs(x) > peak) peak = Math.abs(x);
  }
  var b = ctx.createBuffer(1, f.length, SR);
  b.copyToChannel(f, 0);
  var src = ctx.createBufferSource();
  src.buffer = b;
  if (!state.gain) { state.gain = ctx.createGain(); state.gain.connect(ctx.destination); }
  src.connect(state.gain);
  var at = Math.max(ctx.currentTime + 0.02, state.playHead);
  src.start(at);
  state.playHead = at + b.duration;
  state.nodes.push(src);
  src.onended = function () {
    var idx = state.nodes.indexOf(src);
    if (idx >= 0) state.nodes.splice(idx, 1);
  };
  return peak;
}

function makeWave(n) {
  var w = document.createElement('div');
  w.className = 'wave';
  for (var i = 0; i < n; i++) w.appendChild(document.createElement('i'));
  return w;
}
function pumpWave(waveEl, peak, idx) {
  var bars = waveEl.children;
  var h = Math.max(2, Math.min(40, peak * 120));
  bars[idx % bars.length].style.height = h.toFixed(0) + 'px';
  bars[idx % bars.length].className = 'is-live';
}

/* ---------------- 流式合成 ---------------- */
var PREBUFFER_SAMPLES = Math.round(SR * 0.75);

function streamSpeech(url, form, ui, onDone, opts) {
  if (state.abort) { toast('已有合成任务，完成或停止后再生成。'); return; }
  opts = opts || {};
  var parts = [];
  var total = 0;
  var carry = null;
  var pendingPlay = [];
  var pendingSamples = 0;
  var playbackStarted = false;
  var t0 = performance.now();
  var ttfa = 0;
  var bars = 0;
  var ac = new AbortController();
  state.abort = ac;
  resetPlayback();
  ui.stop.disabled = false;
  ui.go.disabled = true;
  setStatus('busy', '正在生成');

  function flushPrebuffer() {
    if (!pendingPlay.length) return;
    playbackStarted = true;
    for (var i = 0; i < pendingPlay.length; i++) {
      pumpWave(wave, queuePCM(pendingPlay[i]), bars++);
    }
    pendingPlay = [];
    pendingSamples = 0;
  }

  var card = document.createElement('div');
  card.className = 'card';
  var wave = makeWave(48);
  card.appendChild(wave);
  var meta = document.createElement('div');
  meta.className = 'meta';
  meta.innerHTML = '<span>已生成 <b data-k="sec">0.00</b> 秒</span><span>首音 <b data-k="ttfa">—</b></span><span>状态 <b data-k="st">合成中</b></span>';
  card.appendChild(meta);
  var player = document.createElement('audio');
  player.controls = true;
  player.hidden = true;
  card.appendChild(player);
  var dl = document.createElement('button');
  dl.type = 'button';
  dl.className = 'btn btn-sm';
  dl.textContent = '下载 WAV';
  dl.hidden = true;
  var saveVoiceBtn = document.createElement('button');
  saveVoiceBtn.type = 'button';
  saveVoiceBtn.className = 'btn btn-sm btn-ghost';
  saveVoiceBtn.textContent = '存为音色';
  saveVoiceBtn.hidden = true;
  var row = document.createElement('div');
  row.className = 'btn-row';
  row.appendChild(dl);
  if (opts.saveText) row.appendChild(saveVoiceBtn);
  card.appendChild(row);

  var saveForm = document.createElement('form');
  saveForm.className = 'save-voice-inline';
  saveForm.hidden = true;
  var saveName = document.createElement('input');
  saveName.type = 'text';
  saveName.maxLength = 32;
  saveName.placeholder = '输入音色名称（如 narrator_en）';
  var saveGo = document.createElement('button');
  saveGo.type = 'submit';
  saveGo.className = 'btn btn-sm btn-primary';
  saveGo.textContent = '确认保存';
  saveForm.appendChild(saveName);
  saveForm.appendChild(saveGo);
  card.appendChild(saveForm);

  if (ui.out._blobUrl) {
    URL.revokeObjectURL(ui.out._blobUrl);
    ui.out._blobUrl = null;
  }
  ui.out.innerHTML = '';
  ui.out.appendChild(card);

  var q = function (k) { return meta.querySelector('[data-k="' + k + '"]'); };
  var blobUrl = null;
  var finalBlob = null;
  dl.onclick = function () { if (blobUrl) { var a = document.createElement('a'); a.href = blobUrl; a.download = 'breeze-' + Date.now() + '.wav'; a.click(); } };
  saveVoiceBtn.onclick = function () {
    saveForm.hidden = !saveForm.hidden;
    if (!saveForm.hidden) saveName.focus();
  };
  saveForm.onsubmit = function (ev) {
    ev.preventDefault();
    if (!finalBlob) return;
    var displayName = saveName.value.trim();
    if (!displayName) { toast('请先填写音色名称'); saveName.focus(); return; }
    saveGo.disabled = true;
    var safeId = impStem(displayName);
    var fd = new FormData();
    fd.append('ref_audio', finalBlob, safeId + '.wav');
    fd.append('ref_text', String(opts.saveText || '').trim());
    fd.append('name', safeId + '-' + Math.random().toString(36).slice(2, 6));
    if (opts.saveDescription) fd.append('description', String(opts.saveDescription).slice(0, 1000));
    fd.append('metadata', JSON.stringify({ display_name: displayName }));
    fetch('/api/voices', { method: 'POST', body: fd })
      .then(function (r) { if (!r.ok) throw new Error('保存失败 HTTP ' + r.status); return r.json(); })
      .then(function () { return loadVoices(); })
      .then(function () {
        saveForm.hidden = true;
        saveVoiceBtn.disabled = true;
        saveVoiceBtn.textContent = '已存为音色';
        toast('已将此次声音保存为「' + displayName + '」，可在长文与章节配音中锁定复用。');
      })
      .catch(function (e) { toast(String((e && e.message) || e)); })
      .finally(function () { saveGo.disabled = false; });
  };

  fetch(url, { method: 'POST', body: form, signal: ac.signal })
    .then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) { throw new Error(res.status + ' ' + t); });
      }
      var reader = res.body.getReader();
      function pump() {
        return reader.read().then(function (r) {
          if (r.done) return null;
          var chunk = r.value;
          if (!ttfa) { ttfa = performance.now() - t0; q('ttfa').textContent = (ttfa / 1000).toFixed(2) + ' 秒'; }
          var bytes = chunk;
          if (carry) {
            var merged = new Uint8Array(carry.length + chunk.length);
            merged.set(carry, 0); merged.set(chunk, carry.length);
            bytes = merged; carry = null;
          }
          var usable = bytes.length - (bytes.length % 2);
          if (usable !== bytes.length) carry = bytes.slice(usable);
          if (!usable) return pump();
          var i16 = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + usable));
          parts.push(i16);
          total += i16.length;
          q('sec').textContent = (total / SR).toFixed(2);
          if (!playbackStarted) {
            pendingPlay.push(i16);
            pendingSamples += i16.length;
            if (pendingSamples >= PREBUFFER_SAMPLES) flushPrebuffer();
          } else {
            pumpWave(wave, queuePCM(i16), bars++);
          }
          return pump();
        });
      }
      return pump();
    })
    .then(function () {
      flushPrebuffer();
      q('st').textContent = '完成';
      var wall = (performance.now() - t0) / 1000;
      var audio = total / SR;
      var extra = document.createElement('span');
      extra.innerHTML = '音频 <b>' + fmtSec(audio) + '</b></span><span>耗时 <b>' + fmtSec(wall) + '</b></span><span>实时率 <b>' +
        (audio > 0 ? (wall / audio).toFixed(2) : '—') + '</b></span>';
      meta.insertAdjacentHTML('beforeend', extra.innerHTML);
      if (total > 0) {
        finalBlob = wavBlob(parts, total);
        blobUrl = URL.createObjectURL(finalBlob);
        ui.out._blobUrl = blobUrl;
        player.src = blobUrl;
        player.hidden = false;
        dl.hidden = false;
        if (opts.saveText) saveVoiceBtn.hidden = false;
        if (window.VoiceTrackOutputs) {
          var activeBtn = document.querySelector('.nav-item.is-on');
          var tabKey = activeBtn ? activeBtn.dataset.tab : '';
          var srcName = (PAGES[tabKey] && PAGES[tabKey][0]) || '核心合成';
          VoiceTrackOutputs.save({
            title: opts.archiveTitle || '',
            source: opts.archiveSource || srcName,
            voice: opts.archiveVoice || '',
            text: opts.saveText || '',
            durationSec: audio,
            format: 'wav',
            audioBlob: finalBlob
          });
        }
      }
      setStatus('ok', '就绪');
      ui.go.disabled = false;
      ui.stop.disabled = true;
      state.abort = null;
      if (onDone) onDone(total / SR);
    })
    .catch(function (e) {
      if (e.name === 'AbortError') { resetPlayback(); q('st').textContent = '已停止'; setStatus('ok', '就绪'); }
      else {
        q('st').textContent = '失败';
        var err = document.createElement('div');
        err.className = 'card err';
        err.innerHTML = '<div class="msg"></div>';
        err.querySelector('.msg').textContent = String(e.message || e);
        ui.out.appendChild(err);
        setStatus('ok', '就绪');
      }
      ui.go.disabled = false;
      ui.stop.disabled = true;
      state.abort = null;
    });
}

function stopStream() { if (state.abort) state.abort.abort(); }

/* ---------------- 状态 ---------------- */
function setStatus(kind, text) {
  var s = $('status');
  s.className = 'status ' + (kind === 'busy' ? 'busy' : (kind === 'err' ? 'err' : 'ok'));
  $('statusText').textContent = text;
}

/* ---------------- 音色库 ---------------- */
function loadVoices() {
  return fetch('/api/voices').then(function (r) { return r.json(); }).then(function (list) {
    state.voices = Array.isArray(list) ? list : [];
    renderVoices();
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
  if (libPreviewUrl) { URL.revokeObjectURL(libPreviewUrl); libPreviewUrl = null; }
}

function previewLibraryVoice(v, btn) {
  if (state.abort) { toast('已有合成任务正在运行，请稍后试听。'); return; }
  stopLibPreview();
  var orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '生成中…';
  var ac = new AbortController();
  libPreviewAbort = ac;
  var sampleText = '你好，这是当前音色的试听效果。';
  fetch('/api/speech', {
    method: 'POST',
    body: buildSpeechForm(sampleText, '', v.id, null, ''),
    signal: ac.signal
  }).then(function (res) {
    return BreezeLongform.readPcm(res, BreezeLongform.sampleRate * 15, ac.signal);
  }).then(function (clip) {
    var blob = BreezeLongform.wav([{ chunks: clip.chunks, samples: clip.samples, start: 0 }], 0);
    libPreviewUrl = URL.createObjectURL(blob);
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
    del.onclick = function () {
      if (!confirm('从列表移除「' + voiceDisplayName(v) + '」？磁盘文件会保留。')) return;
      fetch('/api/voices/' + encodeURIComponent(v.id), { method: 'DELETE' }).then(loadVoices).then(function () { toast('已移除 ' + voiceDisplayName(v)); });
    };
    actions.appendChild(del);
    var purge = document.createElement('button');
    purge.className = 'btn btn-sm btn-ghost';
    purge.type = 'button';
    purge.textContent = '彻底删除';
    purge.onclick = function () {
      if (!confirm('确定彻底删除「' + voiceDisplayName(v) + '」？将同时删除磁盘上的 .breeze 文件，无法恢复。')) return;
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

/* ---------------- 页面切换（5 个侧栏入口 + 合并子模式条） ---------------- */
var PAGES = {
  design: ['快速配音', '文字捏声、选音色表演与录音克隆统一入口，单句边算边听。'],
  clone: ['快速配音', '上传 6–15 秒获授权录音，即刻克隆人声并可存入音色库复用。'],
  direct: ['快速配音', '选择音色库中的声音，用自然语言精细指挥语气、语速与情绪。'],
  convert: ['变声转换', '保留原录音的说话节奏，只换掉说话的人。'],
  outputs: ['成品库', '自动保存所有页面与插件生成的音频和字幕，随时回听与导出。'],
  library: ['音色库', '管理已保存的音色，支持批量导入、一键试听与彻底删除。'],
  longform: ['整篇配音', '单音色长文自动分段、断点续跑，导出完整音频与对齐字幕。'],
  chapter: ['整篇配音', '多角色章节自动识别对白、分配音色与单句语气，支持分轨导出。']
};
var SUBTAB_GROUPS = [
  { navTab: 'chapter', tabs: [{ id: 'chapter', label: '多角色章节' }, { id: 'longform', label: '单音色长文' }] },
  { navTab: 'design', tabs: [{ id: 'design', label: '文字捏声' }, { id: 'direct', label: '选音色表演' }, { id: 'clone', label: '录音克隆' }] }
];
function findSubtabGroup(name) {
  for (var i = 0; i < SUBTAB_GROUPS.length; i++) {
    if (SUBTAB_GROUPS[i].tabs.some(function (t) { return t.id === name; })) return SUBTAB_GROUPS[i];
  }
  return null;
}
function renderSubtabs(group, activeName) {
  var bar = $('subtabs');
  if (!bar) return;
  if (!group) { bar.hidden = true; bar.replaceChildren(); return; }
  bar.replaceChildren();
  group.tabs.forEach(function (t) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'subtab-btn' + (t.id === activeName ? ' is-on' : '');
    btn.dataset.subtab = t.id;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', t.id === activeName ? 'true' : 'false');
    btn.textContent = t.label;
    btn.onclick = function () { switchTab(t.id); };
    bar.appendChild(btn);
  });
  bar.hidden = false;
}
function switchTab(name) {
  var group = findSubtabGroup(name);
  var activeNav = group ? group.navTab : name;
  Array.prototype.forEach.call(document.querySelectorAll('.nav-item'), function (b) {
    var active = b.dataset.tab === activeNav;
    b.classList.toggle('is-on', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (p) {
    p.hidden = p.dataset.panel !== name;
  });
  renderSubtabs(group, name);
  $('pageTitle').textContent = PAGES[name][0];
  $('pageDesc').textContent = PAGES[name][1];
  if (name === 'library') loadVoices();
  if (name === 'outputs' && window.VoiceTrackOutputs) VoiceTrackOutputs.load();
  if (name === 'chapter') refreshChapterHistory();
  if (name === 'clone' || name === 'convert') syncCloneMode();
}

/* ---------------- 表单读取 ---------------- */
function fileOf(input) { return input.files && input.files[0] ? input.files[0] : null; }

function buildSpeechForm(text, instruction, voiceId, refAudio, refText, opts) {
  var f = new FormData();
  f.append('text', text);
  if (instruction) f.append('instruction', instruction);
  if (voiceId) f.append('voice_id', voiceId);
  if (refAudio) { f.append('ref_audio', refAudio, refAudio.name); f.append('ref_text', refText || ''); }
  if (opts) {
    var cfg = Number(opts.cfgScale);
    if (isFinite(cfg) && cfg > 1) f.append('cfg_scale', cfg.toFixed(2));
    var seed = Number(opts.seed);
    if (Number.isInteger(seed) && seed >= 0) f.append('seed', String(seed));
    var temp = Number(opts.temperature);
    if (isFinite(temp) && temp > 0) f.append('temperature', temp.toFixed(2));
  }
  return f;
}

function readGenOpts(prefix) {
  return {
    cfgScale: Number($(prefix + '-cfg') ? $(prefix + '-cfg').value : 1),
    seed: Number($(prefix + '-seed') ? $(prefix + '-seed').value : 42),
    temperature: Number($(prefix + '-temp') ? $(prefix + '-temp').value : 0)
  };
}

function bindSeedRandom(prefix) {
  var btn = $(prefix + '-rand');
  var input = $(prefix + '-seed');
  if (!btn || !input) return;
  btn.onclick = function () {
    input.value = String(Math.floor(Math.random() * 999999) + 1);
  };
}

function bindVocalChips(containerId, textareaId, cfgId) {
  var box = $(containerId);
  var ta = $(textareaId);
  var cfg = $(cfgId);
  if (!box || !ta) return;
  Array.prototype.forEach.call(box.querySelectorAll('.chip[data-tag]'), function (btn) {
    btn.onclick = function () {
      var tag = btn.dataset.tag || '';
      var start = ta.selectionStart || 0;
      var end = ta.selectionEnd || 0;
      ta.value = ta.value.slice(0, start) + tag + ta.value.slice(end);
      ta.focus();
      ta.selectionStart = ta.selectionEnd = start + tag.length;
      if (cfg && Number(cfg.value) <= 1.0) {
        cfg.value = '2.2';
        toast('已插入标签，并将引导强度设为 2.2 以增强触发效果。');
      }
    };
  });
}

/* ---------------- 各页面绑定 ---------------- */
function ui(p) {
  return { go: $(p + '-go'), stop: $(p + '-stop'), out: $(p + '-out') };
}

function bindDesignPresets() {
  var endpoint = '/local/design-presets';
  var list = $('d-preset-list');
  var name = $('d-preset-name');
  var apply = $('d-preset-apply');
  var remove = $('d-preset-delete');
  var save = $('d-preset-save');
  var presets = [];
  var busy = false;

  function updateButtons() {
    list.disabled = busy || presets.length === 0;
    apply.disabled = remove.disabled = busy || !list.value;
    save.disabled = busy;
  }

  async function request(url, options, selected) {
    busy = true;
    updateButtons();
    try {
      var response = await fetch(url, options);
      var data = await response.json();
      if (!response.ok) throw new Error(data.error || '预设操作失败');
      presets = data;
      list.replaceChildren(new Option(presets.length ? '选择已保存的预设' : '暂无已保存预设', ''));
      presets.forEach(function (preset) { list.add(new Option(preset.name, preset.name)); });
      list.value = selected || '';
      return true;
    } catch (e) {
      toast('预设操作失败：' + e.message);
      return false;
    } finally {
      busy = false;
      updateButtons();
    }
  }

  list.onchange = updateButtons;
  apply.onclick = function () {
    var preset = presets.find(function (item) { return item.name === list.value; });
    if (!preset) return;
    $('d-inst').value = preset.instruction;
    toast('已套用「' + preset.name + '」');
  };
  remove.onclick = async function () {
    var selected = list.value;
    if (!selected || !confirm('删除预设「' + selected + '」？')) return;
    if (await request(endpoint + '?name=' + encodeURIComponent(selected), { method: 'DELETE' })) {
      toast('已删除预设「' + selected + '」');
    }
  };
  $('d-preset-form').onsubmit = async function (event) {
    event.preventDefault();
    if (busy) return;
    var presetName = name.value.trim();
    var instruction = $('d-inst').value.trim();
    if (!presetName || !instruction) { toast('请填写预设名称和音色描述'); return; }
    if (await request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: presetName, instruction: instruction })
    }, presetName)) {
      if (name.value.trim() === presetName) name.value = '';
      toast('已保存预设「' + presetName + '」');
    }
  };
  request(endpoint);
}

function bindDesign() {
  var u = ui('d');
  bindDesignPresets();
  bindSeedRandom('d');
  bindVocalChips('d-events', 'd-text', 'd-cfg');
  u.stop.onclick = stopStream;
  u.go.onclick = function () {
    var text = $('d-text').value.trim();
    if (!text) { toast('台词不能为空'); return; }
    var inst = $('d-inst').value.trim();
    streamSpeech('/api/speech', buildSpeechForm(text, inst, '', null, '', readGenOpts('d')), u, null, {
      saveText: text, saveDescription: inst
    });
  };
}

var cloneMode = 'library';
function syncCloneMode() {
  $('c-library').hidden = cloneMode !== 'library';
  $('c-upload').hidden = cloneMode !== 'upload';
  Array.prototype.forEach.call(document.querySelectorAll('#c-src .seg-item'), function (b) {
    b.classList.toggle('is-on', b.dataset.mode === cloneMode);
  });
}
function bindClone() {
  var u = ui('c');
  bindSeedRandom('c');
  u.stop.onclick = stopStream;
  Array.prototype.forEach.call(document.querySelectorAll('#c-src .seg-item'), function (b) {
    b.onclick = function () { cloneMode = b.dataset.mode; syncCloneMode(); };
  });
  function prepareUploadWav(file, maxSec) {
    return BreezeAudio.prepare(file, maxSec).then(function (res) {
      var base = String(file.name || 'audio').replace(/\.[^.]+$/, '') || 'audio';
      return new File([res.blob], base + '.wav', { type: 'audio/wav' });
    });
  }

  $('c-save').onclick = function () {
    var file = fileOf($('c-file'));
    var refText = $('c-reftext').value.trim();
    var name = $('c-name').value.trim();
    if (!file) { toast('请先选择参考音频'); return; }
    if (!refText) { toast('逐字稿必须填写'); return; }
    if (!name) { toast('请填写保存名'); return; }
    setStatus('busy', '正在转码并保存音色');
    prepareUploadWav(file, 30).then(function (wavFile) {
      var f = new FormData();
      f.append('ref_audio', wavFile, wavFile.name);
      f.append('ref_text', refText);
      f.append('name', name);
      if ($('c-desc').value.trim()) f.append('description', $('c-desc').value.trim());
      return fetch('/api/voices', { method: 'POST', body: f });
    })
      .then(function (r) { if (!r.ok) throw new Error('保存失败 ' + r.status); return r.json(); })
      .then(function () { toast('已保存 ' + name); return loadVoices(); })
      .then(function () { setStatus('ok', '就绪'); })
      .catch(function (e) { toast(String(e.message || e)); setStatus('ok', '就绪'); });
  };
  var exportBtv = $('c-export-btv');
  if (exportBtv) {
    exportBtv.onclick = function () {
      var file = fileOf($('c-file'));
      var refText = $('c-reftext').value.trim();
      var name = $('c-name').value.trim() || impStem(file ? file.name : 'voice');
      var desc = $('c-desc').value.trim();
      if (!file) { toast('请先选择参考音频'); return; }
      if (!refText) { toast('请先填写与录音一致的逐字稿'); return; }
      exportBtv.disabled = true;
      BreezeAudio.prepare(file, 30).then(function (res) {
        return res.blob.arrayBuffer();
      }).then(function (wavBuf) {
        var meta = JSON.stringify({ name: name, ref_text: refText, description: desc, audio: 'ref.wav' }, null, 2) + '\n';
        var zipBlob = BreezeAudio.buildZip([
          { name: 'voice.json', data: new TextEncoder().encode(meta) },
          { name: 'ref.wav', data: new Uint8Array(wavBuf) }
        ]);
        downloadBlob(zipBlob, name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') + '.btv');
        toast('已导出音色包 ' + name + '.btv');
      }).catch(function (e) {
        toast('导出失败：' + String((e && e.message) || e));
      }).finally(function () { exportBtv.disabled = false; });
    };
  }
  u.go.onclick = function () {
    var text = $('c-text').value.trim();
    if (!text) { toast('台词不能为空'); return; }
    var opts = readGenOpts('c');
    if (cloneMode === 'library') {
      var vid = $('c-voice').value;
      if (!vid) { toast('音色库为空，请改用上传录音'); return; }
      streamSpeech('/api/speech', buildSpeechForm(text, '', vid, null, '', opts), u);
    } else {
      var file = fileOf($('c-file'));
      var refText = $('c-reftext').value.trim();
      if (!file) { toast('请先选择参考音频'); return; }
      if (!refText) { toast('逐字稿必须填写'); return; }
      prepareUploadWav(file, 30).then(function (wavFile) {
        streamSpeech('/api/speech', buildSpeechForm(text, '', '', wavFile, refText, opts), u);
      }).catch(function (e) { toast('参考音频解码失败：' + String((e && e.message) || e)); });
    }
  };
}

function bindDirect() {
  var u = ui('r');
  bindSeedRandom('r');
  bindVocalChips('r-events', 'r-text', 'r-cfg');
  u.stop.onclick = stopStream;
  Array.prototype.forEach.call(document.querySelectorAll('#r-chips .chip'), function (c) {
    c.onclick = function () { $('r-inst').value = c.textContent; };
  });
  u.go.onclick = function () {
    var text = $('r-text').value.trim();
    if (!text) { toast('台词不能为空'); return; }
    var inst = $('r-inst').value.trim();
    var vid = $('r-voice').value;
    streamSpeech('/api/speech', buildSpeechForm(text, inst, vid, null, '', readGenOpts('r')), u, null, {
      saveText: vid ? '' : text, saveDescription: inst
    });
  };
}

function bindConvert() {
  var u = ui('v');
  u.stop.onclick = stopStream;
  u.go.onclick = function () {
    var file = fileOf($('v-file'));
    if (!file) { toast('请先选择源录音'); return; }
    var vid = $('v-voice').value;
    if (!vid) { toast('请选择目标音色'); return; }
    BreezeAudio.prepare(file, 120).then(function (res) {
      var base = String(file.name || 'source').replace(/\.[^.]+$/, '') || 'source';
      var wavFile = new File([res.blob], base + '.wav', { type: 'audio/wav' });
      var f = new FormData();
      f.append('source', wavFile, wavFile.name);
      f.append('voice_id', vid);
      if ($('v-text').value.trim()) f.append('text', $('v-text').value.trim());
      f.append('keep_acoustic', $('v-keep').value || '0');
      f.append('temperature', $('v-temp').value || '0.3');
      f.append('seed', $('v-seed').value || '42');
      streamSpeech('/api/convert', f, u);
    }).catch(function (e) { toast('源录音解码失败：' + String((e && e.message) || e)); });
  };
}

/* ---------------- 首次运行：下载模型 ---------------- */
var bootDlTimer = null;
var backendWatchTimer = null;

function renderBootActions(prefixText) {
  var hint = $('bootHint');
  hint.innerHTML = '';
  if (prefixText) {
    var msg = document.createElement('div');
    msg.className = 'boot-msg';
    msg.textContent = prefixText;
    hint.appendChild(msg);
  }
  var b = document.createElement('button');
  b.className = 'btn btn-primary boot-pick';
  b.textContent = '下载模型（2.54 GB）';
  b.onclick = function () { downloadFlow(false); };
  hint.appendChild(b);
  var b2 = document.createElement('button');
  b2.className = 'btn btn-sm boot-pick boot-alt';
  b2.textContent = '使用本地模型文件…';
  b2.onclick = function () {
    fetch('/local/pick-model', { method: 'POST' }).then(function () { boot(); });
  };
  hint.appendChild(b2);
}

function downloadFlow(attachOnly) {
  var bar = $('bootBar'), hint = $('bootHint'), txt = $('bootText');
  if (bootDlTimer) { clearInterval(bootDlTimer); bootDlTimer = null; }
  txt.textContent = '正在下载模型（约 2.54 GB）';
  hint.innerHTML = '';
  var info = document.createElement('div');
  info.className = 'boot-msg';
  info.textContent = '首次运行需要下载模型文件，可关闭窗口稍后继续（支持断点续传）。';
  var cancel = document.createElement('button');
  cancel.className = 'btn btn-sm btn-ghost';
  cancel.textContent = '取消下载';
  cancel.onclick = function () {
    cancel.disabled = true;
    if (bootDlTimer) { clearInterval(bootDlTimer); bootDlTimer = null; }
    fetch('/local/download-stop', { method: 'POST' }).catch(function () {}).then(function () {
      bar.style.width = '0%';
      $('bootText').textContent = '已取消下载';
      renderBootActions('已下载部分会保留，下次可继续续传。');
    });
  };
  hint.appendChild(info);
  hint.appendChild(cancel);

  function pollDownload() {
    fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
      var dl = s.download || {};
      var got = dl.bytes || s.downloadBytes || 0;
      var total = dl.total || s.modelTotal || 0;
      if (total > 0) {
        var pct = Math.min(100, got / total * 100);
        bar.style.width = pct.toFixed(1) + '%';
        var speed = dl.speed ? (dl.speed.toFixed(1) + ' MB/s') : (s.speedText || '');
        var mirror = dl.mirror ? (' · ' + dl.mirror) : '';
        info.textContent = fmtSize(got) + ' / ' + fmtSize(total) + '　' +
          pct.toFixed(1) + '%' + (speed ? ('　' + speed) : '') + mirror;
      }
      if (s.modelPresent) {
        if (bootDlTimer) { clearInterval(bootDlTimer); bootDlTimer = null; }
        boot();
        return;
      }
      var err = dl.error || s.error;
      if (!dl.running && !s.downloading && err) {
        if (bootDlTimer) { clearInterval(bootDlTimer); bootDlTimer = null; }
        txt.textContent = '下载失败';
        renderBootActions(err + '（已下载部分会保留，点击可续传）');
      }
    }).catch(function () {});
  }

  var startReq = attachOnly
    ? Promise.resolve({ ok: true })
    : fetch('/local/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      }).then(function (r) { return r.json(); });

  startReq.then(function (res) {
    if (!res || res.ok === false) {
      txt.textContent = '下载失败';
      renderBootActions((res && res.error) || '无法开始下载');
      return;
    }
    pollDownload();
    bootDlTimer = setInterval(pollDownload, 1000);
  }).catch(function (e) {
    txt.textContent = '下载失败';
    renderBootActions(String((e && e.message) || e));
  });
}

function updateSideMeta(s) {
  $('sideMeta').innerHTML = 'v' + (s.version || '?') + '<br>' + (s.backend || '') + (s.serverPort ? ('　端口 ' + s.serverPort) : '');
}

function ensureRestartButton() {
  var btn = $('side-restart');
  if (btn) return btn;
  btn = document.createElement('button');
  btn.id = 'side-restart';
  btn.type = 'button';
  btn.className = 'btn btn-sm side-restart';
  btn.textContent = '重启推理服务';
  btn.onclick = function () {
    btn.disabled = true;
    btn.textContent = '正在重启…';
    setStatus('busy', '正在重启');
    fetch('/local/restart', { method: 'POST' })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res && res.ok === false) {
          toast(res.error || '无法重启服务');
          btn.disabled = false;
          btn.textContent = '重启推理服务';
        }
      })
      .catch(function (e) {
        toast('重启失败：' + e.message);
        btn.disabled = false;
        btn.textContent = '重启推理服务';
      });
  };
  document.querySelector('.side-foot').appendChild(btn);
  return btn;
}

function startBackendWatch() {
  if (backendWatchTimer) return;
  backendWatchTimer = setInterval(function () {
    fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
      updateSideMeta(s);
      var btn = $('side-restart');
      if (s.crashed && !s.serverReady && !s.starting) {
        setStatus('err', '推理服务已退出');
        var restartBtn = ensureRestartButton();
        restartBtn.hidden = false;
        restartBtn.disabled = false;
        restartBtn.textContent = '重启推理服务';
      } else if (s.starting) {
        if (btn) btn.hidden = true;
        if (!state.abort) setStatus('busy', '正在加载模型');
      } else if (s.serverReady) {
        if (btn) btn.hidden = true;
        if (!state.abort && ($('status').classList.contains('err') ||
            $('statusText').textContent === '正在加载模型' ||
            $('statusText').textContent === '正在重启')) {
          setStatus('ok', '就绪');
          loadVoices();
        }
      }
    }).catch(function () {});
  }, 4000);
}

function boot() {
  fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
    updateSideMeta(s);
    if (!s.modelPresent) {
      if (s.downloading) {
        downloadFlow(true);
        return;
      }
      $('bootText').textContent = '尚未安装模型';
      if ($('bootHint').querySelector('.boot-pick')) return;
      renderBootActions('');
      return;
    }
    if (!s.serverReady) {
      if (s.crashed && !s.starting) {
        $('bootText').textContent = '推理服务未能启动';
        $('bootBar').style.width = '0%';
        var hint = $('bootHint');
        hint.innerHTML = '';
        var msg = document.createElement('div');
        msg.className = 'boot-msg';
        msg.textContent = s.message || ('推理进程意外退出' + (s.exitCode !== null && s.exitCode !== undefined ? ('（退出码 ' + s.exitCode + '）') : ''));
        var retry = document.createElement('button');
        retry.className = 'btn btn-primary btn-sm';
        retry.textContent = '重试启动';
        retry.onclick = function () {
          retry.disabled = true;
          fetch('/local/restart', { method: 'POST' }).then(function () { boot(); });
        };
        hint.appendChild(msg);
        hint.appendChild(retry);
        return;
      }
      $('bootText').textContent = s.starting ? '正在加载模型' : '正在启动推理服务';
      $('bootHint').textContent = s.message || '首次加载约需 10–20 秒。';
      $('bootBar').style.width = '55%';
      setTimeout(boot, 1200);
      return;
    }
    $('bootBar').style.width = '100%';
    $('boot').hidden = true;
    $('app').hidden = false;
    setStatus('ok', '就绪');
    loadVoices().then(function () { if (restoreLastLongform) restoreLastLongform(); });
    if (window.VoiceTrackPlugins) window.VoiceTrackPlugins.bootPlugins();
    startBackendWatch();
    maybeShowOnboard();
    scheduleAutoUpdateCheck();
    var h = (location.hash || '').replace('#', '');
    switchTab(Object.hasOwn(PAGES, h) ? h : 'chapter');
    if (h === 'api') $('api-open').click();
    if (h === 'model') $('model-open').click();
    if (h === 'help') $('help-open').click();
  }).catch(function (e) {
    $('bootText').textContent = '无法连接本地服务';
    $('bootHint').textContent = String(e.message || e);
  });
}

/* ---------------- 启动 ---------------- */
Array.prototype.forEach.call(document.querySelectorAll('.nav-item'), function (b) {
  b.onclick = function () { switchTab(b.dataset.tab); };
});
$('lib-refresh').onclick = function () { loadVoices().then(function () { toast('已刷新'); }); };
bindDesign(); bindClone(); bindDirect(); bindConvert();
const restoreLastLongform = bindLongform();
const refreshChapterHistory = bindChapter();
bindModel();
boot();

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

/* ---------------- 接口说明 ---------------- */
function apiBase() { return location.origin + '/api'; }

function apiSnippet(base) {
  return [
    'import urllib.request',
    '',
    'BASE = "' + base + '"',
    '',
    '# 1) 合成，返回 24kHz 单声道 PCM（audio/pcm，16-bit little-endian）',
    '#    POST BASE/audio/speech   multipart: text  + 可选 instruction / voice_id',
    'def tts(text, instruction="", voice_id=""):',
    '    b = "----x"',
    '    body = b""',
    '    for k, v in [("text", text), ("instruction", instruction), ("voice_id", voice_id)]:',
    '        if v:',
    '            body += ("--%s\\r\\nContent-Disposition: form-data; name=\\"%s\\"\\r\\n\\r\\n%s\\r\\n" % (b, k, v)).encode()',
    '    body += ("--%s--\\r\\n" % b).encode()',
    '    req = urllib.request.Request(BASE + "/audio/speech", data=body, method="POST")',
    '    req.add_header("Content-Type", "multipart/form-data; boundary=" + b)',
    '    return urllib.request.urlopen(req, timeout=300).read()   # 裸 PCM',
    '',
    '# 2) 注册音色   POST BASE/voices   ref_audio(wav) + ref_text + name',
    '# 3) 列出音色   GET  BASE/voices',
    '# 4) 删除音色   DELETE BASE/voices/<id>',
    '# 5) 变声转换   POST BASE/audio/convert   source(wav) + voice_id',
    '# 6) 健康检查   GET  BASE/health'
  ].join('\n');
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
  }
  return Promise.resolve(legacyCopy(text));
}

function legacyCopy(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch (e) { }
  document.body.removeChild(ta);
}

function bindApi() {
  var modal = $('api-modal');
  var base = apiBase();
  $('api-base').textContent = base;
  $('api-snippet').textContent = apiSnippet(base);
  $('api-open').onclick = function () { modal.hidden = false; };
  $('api-close').onclick = function () { modal.hidden = true; };
  modal.onclick = function (e) { if (e.target === modal) modal.hidden = true; };
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') modal.hidden = true; });
  $('api-copy-base').onclick = function () {
    copyText(base).then(function () { toast('已复制接口地址'); });
  };
  $('api-copy-all').onclick = function () {
    copyText(base + '\n\n' + apiSnippet(base)).then(function () { toast('已复制地址与示例'); });
  };
}

bindImport();
bindApi();
bindHelpAndUpdates();
if (window.VoiceTrackOutputs) window.VoiceTrackOutputs.bind();
if (window.VoiceTrackPlugins) window.VoiceTrackPlugins.bindPluginCenter();


/* ---------------- 模型：切换与下载 ---------------- */
var mdTimer = null;

function mdGb(bytes) { return (bytes / 1073741824).toFixed(2) + ' GB'; }

function mdRender(data) {
  var active = data.active || '';
  $('model-active').textContent = active ? active.split(/[\\/]/).pop() : '（未选择）';
  $('model-dir').textContent = '模型目录：' + (data.modelsDir || '') + '　·　放进去的 .gguf 会自动出现在下面';
  var devSel = $('model-device');
  if (devSel && data.device) devSel.value = data.device === 'cpu' ? 'cpu' : 'auto';

  var list = $('model-list');
  list.innerHTML = '';
  $('model-count').textContent = String((data.models || []).length);
  if (!(data.models || []).length) {
    var e = document.createElement('div');
    e.className = 'md-empty';
    e.textContent = '这个目录里还没有 .gguf 文件';
    list.appendChild(e);
  }
  (data.models || []).forEach(function (m) {
    var row = document.createElement('div');
    row.className = 'md-row' + (m.active ? ' is-on' : '');
    var main = document.createElement('div');
    main.className = 'md-row-main';
    var nm = document.createElement('div');
    nm.className = 'md-row-name';
    nm.textContent = m.file;
    var meta = document.createElement('div');
    meta.className = 'md-row-meta';
    meta.textContent = m.label + '　·　' + mdGb(m.bytes) + (m.known ? '' : '　·　本地文件');
    main.appendChild(nm); main.appendChild(meta);
    row.appendChild(main);
    var b = document.createElement('button');
    b.className = 'btn btn-sm' + (m.active ? ' is-disabled' : '');
    b.textContent = m.active ? '使用中' : '切换';
    if (!m.active) {
      b.onclick = function () {
        b.disabled = true; b.textContent = '切换中…';
        fetch('/local/model-use', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: m.path })
        }).then(function (r) { return r.json(); }).then(function (res) {
          if (!res.ok) { toast('切换失败：' + (res.error || '未知错误')); b.disabled = false; b.textContent = '切换'; return; }
          toast('已切换到 ' + m.file + '，服务重启中');
          $('bootText').textContent = '正在加载 ' + m.file;
          setTimeout(mdRefresh, 800);
          setTimeout(mdRefresh, 3000);
        }).catch(function (e) { toast('切换失败：' + e.message); b.disabled = false; b.textContent = '切换'; });
      };
    }
    row.appendChild(b);
    list.appendChild(row);
  });

  var cat = $('model-catalog');
  cat.innerHTML = '';
  (data.catalog || []).forEach(function (c) {
    var have = (data.models || []).some(function (m) { return m.file === c.file; });
    var row = document.createElement('div');
    row.className = 'md-row';
    var main = document.createElement('div');
    main.className = 'md-row-main';
    var nm = document.createElement('div');
    nm.className = 'md-row-name';
    nm.textContent = c.label;
    var meta = document.createElement('div');
    meta.className = 'md-row-meta';
    meta.textContent = mdGb(c.size) + '　·　' + c.note;
    main.appendChild(nm); main.appendChild(meta);
    row.appendChild(main);
    var b = document.createElement('button');
    b.className = 'btn btn-sm' + (have ? ' is-disabled' : '');
    b.textContent = have ? '已下载' : '下载';
    if (!have) {
      b.onclick = function () {
        b.disabled = true; b.textContent = '开始…';
        fetch('/local/download', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: c.id })
        }).then(function (r) { return r.json(); }).then(function (res) {
          if (!res.ok) { toast(res.error || '无法开始下载'); b.disabled = false; b.textContent = '下载'; return; }
          toast('开始下载 ' + c.label);
          mdPoll();
        });
      };
    }
    row.appendChild(b);
    cat.appendChild(row);
  });

  mdProgress(data.download || {});
}

function mdProgress(d) {
  var box = $('model-dl');
  if (!d.running && !d.error) { box.hidden = true; return; }
  box.hidden = false;
  $('model-dl-name').textContent = d.file || '';
  $('model-dl-mirror').textContent = d.mirror ? ('源：' + d.mirror + (d.fallbacks ? '（已切换 ' + d.fallbacks + ' 次）' : '')) : '';
  var pct = d.total ? Math.min(100, d.bytes / d.total * 100) : 0;
  $('model-dl-bar').style.width = pct.toFixed(1) + '%';
  $('model-dl-stat').textContent = d.error ? ('失败：' + d.error)
    : (mdGb(d.bytes) + ' / ' + mdGb(d.total) + '　' + pct.toFixed(1) + '%　' + (d.speed ? d.speed.toFixed(1) + ' MB/s' : ''));
  $('model-dl-stop').hidden = !d.running;
}

function mdRefresh() {
  return fetch('/local/models').then(function (r) { return r.json(); }).then(mdRender).catch(function () { });
}

function mdPoll() {
  if (mdTimer) clearInterval(mdTimer);
  mdTimer = setInterval(function () {
    fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
      mdProgress(s.download || {});
      if (!(s.download || {}).running) {
        clearInterval(mdTimer); mdTimer = null;
        mdRefresh();
        if (s.download && s.download.error) toast('下载失败：' + s.download.error);
        else if (s.download && s.download.file) toast('下载完成，已切换');
      }
    }).catch(function () { });
  }, 1000);
}

function bindModel() {
  $('model-open').onclick = function () {
    if (state.abort) { toast('请先停止合成再切换模型。'); return; }
    $('model-modal').hidden = false;
    mdRefresh().then(function () {
      fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
        if ((s.download || {}).running) mdPoll();
      });
    });
  };
  $('model-close').onclick = function () {
    $('model-modal').hidden = true;
    if (mdTimer) { clearInterval(mdTimer); mdTimer = null; }
  };
  $('model-dl-stop').onclick = function () {
    fetch('/local/download-stop', { method: 'POST' }).then(function () { toast('已取消下载'); mdRefresh(); });
  };
  var devSel = $('model-device');
  if (devSel) {
    devSel.onchange = function () {
      var device = devSel.value;
      devSel.disabled = true;
      fetch('/local/runtime-settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device: device })
      }).then(function (r) { return r.json(); }).then(function (res) {
        if (!res.ok) { toast('切换失败：' + (res.error || '未知错误')); mdRefresh(); return; }
        toast(res.restarted ? '推理设备已切换，服务重启中' : '推理设备设置已保存');
      }).catch(function (e) {
        toast('切换失败：' + e.message);
        mdRefresh();
      }).finally(function () { devSel.disabled = false; });
    };
  }
  $('model-modal').onclick = function (e) { if (e.target === $('model-modal')) $('model-close').click(); };
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !$('model-modal').hidden) $('model-close').click();
  });
}

/* ---------------- 使用帮助、新手引导与更新监测 ---------------- */
var ONBOARD_KEY = 'voicetrack.onboarded.v1';
var SKIP_UPDATE_KEY = 'voicetrack.skipUpdateVersion';
var latestUpdateInfo = null;
var autoUpdateScheduled = false;

function dismissOnboard() {
  var bar = $('onboard-bar');
  if (bar) bar.hidden = true;
  try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e) {}
}

function maybeShowOnboard() {
  var bar = $('onboard-bar');
  if (!bar) return;
  var seen = false;
  try { seen = localStorage.getItem(ONBOARD_KEY) === '1'; } catch (e) {}
  if (!seen) bar.hidden = false;
}

function fillDemoChapterSource() {
  var titleEl = $('chapter-title');
  var modeEl = $('chapter-mode');
  var sourceEl = $('chapter-source');
  if (!sourceEl) return false;
  titleEl.value = '雨夜码头（新手示例）';
  modeEl.value = 'novel';
  sourceEl.value = [
    '雨停之后，老码头只剩下一盏昏黄的灯。',
    '林夏追问道：“周明，末班渡船真的不会再来了吗？”',
    '周明叹道：“广播说今晚风浪太大，已经停航了。”',
    '“别慌，年轻人，进值班室喝杯热茶吧。”他笑着说。'
  ].join('\n\n');
  return true;
}

function loadDemoChapter() {
  dismissOnboard();
  $('help-modal').hidden = true;
  switchTab('chapter');
  var parseBtn = $('chapter-parse');
  if (!fillDemoChapterSource() || !parseBtn) return;
  parseBtn.click();
  toast('已载入示例章节：试试点击彩色下划线、按 Alt+N 跳到待确认对白，或展开角色栏点「一键配音色」。', 4500);
}

function openExternalRelease(url) {
  fetch('/local/open-release', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: url || '' })
  }).catch(function () {});
}

function applyUpdateState(info, manual) {
  latestUpdateInfo = info;
  var btn = $('update-check-btn');
  var hint = $('update-hint');
  var helpVer = $('help-version');
  var helpStatus = $('help-update-status');
  var helpOpen = $('help-update-open');
  var helpNotes = $('help-update-notes');

  if (helpVer && info && info.currentVersion) {
    helpVer.textContent = '当前版本：v' + info.currentVersion;
  }

  if (!info || !info.ok) {
    var errMsg = (info && info.error) || '检查更新失败，请检查网络连接。';
    if (manual) {
      if (hint) hint.textContent = '检查失败';
      if (helpStatus) helpStatus.textContent = errMsg;
      toast(errMsg);
    }
    return;
  }

  var skipped = '';
  try { skipped = localStorage.getItem(SKIP_UPDATE_KEY) || ''; } catch (e) {}

  if (info.hasUpdate) {
    if (helpStatus) helpStatus.textContent = '发现新版本 v' + info.latestVersion + '（当前 v' + info.currentVersion + '）。';
    if (helpOpen) helpOpen.hidden = false;
    if (helpNotes) {
      helpNotes.textContent = info.notes || '包含最新功能与修复，覆盖安装自动保留模型与音色。';
      helpNotes.hidden = false;
    }
    if (manual || skipped !== info.latestVersion) {
      if (btn) {
        btn.textContent = '发现新版 v' + info.latestVersion;
        btn.classList.add('has-update');
      }
      if (hint) hint.textContent = '点击查看更新说明';
    } else if (hint) {
      hint.textContent = '已忽略 v' + info.latestVersion;
    }
    if (manual) openUpdateModal(info);
  } else {
    if (btn) {
      btn.textContent = '检查更新';
      btn.classList.remove('has-update');
    }
    var checkedMsg = '已是最新版（v' + info.currentVersion + '）';
    if (hint) hint.textContent = checkedMsg;
    if (helpStatus) helpStatus.textContent = checkedMsg;
    if (helpOpen) helpOpen.hidden = true;
    if (helpNotes) helpNotes.hidden = true;
    if (manual) toast(checkedMsg);
  }
}

function openUpdateModal(info) {
  if (!info || !info.hasUpdate) return;
  $('upd-title').textContent = '发现新版本 v' + info.latestVersion;
  $('upd-ver').textContent = 'v' + info.currentVersion + '  →  v' + info.latestVersion;
  var notesWrap = $('upd-notes-wrap');
  var notesEl = $('upd-notes');
  if (info.notes) {
    notesEl.textContent = info.notes;
    notesWrap.hidden = false;
  } else {
    notesWrap.hidden = true;
  }
  $('update-modal').hidden = false;
}

function runUpdateCheck(manual) {
  var btn = $('update-check-btn');
  var helpBtn = $('help-update-check');
  var hint = $('update-hint');
  var helpStatus = $('help-update-status');
  if (manual) {
    if (btn) btn.disabled = true;
    if (helpBtn) helpBtn.disabled = true;
    if (hint) hint.textContent = '正在检查…';
    if (helpStatus) helpStatus.textContent = '正在连接 GitHub Releases 检查更新…';
  }
  return fetch('/local/update' + (manual ? '?force=1' : ''))
    .then(function (r) { return r.json(); })
    .then(function (info) { applyUpdateState(info, manual); })
    .catch(function (e) {
      applyUpdateState({ ok: false, error: (e && e.message) || '网络异常' }, manual);
    })
    .finally(function () {
      if (btn) btn.disabled = false;
      if (helpBtn) helpBtn.disabled = false;
    });
}

function scheduleAutoUpdateCheck() {
  if (autoUpdateScheduled) return;
  autoUpdateScheduled = true;
  setTimeout(function () { runUpdateCheck(false); }, 3000);
}

function bindHelpAndUpdates() {
  var modal = $('help-modal');
  var updModal = $('update-modal');
  if (!modal) return;
  if (window.VoiceTrackTour) VoiceTrackTour.bind();

  function startQuickTour() {
    dismissOnboard();
    if (window.VoiceTrackTour) {
      VoiceTrackTour.startQuick({ onComplete: dismissOnboard });
    }
  }

  function startChapterTour() {
    dismissOnboard();
    if (window.VoiceTrackTour) {
      VoiceTrackTour.startChapter({ fillDemoOnly: fillDemoChapterSource, onComplete: dismissOnboard });
    }
  }

  $('help-open').onclick = function () {
    modal.hidden = false;
    if (latestUpdateInfo && latestUpdateInfo.currentVersion) {
      $('help-version').textContent = '当前版本：v' + latestUpdateInfo.currentVersion;
    } else {
      fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
        if (s && s.version) $('help-version').textContent = '当前版本：v' + s.version;
      }).catch(function () {});
    }
  };
  $('help-close').onclick = function () { modal.hidden = true; };
  modal.onclick = function (e) { if (e.target === modal) modal.hidden = true; };

  $('help-tour-quick').onclick = startQuickTour;
  $('help-tour-chapter').onclick = startChapterTour;

  $('onboard-help').onclick = startQuickTour;
  $('onboard-demo').onclick = loadDemoChapter;
  $('onboard-dismiss').onclick = dismissOnboard;

  $('update-check-btn').onclick = function () {
    if (latestUpdateInfo && latestUpdateInfo.ok && latestUpdateInfo.hasUpdate &&
        $('update-check-btn').classList.contains('has-update')) {
      openUpdateModal(latestUpdateInfo);
      return;
    }
    runUpdateCheck(true);
  };
  $('help-update-check').onclick = function () { runUpdateCheck(true); };
  $('help-update-open').onclick = function () { openExternalRelease(latestUpdateInfo && latestUpdateInfo.releaseUrl); };

  if (updModal) {
    $('upd-close').onclick = function () { updModal.hidden = true; };
    updModal.onclick = function (e) { if (e.target === updModal) updModal.hidden = true; };
    $('upd-download').onclick = function () {
      openExternalRelease(latestUpdateInfo && latestUpdateInfo.releaseUrl);
      updModal.hidden = true;
    };
    $('upd-skip').onclick = function () {
      if (latestUpdateInfo && latestUpdateInfo.latestVersion) {
        try { localStorage.setItem(SKIP_UPDATE_KEY, latestUpdateInfo.latestVersion); } catch (e) {}
        var btn = $('update-check-btn');
        if (btn) { btn.textContent = '检查更新'; btn.classList.remove('has-update'); }
        $('update-hint').textContent = '已忽略 v' + latestUpdateInfo.latestVersion;
      }
      updModal.hidden = true;
    };
  }

  document.addEventListener('keydown', function (e) {
    if (window.VoiceTrackTour && VoiceTrackTour.isActive()) return;
    if (e.key === 'F1') {
      e.preventDefault();
      $('help-open').click();
    } else if (e.key === 'Escape') {
      if (!modal.hidden) modal.hidden = true;
      if (updModal && !updModal.hidden) updModal.hidden = true;
    }
  });
}

