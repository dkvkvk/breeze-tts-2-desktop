'use strict';
VoiceTrackPlugins.register('ai-director', function (root, api) {
  const q = sel => root.querySelector(sel);
  const urlEl = q('#aid-url');
  const modelEl = q('#aid-model');
  const keyEl = q('#aid-key');
  const cfgBox = q('#aid-cfg-box');
  const cfgStatus = q('#aid-cfg-status');
  const styleEl = q('#aid-style');
  const autoLockEl = q('#aid-auto-lock');
  const articleEl = q('#aid-article');
  const statusEl = q('#aid-status');
  const stopBtn = q('#aid-stop');
  const boardEl = q('#aid-board');
  const boardTitle = q('#aid-board-title');
  const boardMeta = q('#aid-board-meta');
  const castEl = q('#aid-cast');
  const shotsEl = q('#aid-shots');
  const resultEl = q('#aid-result');
  const playerEl = q('#aid-player');

  const SAMPLE_ARTICLE = [
    '暴雨后的旧书店安静得只剩挂钟滴答作响。柜台后，老板林默缓缓合上一本泛黄的笔记本。',
    '门铃突然响起，浑身湿透的苏晴冲进门来，急切地问：“老板，十年前寄存在这里的那盒磁带，还在吗？”',
    '林默抬起头，沉默了两秒，轻轻叹了口气：“你终于还是来了。其实昨天晚上，有人也来找过它。”',
    '苏晴脸色一变，压低声音说：“是谁？他们是不是已经知道里面的内容了？”'
  ].join('\n\n');

  let storyboard = null;
  let shotClips = []; // per-shot { clip, blobUrl }
  let finalWav = null;
  let finalSrt = '';
  let finalUrl = null;
  let abortCtrl = null;
  const sessionLockedVoices = new Map(); // speakerName -> { blob, text }

  function setBusy(busy) {
    for (const id of ['#aid-auto-all', '#aid-plan-llm', '#aid-plan-local', '#aid-synth-all']) {
      const el = q(id);
      if (el) el.disabled = busy;
    }
    stopBtn.disabled = !busy;
  }

  function clearShotUrls() {
    for (const item of shotClips) {
      if (item && item.blobUrl) URL.revokeObjectURL(item.blobUrl);
    }
    shotClips = [];
    sessionLockedVoices.clear();
  }

  async function loadConfig() {
    try {
      const res = await fetch(api.apiBase + '/config');
      if (!res.ok) return;
      const data = await res.json();
      if (data.baseURL) urlEl.value = data.baseURL;
      if (data.model) modelEl.value = data.model;
      if (data.baseURL && data.model) {
        cfgStatus.textContent = '已配置：' + data.model + (data.hasKey ? '（已保存密钥）' : '（无密钥）');
        cfgBox.open = false;
      }
    } catch { /* Non-fatal. */ }
  }

  function setStatus(text, isErr) {
    statusEl.textContent = text || '';
    statusEl.classList.toggle('is-err', Boolean(isErr));
  }

  for (const chip of root.querySelectorAll('#aid-presets .aid-pill')) {
    chip.onclick = () => {
      for (const c of root.querySelectorAll('#aid-presets .aid-pill')) c.classList.toggle('is-on', c === chip);
      urlEl.value = chip.dataset.url || '';
      modelEl.value = chip.dataset.model || '';
      if (/openrouter\.ai/i.test(urlEl.value) && !keyEl.value.trim()) {
        keyEl.focus();
        setStatus('已选择 ' + chip.textContent + '，请在右侧「API Key」框粘贴你的 sk-or-v1-... 密钥。', false);
      } else {
        setStatus('已选择 ' + chip.textContent + '。', false);
      }
    };
  }

  q('#aid-save-cfg').onclick = async () => {
    try {
      const res = await fetch(api.apiBase + '/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseURL: urlEl.value, model: modelEl.value, apiKey: keyEl.value })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '保存失败');
      keyEl.value = '';
      cfgStatus.textContent = '已保存：' + data.model + (data.hasKey ? '（已保存密钥）' : '（无密钥）');
      api.toast('AI 模型配置已保存');
    } catch (e) { api.toast(e.message); }
  };

  // 在线 / 本机可用模型扫描
  const scanBtn = q('#aid-scan-models');
  const modelDrawer = q('#aid-model-drawer');
  const modelFilter = q('#aid-model-filter');
  const modelFreeChk = q('#aid-model-free');
  const modelCountEl = q('#aid-model-count');
  const modelListEl = q('#aid-model-list');
  let scannedModels = [];

  function fmtCtx(n) {
    if (!n) return '';
    if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1000) return Math.round(n / 1000) + 'K';
    return String(n);
  }

  function renderScannedModels() {
    const kw = (modelFilter.value || '').trim().toLowerCase();
    const onlyFree = modelFreeChk.checked;
    const filtered = scannedModels.filter(m => {
      if (onlyFree && !m.isFree) return false;
      if (kw && !m.id.toLowerCase().includes(kw) && !m.name.toLowerCase().includes(kw)) return false;
      return true;
    });
    const freeTotal = scannedModels.filter(m => m.isFree).length;
    modelCountEl.textContent = '显示 ' + filtered.length + ' / 共 ' + scannedModels.length + '（免费 ' + freeTotal + '）';
    modelListEl.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'aid-hint';
      empty.style.padding = '8px';
      empty.textContent = '没有匹配的模型，试试取消「仅看免费」或清空关键词。';
      modelListEl.appendChild(empty);
      return;
    }
    const cur = modelEl.value.trim();
    for (const m of filtered.slice(0, 120)) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'aid-model-item' + (m.id === cur ? ' is-selected' : '');
      const left = document.createElement('span');
      left.className = 'aid-model-id';
      left.textContent = m.id;
      const right = document.createElement('span');
      right.className = 'aid-model-tags';
      if (m.isFree) {
        const badge = document.createElement('span');
        badge.className = 'aid-tag-free';
        badge.textContent = '免费';
        right.appendChild(badge);
      }
      const ctxStr = fmtCtx(m.contextLength);
      if (ctxStr) {
        const ctx = document.createElement('span');
        ctx.className = 'aid-tag-ctx';
        ctx.textContent = ctxStr;
        right.appendChild(ctx);
      }
      item.append(left, right);
      item.onclick = () => {
        modelEl.value = m.id;
        renderScannedModels();
        setStatus('已选用模型：' + m.id + '（点「保存配置」可记住）', false);
      };
      modelListEl.appendChild(item);
    }
  }

  scanBtn.onclick = async () => {
    if (!urlEl.value.trim()) { api.toast('请先选择或填写 API 地址'); return; }
    scanBtn.disabled = true;
    scanBtn.textContent = '扫描中…';
    try {
      const res = await fetch(api.apiBase + '/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseURL: urlEl.value.trim(), apiKey: keyEl.value.trim() || undefined })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '扫描失败');
      scannedModels = data.models || [];
      modelFreeChk.checked = Boolean(data.isOpenRouter && data.freeCount > 0);
      modelDrawer.hidden = false;
      renderScannedModels();
      api.toast('扫描完成：发现 ' + data.total + ' 个模型' + (data.freeCount ? '（其中免费 ' + data.freeCount + ' 个）' : ''));
    } catch (e) {
      setStatus(e.message, true);
      api.toast(e.message);
    } finally {
      scanBtn.disabled = false;
      scanBtn.textContent = '扫描可用模型';
    }
  };
  modelFilter.oninput = renderScannedModels;
  modelFreeChk.onchange = renderScannedModels;
  q('#aid-model-close').onclick = () => { modelDrawer.hidden = true; };

  q('#aid-load-sample').onclick = () => { articleEl.value = SAMPLE_ARTICLE; };
  stopBtn.onclick = () => { if (abortCtrl) abortCtrl.abort(); };

  function renderCast() {
    castEl.replaceChildren();
    if (!storyboard) return;
    const voices = api.getVoices();
    for (const role of storyboard.cast) {
      const card = document.createElement('div');
      card.className = 'aid-cast-card';
      const head = document.createElement('strong');
      head.textContent = '角色：' + role.name;

      const sel = document.createElement('select');
      sel.add(new Option('按下方声线描述自动捏声（推荐开启首句锁定）', ''));
      for (const v of voices) {
        sel.add(new Option('音色库 · ' + ((v.metadata && v.metadata.display_name) || v.id), v.id));
      }
      sel.value = role.voiceId || '';
      sel.onchange = () => { role.voiceId = sel.value; };

      const desc = document.createElement('input');
      desc.type = 'text';
      desc.value = role.voiceDesign || '';
      desc.placeholder = '角色声线描述（用于捏声或基底提示）';
      desc.oninput = () => { role.voiceDesign = desc.value; };

      card.append(head, sel, desc);
      castEl.appendChild(card);
    }
  }

  function renderShots() {
    shotsEl.replaceChildren();
    if (!storyboard) return;
    boardTitle.textContent = storyboard.title;
    boardMeta.textContent = ' · ' + storyboard.cast.length + ' 个角色 · ' + storyboard.shots.length + ' 个镜头';

    storyboard.shots.forEach((shot, idx) => {
      const card = document.createElement('div');
      card.className = 'aid-shot';
      card.dataset.shotIdx = String(idx);

      const top = document.createElement('div');
      top.className = 'aid-shot-top';
      const num = document.createElement('span');
      num.className = 'aid-shot-num';
      num.textContent = '#' + (idx + 1);

      const spkSel = document.createElement('select');
      for (const c of storyboard.cast) spkSel.add(new Option(c.name, c.name));
      spkSel.value = shot.speaker;
      spkSel.onchange = () => { shot.speaker = spkSel.value; };

      const sceneIn = document.createElement('input');
      sceneIn.type = 'text';
      sceneIn.value = shot.scene || '';
      sceneIn.placeholder = '分镜/场景';
      sceneIn.oninput = () => { shot.scene = sceneIn.value; };

      const instIn = document.createElement('input');
      instIn.type = 'text';
      instIn.value = shot.instruction || '';
      instIn.placeholder = '单句表演语气指令（如：压低声音，语速放慢）';
      instIn.oninput = () => { shot.instruction = instIn.value; };

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn btn-sm btn-ghost';
      rmBtn.textContent = '删';
      rmBtn.onclick = () => {
        storyboard.shots.splice(idx, 1);
        shotClips.splice(idx, 1);
        renderShots();
      };
      top.append(num, spkSel, sceneIn, instIn, rmBtn);

      const mid = document.createElement('div');
      mid.className = 'aid-shot-mid';
      const txt = document.createElement('textarea');
      txt.rows = 2;
      txt.value = shot.text;
      txt.oninput = () => { shot.text = txt.value; };

      const cfgIn = document.createElement('input');
      cfgIn.type = 'number';
      cfgIn.step = '0.1'; cfgIn.min = '1.0'; cfgIn.max = '3.0';
      cfgIn.value = String(shot.cfgScale || 1.6);
      cfgIn.title = '引导强度 cfg_scale';
      cfgIn.oninput = () => { shot.cfgScale = Number(cfgIn.value) || 1.6; };

      const pauseIn = document.createElement('input');
      pauseIn.type = 'number';
      pauseIn.step = '50'; pauseIn.min = '100'; pauseIn.max = '3000';
      pauseIn.value = String(shot.pauseMs || 550);
      pauseIn.title = '镜后停顿（毫秒）';
      pauseIn.oninput = () => { shot.pauseMs = Number(pauseIn.value) || 550; };

      const singleBtn = document.createElement('button');
      singleBtn.type = 'button';
      singleBtn.className = 'btn btn-sm';
      singleBtn.textContent = shotClips[idx] ? '重录' : '试听本镜';
      singleBtn.onclick = () => synthesizeOne(idx, singleBtn);

      mid.append(txt, cfgIn, pauseIn, singleBtn);

      const foot = document.createElement('div');
      foot.className = 'aid-shot-foot';
      if (shotClips[idx] && shotClips[idx].blobUrl) {
        const audio = document.createElement('audio');
        audio.controls = true;
        audio.src = shotClips[idx].blobUrl;
        foot.appendChild(audio);
      }

      card.append(top, mid, foot);
      shotsEl.appendChild(card);
    });
    boardEl.hidden = false;
  }

  async function synthesizeShotCore(idx, signal) {
    const shot = storyboard.shots[idx];
    const role = storyboard.cast.find(c => c.name === shot.speaker) || { name: shot.speaker, voiceId: '', voiceDesign: '' };
    const instParts = [];
    if (!role.voiceId && role.voiceDesign) instParts.push(role.voiceDesign);
    if (shot.instruction) instParts.push(shot.instruction);
    const fullInst = instParts.join('，');

    let refFile = null;
    let refText = '';
    if (!role.voiceId && autoLockEl.checked && sessionLockedVoices.has(role.name)) {
      const anchor = sessionLockedVoices.get(role.name);
      refFile = new File([anchor.blob], 'anchor.wav', { type: 'audio/wav' });
      refText = anchor.text;
    }

    const form = api.buildSpeechForm(
      shot.text,
      refFile ? (shot.instruction || '') : fullInst,
      role.voiceId || '',
      refFile,
      refText,
      { cfgScale: shot.cfgScale || 1.6, seed: 42 + idx }
    );
    const res = await fetch(api.speechUrl, { method: 'POST', body: form, signal });
    if (!res.ok) throw new Error('镜头 #' + (idx + 1) + ' 合成失败（HTTP ' + res.status + '）');
    const clip = await api.longform.readPcm(res, api.longform.sampleRate * 35, signal);
    const singleBlob = api.longform.wav([{ chunks: clip.chunks, samples: clip.samples, start: 0 }], 0);
    if (!role.voiceId && autoLockEl.checked && !sessionLockedVoices.has(role.name) && clip.samples >= api.longform.sampleRate * 1.5) {
      sessionLockedVoices.set(role.name, { blob: singleBlob, text: shot.text });
    }
    if (shotClips[idx] && shotClips[idx].blobUrl) URL.revokeObjectURL(shotClips[idx].blobUrl);
    shotClips[idx] = { clip: { ...clip, text: shot.text, pauseMs: shot.pauseMs || 550 }, blobUrl: URL.createObjectURL(singleBlob) };
  }

  async function synthesizeOne(idx, btn) {
    if (abortCtrl) { api.toast('已有合成任务正在运行'); return; }
    abortCtrl = new AbortController();
    btn.disabled = true;
    btn.textContent = '合成中…';
    try {
      await synthesizeShotCore(idx, abortCtrl.signal);
      renderShots();
      rebuildFinalMix();
      api.toast('镜头 #' + (idx + 1) + ' 已生成');
    } catch (e) {
      if (e.name !== 'AbortError') api.toast(e.message);
    } finally {
      abortCtrl = null;
      btn.disabled = false;
    }
  }

  function rebuildFinalMix() {
    const valid = shotClips.map((item, idx) => item && item.clip ? { ...item.clip, pauseMs: storyboard.shots[idx]?.pauseMs || 550 } : null).filter(Boolean);
    if (!valid.length) return;
    // Build custom-pause timeline by processing each clip then laying out exact shot pauses
    const sr = api.longform.sampleRate;
    const processed = [];
    let cursor = 0;
    for (let i = 0; i < valid.length; i++) {
      const cleaned = api.longform.processClip(valid[i], { trimSilence: true, normalize: true, fadeMs: 12 });
      processed.push({ ...cleaned, start: cursor, text: valid[i].text });
      const pauseSamples = i < valid.length - 1 ? Math.round((valid[i].pauseMs || 550) * sr / 1000) : 0;
      cursor += cleaned.samples + pauseSamples;
    }
    // Render unified PCM WAV honoring custom per-shot start offsets
    const totalSamples = cursor;
    const pcm = new Int16Array(totalSamples);
    for (const clip of processed) {
      let off = clip.start;
      for (const chunk of clip.chunks) {
        const view = new Int16Array(chunk.buffer, chunk.byteOffset, Math.floor(chunk.byteLength / 2));
        pcm.set(view.subarray(0, Math.min(view.length, totalSamples - off)), off);
        off += view.length;
      }
    }
    const header = api.longform.wavHeader(pcm.byteLength);
    finalWav = new Blob([header, new Uint8Array(pcm.buffer)], { type: 'audio/wav' });
    finalSrt = api.longform.srt(processed, { maxLineChars: 22 });
    if (finalUrl) URL.revokeObjectURL(finalUrl);
    finalUrl = URL.createObjectURL(finalWav);
    playerEl.src = finalUrl;
    resultEl.hidden = false;
  }

  async function runStoryboard(mode) {
    const article = articleEl.value.trim();
    if (!article) { api.toast('请先粘贴或填入示例文章'); return false; }
    statusEl.textContent = mode === 'local' ? '正在按本地规则拆解分镜…' : '正在请求 AI 导演编排分镜与语气…';
    const voices = api.getVoices().map(v => ({
      id: v.id,
      displayName: (v.metadata && v.metadata.display_name) || v.id,
      description: v.description || ''
    }));
    const res = await fetch(api.apiBase + '/storyboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        article,
        style: styleEl.value,
        mode,
        voices,
        baseURL: urlEl.value.trim() || undefined,
        model: modelEl.value.trim() || undefined,
        apiKey: keyEl.value.trim() || undefined
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || '分镜生成失败');
    clearShotUrls();
    storyboard = data.storyboard;
    resultEl.hidden = true;
    renderCast();
    renderShots();
    statusEl.textContent = '分镜完成：共 ' + storyboard.shots.length + ' 个镜头，可直接微调或点击「全自动合成全部分镜」。';
    return true;
  }

  async function runSynthesizeAll() {
    if (!storyboard || !storyboard.shots.length) return;
    abortCtrl = new AbortController();
    setBusy(true);
    try {
      for (let i = 0; i < storyboard.shots.length; i++) {
        statusEl.textContent = '正在全自动配音：第 ' + (i + 1) + ' / ' + storyboard.shots.length + ' 镜（' + storyboard.shots[i].speaker + '）…';
        const row = shotsEl.querySelector('[data-shot-idx="' + i + '"]');
        if (row) row.classList.add('is-running');
        await synthesizeShotCore(i, abortCtrl.signal);
        renderShots();
      }
      rebuildFinalMix();
      statusEl.textContent = '全部分镜合成完成！可直接试听或导出 WAV / SRT。';
      api.toast('AI 导演全自动配音完成');
    } catch (e) {
      if (e.name === 'AbortError') statusEl.textContent = '已停止自动配音。';
      else { statusEl.textContent = '失败：' + e.message; api.toast(e.message); }
    } finally {
      abortCtrl = null;
      setBusy(false);
    }
  }

  q('#aid-plan-llm').onclick = async () => {
    setBusy(true);
    try { await runStoryboard('llm'); }
    catch (e) { statusEl.textContent = e.message; api.toast(e.message); }
    finally { setBusy(false); }
  };

  q('#aid-plan-local').onclick = async () => {
    setBusy(true);
    try { await runStoryboard('local'); }
    catch (e) { statusEl.textContent = e.message; api.toast(e.message); }
    finally { setBusy(false); }
  };

  q('#aid-auto-all').onclick = async () => {
    setBusy(true);
    try {
      const ok = await runStoryboard('llm');
      if (ok) {
        setBusy(false);
        await runSynthesizeAll();
      }
    } catch (e) {
      statusEl.textContent = e.message;
      api.toast(e.message);
      setBusy(false);
    }
  };

  q('#aid-synth-all').onclick = runSynthesizeAll;
  q('#aid-add-shot').onclick = () => {
    if (!storyboard) return;
    storyboard.shots.push({
      index: storyboard.shots.length + 1,
      scene: '新镜头',
      speaker: storyboard.cast[0]?.name || '旁白',
      text: '',
      instruction: '语气自然清晰',
      cfgScale: 1.6,
      pauseMs: 550
    });
    renderShots();
  };
  q('#aid-export-json').onclick = () => {
    if (!storyboard) return;
    api.downloadBlob(new Blob([JSON.stringify(storyboard, null, 2) + '\n'], { type: 'application/json;charset=utf-8' }), 'ai-storyboard.json');
  };
  q('#aid-dl-wav').onclick = () => { if (finalWav) api.downloadBlob(finalWav, 'ai-director.wav'); };
  q('#aid-dl-srt').onclick = () => { if (finalSrt) api.downloadBlob(new Blob([finalSrt], { type: 'text/plain;charset=utf-8' }), 'ai-director.srt'); };
  q('#aid-to-chapter').onclick = () => {
    if (!storyboard) return;
    const script = storyboard.shots.map(s => s.speaker + '：' + s.text).join('\n');
    api.sendToChapter(script, storyboard.title);
  };

  articleEl.value = SAMPLE_ARTICLE;
  loadConfig();
});
