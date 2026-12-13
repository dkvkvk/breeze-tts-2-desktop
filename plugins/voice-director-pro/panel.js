'use strict';
VoiceTrackPlugins.register('voice-director-pro', function (root, api) {
  if (!api.core && !window.VoiceTrackCore) {
    root.textContent = '请先升级声轨工坊，以加载声音实验室需要的试音组件。';
    return;
  }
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

  let mode = 'design';
  let abortCtrl = null;
  const { blobRegistry, bus } = api.core || window.VoiceTrackCore;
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

  function buildVariants() {
    const baseInst = instInput.value.trim();
    const kind = batchMode.value;
    if (kind === 'cfg') {
      return [
        { label: '自然均衡 · CFG 1.0', inst: baseInst, opts: { cfgScale: 1.0, seed: 42 } },
        { label: '指令增强 · CFG 1.8', inst: baseInst, opts: { cfgScale: 1.8, seed: 42 } },
        { label: '高表现力 · CFG 2.4', inst: baseInst, opts: { cfgScale: 2.4, seed: 42 } }
      ];
    }
    if (kind === 'seeds') {
      const base = Math.floor(Math.random() * 90000) + 1000;
      return [
        { label: '抽卡 A · Seed ' + base, inst: baseInst, opts: { cfgScale: 1.8, seed: base } },
        { label: '抽卡 B · Seed ' + (base + 7), inst: baseInst, opts: { cfgScale: 1.8, seed: base + 7 } },
        { label: '抽卡 C · Seed ' + (base + 19), inst: baseInst, opts: { cfgScale: 1.8, seed: base + 19 } }
      ];
    }
    const moods = [
      { tag: '沉稳克制', extra: '语气沉稳克制，节奏偏慢' },
      { tag: '温暖亲切', extra: '语气温暖亲切，略带笑意' },
      { tag: '紧张急促', extra: '语气紧张压迫，语速略快' },
      { tag: '俏皮轻快', extra: '语气俏皮轻快，抑扬顿挫明显' }
    ];
    return moods.map(m => ({
      label: m.tag + ' · CFG 2.0',
      inst: baseInst ? (baseInst + '，' + m.extra) : m.extra,
      opts: { cfgScale: 2.0, seed: 42 }
    }));
  }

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

  stopBtn.onclick = () => { if (abortCtrl) abortCtrl.abort(); };

  runBtn.onclick = async () => {
    const text = textInput.value.trim();
    if (!text) { api.toast('请输入试音台词'); return; }
    const voiceId = mode === 'voice' ? voiceSel.value : '';
    if (mode === 'voice' && !voiceId) { api.toast('请先选择一个已保存的音色'); return; }

    clearUrls();
    samples.clear();
    resultsEl.replaceChildren();
    const variants = buildVariants();
    abortCtrl = new AbortController();
    runBtn.disabled = true;
    stopBtn.disabled = false;

    try {
      for (let i = 0; i < variants.length; i++) {
        const v = variants[i];
        statusEl.textContent = '正在生成第 ' + (i + 1) + ' / ' + variants.length + ' 组：' + v.label + '…';
        const t0 = performance.now();
        const form = api.buildSpeechForm(text, v.inst, voiceId, null, '', v.opts);
        const res = await fetch(api.speechUrl, { method: 'POST', body: form, signal: abortCtrl.signal });
        if (!res.ok) throw new Error('合成失败（HTTP ' + res.status + '）');
        const clip = await api.longform.readPcm(res, api.longform.sampleRate * 30, abortCtrl.signal);
        const blob = api.longform.wav([{ chunks: clip.chunks, samples: clip.samples, start: 0 }], 0);
        const dur = (clip.samples / api.longform.sampleRate).toFixed(2);
        const cost = ((performance.now() - t0) / 1000).toFixed(2);

        const card = document.createElement('div');
        card.className = 'vdp-card';
        const head = document.createElement('div');
        head.className = 'vdp-card-head';
        const title = document.createElement('div');
        title.className = 'vdp-card-title';
        title.textContent = v.label;
        const meta = document.createElement('div');
        meta.className = 'vdp-card-meta';
        meta.textContent = dur + 's · 耗时 ' + cost + 's';
        head.append(title, meta);

        const audio = document.createElement('audio');
        audio.controls = true;
        audio.setAttribute('aria-label', '试听 ' + v.label);
        samples.set(audio, blob);
        attachSample(audio, blob);

        const foot = document.createElement('div');
        foot.className = 'vdp-card-foot';
        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn btn-sm btn-ghost';
        dlBtn.textContent = '下载 WAV';
        dlBtn.title = '下载 ' + v.label + ' WAV';
        dlBtn.onclick = () => api.downloadBlob(blob, 'lab-' + (i + 1) + '.wav');

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'btn btn-sm';
        saveBtn.textContent = '存为音色';
        saveBtn.title = '将 ' + v.label + ' 保存到音色库';
        saveBtn.onclick = () => saveAsVoice(blob, text, v.inst).catch(e => api.toast(e.message));

        foot.append(dlBtn, saveBtn);
        card.append(head, audio, foot);
        resultsEl.appendChild(card);
      }
      statusEl.textContent = '全部 ' + variants.length + ' 组试音完成，请并列对比。';
    } catch (e) {
      if (e && e.name === 'AbortError') statusEl.textContent = '已手动停止。';
      else {
        statusEl.textContent = '失败：' + e.message;
        api.toast('试音失败：' + e.message);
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
      for (const [audio, blob] of samples) attachSample(audio, blob);
    } else clearUrls();
  });
  return { dispose() { abortCtrl?.abort(); unsubscribe(); clearUrls(); samples.clear(); } };
});
