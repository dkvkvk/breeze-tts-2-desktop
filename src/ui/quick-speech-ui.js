'use strict';

function createQuickSpeech({ $, toast, fmtSec, setStatus, loadVoices, impStem, activeSource }) {
  const SR = 24000;
  const state = { audioCtx: null, playHead: 0, abort: null, gain: null, nodes: [] };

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
    var originalText = form.get('text') || opts.saveText || '';
    var spoken = originalText;
    var source = opts.archiveSource || activeSource();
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
      fd.append('ref_text', String(spoken).trim());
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

    fetch(url, { method: 'POST', body: form, signal: ac.signal,
      headers: url === '/api/speech' ? { 'X-VoiceTrack-Spoken': '1' } : undefined })
      .then(function (res) {
        if (!res.ok) {
          return res.text().then(function (t) { throw new Error(res.status + ' ' + t); });
        }
        spoken = spokenText(res, originalText);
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
        for (const [label, value] of [['音频', fmtSec(audio)], ['耗时', fmtSec(wall)],
          ['实时率', audio > 0 ? (wall / audio).toFixed(2) : '—']]) {
          const item = document.createElement('span');
          const count = document.createElement('b');
          count.textContent = value;
          item.append(label + ' ', count);
          meta.append(item);
        }
        if (total > 0) {
          finalBlob = wavBlob(parts, total);
          blobUrl = URL.createObjectURL(finalBlob);
          ui.out._blobUrl = blobUrl;
          player.src = blobUrl;
          player.hidden = false;
          dl.hidden = false;
          if (opts.saveText) saveVoiceBtn.hidden = false;
          if (window.VoiceTrackOutputs) {
            VoiceTrackOutputs.save({
              title: opts.archiveTitle || '',
              source: source,
              voice: opts.archiveVoice || '',
              text: originalText,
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

  function spokenText(response, fallback) {
    const encoded = response.headers.get('X-VoiceTrack-Spoken');
    return encoded ? new TextDecoder().decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0))) : fallback;
  }

  function bind() {
    bindDesign();
    bindClone();
    bindDirect();
    bindConvert();
  }

  return { bind, buildSpeechForm, fileOf, spokenText, resetPlayback, busy: () => Boolean(state.abort) };
}
