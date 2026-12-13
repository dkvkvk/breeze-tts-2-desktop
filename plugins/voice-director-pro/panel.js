'use strict';
VoiceTrackPlugins.register('voice-director-pro', async function (root, api) {
  if (!api.core && !window.VoiceTrackCore) {
    root.textContent = '请先升级声轨工坊，以加载声音实验室需要的试音组件。';
    return;
  }
  const modulePath = api.apiBase.replace(/\/api$/, '/assets/experiments.js');
  const { buildVariants, samplePeaks, savePreset, quickPayload } = await import(modulePath + '?v=' + encodeURIComponent(api.version || '2.0.0'));
  const q = sel => root.querySelector(sel);
  const voiceSel = q('#vdp-voice');
  const modeBoxDesign = q('[data-vdp-box="design"]');
  const modeBoxVoice = q('[data-vdp-box="voice"]');
  const batchMode = q('#vdp-batch-mode');
  const instInput = q('#vdp-inst');
  const textInput = q('#vdp-text');
  const runBtn = q('#vdp-run');
  const stopBtn = q('#vdp-stop');
  const statusEl = q('#vdp-status');
  const resultsEl = q('#vdp-results');
  const revealBtn = q('#vdp-reveal');
  let blind = false;
  let revealed = false;

  let mode = 'design';
  let abortCtrl = null;
  const { blobRegistry, bus, el, confirmDialog } = api.core || window.VoiceTrackCore;
  const samples = new Map();

  function clearUrls() {
    for (const audio of samples.keys()) {
      if (!audio.hasAttribute('src')) continue;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    blobRegistry.clear(root);
  }

  function attachSample(audio, blob) {
    if (root.closest('[data-panel]')?.hidden || audio.hasAttribute('src')) return;
    audio.src = blobRegistry.create(blob, root);
  }

  function refreshVoices() {
    const voices = api.getVoices();
    const cur = voiceSel.value;
    voiceSel.replaceChildren();
    if (!voices.length) {
      voiceSel.add(new Option('暂无已保存音色（请先克隆或保存）', ''));
    } else {
      for (const v of voices) {
        const label = (v.metadata && v.metadata.display_name) || v.id;
        voiceSel.add(new Option(label, v.id));
      }
      if (cur && voices.some(v => v.id === cur)) voiceSel.value = cur;
    }
  }

  for (const btn of root.querySelectorAll('[data-vdp-mode]')) {
    btn.onclick = () => {
      mode = btn.dataset.vdpMode;
      for (const b of root.querySelectorAll('[data-vdp-mode]')) {
        b.classList.toggle('is-on', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      }
      modeBoxVoice.hidden = mode !== 'voice';
      modeBoxDesign.querySelector('label').textContent = mode === 'voice'
        ? '附加表演指令（可选）'
        : '基础音色 / 表演描述';
      if (mode === 'voice') refreshVoices();
    };
  }

  for (const chip of root.querySelectorAll('#vdp-templates .chip')) {
    chip.onclick = () => {
      instInput.value = chip.dataset.tpl || '';
      api.toast('已套用模板');
    };
  }

  function optionsForRun(kind) {
    const number = id => q('#vdp-' + id).valueAsNumber;
    const instruction = instInput.value.trim();
    if (instruction.length > 8192) throw new Error('表演描述最多 8192 字。');
    return buildVariants(kind, instruction, {
      cfgLow: number('cfg-low'), cfgHigh: number('cfg-high'),
      tempLow: number('temp-low'), tempHigh: number('temp-high'),
      matrixSeed: number('matrix-seed'), seeds: q('#vdp-seed-values').value
    });
  }

  function showComparisonFields() {
    q('#vdp-matrix-fields').hidden = batchMode.value !== 'matrix';
    q('#vdp-seed-field').hidden = batchMode.value !== 'seeds';
  }
  batchMode.onchange = showComparisonFields;
  showComparisonFields();

  async function saveAsVoice(blob, text, desc) {
    const name = await (api.core || window.VoiceTrackCore).confirmDialog({ title: '保存音色', input: '音色名称',
      value: '实验音色_' + String(Date.now()).slice(-4), confirmText: '保存' });
    if (!name || !name.trim()) return;
    const f = new FormData();
    f.append('name', 'lab-' + crypto.randomUUID().slice(0, 12));
    f.append('metadata', JSON.stringify({ display_name: name.trim() }));
    f.append('ref_audio', blob, 'sample.wav');
    f.append('ref_text', text);
    if (desc) f.append('description', desc);
    const res = await fetch('/api/voices', { method: 'POST', body: f });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || '保存失败');
    await api.keepReference?.(f.get('name'), blob);
    await api.loadVoices();
    refreshVoices();
    api.toast('已保存到音色库：' + name.trim());
  }

  function metric(value, unit) {
    return Number.isFinite(value) ? value.toFixed(1) + ' ' + unit : '— ' + unit;
  }

  function paint(canvas, peaks) {
    const ctx = canvas.getContext('2d');
    if (!ctx || !peaks.length) return;
    const { width, height } = canvas;
    const step = width / peaks.length;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = getComputedStyle(canvas).color;
    for (let i = 0; i < peaks.length; i++) {
      const bar = Math.max(1, peaks[i] * (height - 4));
      ctx.fillRect(i * step, (height - bar) / 2, Math.max(1, step - 1), bar);
    }
  }

  function currentLabel(variant, index) {
    return !blind || revealed ? variant.label : '盲听 ' + String.fromCharCode(65 + index);
  }

  function syncLabels() {
    revealBtn.hidden = !blind || !samples.size;
    revealBtn.textContent = revealed ? '隐藏参数' : '揭晓参数';
    revealBtn.setAttribute('aria-pressed', String(revealed));
    revealBtn.setAttribute('aria-expanded', String(revealed));
    for (const [audio, row] of samples) {
      const label = currentLabel(row.variant, row.index);
      row.title.textContent = label;
      audio.setAttribute('aria-label', '试听 ' + label);
      row.canvas.setAttribute('aria-label', label + ' 波形');
    }
  }

  revealBtn.onclick = () => { revealed = !revealed; syncLabels(); };

  function addCard({ index, variant, text, spoken, voiceId, clip, blob, peaks, stats }) {
    const card = el('article', { class: 'vdp-card' });
    const title = el('strong', { class: 'vdp-card-title' });
    const duration = (clip.samples / api.longform.sampleRate).toFixed(2) + ' 秒';
    const meta = el('span', { class: 'vdp-card-meta' }, duration + ' · ' +
      (stats ? metric(stats.measuredLufs, 'LUFS') + ' · ' + metric(stats.truePeakDbtp, 'dBTP') : '未测量响度'));
    const canvas = el('canvas', { class: 'vdp-wave', width: 320, height: 48, role: 'img' });
    const audio = el('audio', { controls: true, preload: 'metadata' });
    audio.onplay = () => { for (const other of samples.keys()) if (other !== audio) other.pause(); };
    samples.set(audio, { blob, canvas, peaks, title, variant, index });
    attachSample(audio, blob);
    const button = (label, cls, onclick, capability = true) => {
      const node = el('button', { type: 'button', class: 'btn btn-sm ' + cls, disabled: !capability,
        title: capability ? label : '当前桌面版不支持此操作，请更新应用。' }, label);
      if (capability) node.onclick = async () => {
        if (node.disabled) return;
        node.disabled = true;
        try { await onclick(); } catch (error) { api.toast(error.message); }
        finally { node.disabled = false; }
      };
      return node;
    };
    const foot = el('div', { class: 'vdp-card-foot' },
      button('下载 WAV', 'btn-ghost', () => api.downloadBlob(blob, 'lab-' + (index + 1) + '.wav')),
      button('存为文字捏声预设', 'btn-ghost vdp-save-preset', async () => {
        const saved = await savePreset({ ask: confirmDialog, save: data => api.saveDesignPreset(data) }, variant);
        if (saved) api.toast('已存为文字捏声预设。');
      }, typeof api.saveDesignPreset === 'function'),
      button('发往快速配音精修', 'btn-ghost vdp-send-quick',
        () => api.openQuickDesign(quickPayload(text, voiceId, variant)), typeof api.openQuickDesign === 'function'));
    // Preserve the long-standing DOM hook and action as well as tab order.
    const saveVoice = el('button', { type: 'button', class: 'btn btn-sm', title: '存为音色' }, '存为音色');
    saveVoice.onclick = async () => {
      saveVoice.disabled = true;
      try { await saveAsVoice(blob, spoken, variant.inst); } catch (error) { api.toast(error.message); }
      finally { saveVoice.disabled = false; }
    };
    foot.append(saveVoice);
    card.append(el('header', { class: 'vdp-card-head' }, title, meta), canvas, audio, foot);
    resultsEl.append(card);
    paint(canvas, peaks);
    syncLabels();
  }

  function effectiveScript(response, fallback) {
    const header = response.headers.get('x-voicetrack-spoken');
    if (!header || header.length > 4096) return fallback;
    try { return new TextDecoder().decode(Uint8Array.from(atob(header), char => char.charCodeAt(0))); }
    catch { return fallback; }
  }

  stopBtn.onclick = () => abortCtrl?.abort();

  runBtn.onclick = async () => {
    if (abortCtrl) return;
    const text = textInput.value.trim();
    if (!text || text.length > 1000) { api.toast('请输入 1–1000 字的试音台词。'); return; }
    const voiceId = mode === 'voice' ? voiceSel.value : '';
    if (mode === 'voice' && !voiceId) { api.toast('请先选择一个已保存的音色'); return; }
    const kind = batchMode.value;
    let variants;
    try { variants = optionsForRun(kind); } catch (error) { api.toast(error.message); return; }
    blind = kind === 'matrix';
    revealed = false;
    clearUrls();
    samples.clear();
    resultsEl.replaceChildren();
    resultsEl.classList.toggle('is-matrix', blind);
    syncLabels();
    const { signal } = abortCtrl = new AbortController();
    runBtn.disabled = true;
    stopBtn.disabled = false;

    try {
      for (const [index, variant] of variants.entries()) {
        signal.throwIfAborted();
        statusEl.textContent = '正在生成第 ' + (index + 1) + ' / ' + variants.length + ' 组' +
          (!blind || revealed ? '：' + variant.label : '') + '…';
        const form = api.buildSpeechForm(text, variant.inst, voiceId, null, '', variant.opts);
        const res = await fetch(api.speechUrl, { method: 'POST', body: form, signal, headers: { 'X-VoiceTrack-Spoken': '1' } });
        if (!res.ok) throw new Error('合成失败（HTTP ' + res.status + '）');
        const clip = await api.longform.readPcm(res, api.longform.sampleRate * 30, signal);
        const blob = api.longform.wav([{ chunks: clip.chunks, samples: clip.samples, start: 0 }], 0);
        const [buffer, stats] = await Promise.all([blob.arrayBuffer(),
          typeof api.measureAudio === 'function' ? api.measureAudio(blob, signal).catch(() => null) : null]);
        signal.throwIfAborted();
        addCard({ index, variant, text, spoken: effectiveScript(res, text), voiceId, clip, blob, peaks: samplePeaks(buffer), stats });
      }
      statusEl.textContent = '全部 ' + variants.length + ' 组试音完成。' +
        (blind && !revealed ? '可先盲听，再揭晓设置。' : '请并列对比。');
    } catch (error) {
      if (signal.aborted) statusEl.textContent = '已停止，已完成的试音仍可试听和保存。';
      else {
        statusEl.textContent = '失败：' + error.message;
        api.toast('试音失败：' + error.message);
      }
    } finally {
      abortCtrl = null;
      runBtn.disabled = false;
      stopBtn.disabled = true;
    }
  };

  refreshVoices();
  const unsubscribe = bus.on('page:changed', page => {
    if (page === 'plugin:voice-director-pro') {
      refreshVoices();
      for (const [audio, row] of samples) attachSample(audio, row.blob);
    } else clearUrls();
  });
  const theme = bus.on('theme:changed', () => {
    for (const row of samples.values()) paint(row.canvas, row.peaks);
  });
  return { dispose() { abortCtrl?.abort(); unsubscribe(); theme(); clearUrls(); samples.clear(); } };
});
