'use strict';

export function bindProvider(root, q, api, setStatus) {
  const urlEl = q('#aid-url');
  const modelEl = q('#aid-model');
  const keyEl = q('#aid-key');
  const cfgBox = q('#aid-cfg-box');
  const cfgStatus = q('#aid-cfg-status');
  // ---------- 1. 模型配置 & 扫描 ----------
  async function loadConfig() {
    try {
      const res = await fetch(api.apiBase + '/config');
      if (!res.ok) return;
      const data = await res.json();
      if (data.baseURL) urlEl.value = data.baseURL;
      if (data.model) modelEl.value = data.model;
      if (data.baseURL && data.model) {
        cfgStatus.textContent = data.model + (data.hasKey ? ' · 已存密钥' : '');
        cfgBox.open = false;
      }
    } catch {}
  }

  for (const chip of root.querySelectorAll('#aid-presets .aid-pill')) {
    chip.setAttribute('aria-pressed', 'false');
    chip.onclick = () => {
      for (const c of root.querySelectorAll('#aid-presets .aid-pill')) {
        c.setAttribute('aria-pressed', String(c === chip));
        c.classList.toggle('is-on', c === chip);
      }
      urlEl.value = chip.dataset.url || '';
      modelEl.value = chip.dataset.model || '';
      if (/openrouter\.ai/i.test(urlEl.value) && !keyEl.value.trim()) {
        keyEl.focus();
        setStatus('已选 ' + chip.textContent + '，如需修改密钥请在右侧粘贴并保存。', false);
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
      cfgStatus.textContent = data.model + (data.hasKey ? ' · 已存密钥' : '');
      cfgBox.open = false;
      api.toast('模型配置已持久化保存');
    } catch (e) { setStatus(e.message, true); api.toast(e.message); }
  };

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
    modelCountEl.textContent = filtered.length + '/' + scannedModels.length + '（免' + freeTotal + '）';
    modelListEl.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'aid-hint';
      empty.style.padding = '6px';
      empty.textContent = '无匹配模型';
      modelListEl.appendChild(empty);
      return;
    }
    const cur = modelEl.value.trim();
    for (const m of filtered.slice(0, 120)) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'aid-model-item' + (m.id === cur ? ' is-selected' : '');
      item.title = m.id;
      item.setAttribute('aria-pressed', String(m.id === cur));
      const left = document.createElement('span');
      left.className = 'aid-model-id';
      left.textContent = m.id;
      const right = document.createElement('span');
      right.className = 'aid-model-tags';
      if (m.isFree) {
        const b = document.createElement('span');
        b.className = 'aid-tag-free';
        b.textContent = '免费';
        right.appendChild(b);
      }
      const c = fmtCtx(m.contextLength);
      if (c) { const s = document.createElement('span'); s.className = 'aid-tag-ctx'; s.textContent = c; right.appendChild(s); }
      item.append(left, right);
      item.onclick = () => {
        modelEl.value = m.id;
        renderScannedModels();
        setStatus('已选用模型：' + m.id, false);
      };
      modelListEl.appendChild(item);
    }
  }

  scanBtn.onclick = async () => {
    if (!urlEl.value.trim()) { api.toast('请先填写或选择 API 地址'); return; }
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
      api.toast('发现 ' + data.total + ' 个模型（免费 ' + data.freeCount + ' 个）');
    } catch (e) { setStatus(e.message, true); api.toast(e.message); }
    finally { scanBtn.disabled = false; scanBtn.textContent = '扫描可用模型'; }
  };
  modelFilter.oninput = api.core.debounce(renderScannedModels);
  modelFreeChk.onchange = renderScannedModels;
  q('#aid-model-close').onclick = () => { modelDrawer.hidden = true; };

  return { loadConfig, values: () => ({
    baseURL: urlEl.value.trim() || undefined, model: modelEl.value.trim() || undefined,
    apiKey: keyEl.value.trim() || undefined
  }) };
}
