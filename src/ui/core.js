'use strict';

const VoiceTrackCore = (() => {
  const listeners = new Map();
  const bus = {
    on(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
      return () => bus.off(type, listener);
    },
    off(type, listener) {
      const group = listeners.get(type);
      if (group?.delete(listener) && !group.size) listeners.delete(type);
    },
    emit(type, detail) {
      for (const listener of [...(listeners.get(type) || [])]) listener(detail);
    }
  };

  async function api(url, options = {}) {
    const { json, ...init } = options;
    if (json !== undefined) {
      init.headers = new Headers(init.headers);
      init.headers.set('Content-Type', 'application/json');
      init.body = JSON.stringify(json);
    }
    const response = await fetch(url, init);
    if (!response.ok) {
      const message = await response.text().catch(() => '');
      let detail;
      try { detail = JSON.parse(message); } catch { /* Non-JSON response. */ }
      throw Object.assign(new Error(detail?.error || detail?.message || message.slice(0, 180) || '请求失败（HTTP ' + response.status + '）'),
        { status: response.status, detail });
    }
    return response;
  }
  api.json = (url, options) => api(url, options).then(res => res.json());

  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  function icon(name) {
    const paths = {
      wave:'M2 6v4m3-7v10m3-12v14m3-11v8m3-6v4',
      mic:'M6 4a2 2 0 0 1 4 0v4a2 2 0 1 1-4 0zM3 7a5 5 0 0 0 10 0M8 12v3m-3 0h6',
      sheet:'M3 1h6l4 4v10H3zM9 1v4h4M6 8h4m-4 3h4',
      users:'M6 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6M1 14c0-6 10-6 10 0zM11 2q5 3 0 6m1 2q3 1 3 4',
      layers:'M1 5l7-4 7 4-7 4zM1 8l7 4 7-4M1 11l7 4 7-4',
      case:'M2 5h12v9H2zM6 5V2h4v3M2 9h12M5 8v2m6-2v2',
      settings:'M8 2l2 1 2-.2 1.6 2.5-.4 2 1 1.9-1.6 3-2 .1-1.3 1.9H6.7l-1.3-1.9-2-.1-1.6-3 1-1.9-.4-2L4 2.8l2 .2zM11 8a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
      collapse:'M7 3L2 8l5 5m7-10L9 8l5 5',
      plus:'M8 2v12M2 8h12',
      help:'M15 8A7 7 0 1 1 1 8a7 7 0 1 1 14 0M6 6a2 2 0 1 1 3 2q-1 .5-1 1.5M8 12v.1',
      tasks:'M6 3H2v12h12V3h-4M6 2h4v3H6zM5 9l2 2 4-4',
      convert:'M2 5q4-5 11 0h-3m3 0V2M14 11q-4 5-11 0h3m-3 0v3M6 7v2m2-3v4m2-3v2',
      movie:'M2 6h12v8H2zM2 6l-.7-3L13 1l.6 3zM5 3l2 2m2-3 2 2M7 8l3 2-3 2z',
      mix:'M3 1v4m0 3v7M8 1v8m0 3v3M13 1v2m0 3v9M1.5 5h3v3h-3zM6.5 9h3v3h-3zM11.5 3h3v3h-3z',
      video:'M1 2h14v12H1zM4 2v12m8-12v12M7 6l3 2-3 2z',
      book:'M8 4Q5 2 1 3v10q4-1 7 1 3-2 7-1V3q-4-1-7 1v10',
      type:'M1 13L5 3l4 10M3 9h4M10 4h5m-4 4h4m-3 4h3',
      phones:'M2 10V8a6 6 0 0 1 12 0v2M1 9h3v5H1zm11 0h3v5h-3z',
      pin:'M3 9l4-2 2-5 5 5-5 2-2 4zM5 11l-4 4',
      grid:'M2 2h5v5H2zm7 0h5v5H9zM2 9h5v5H2zm7 0h5v5H9z',
      list:'M2 3h.3M5 3h9M2 8h.3M5 8h9M2 13h.3M5 13h9',
      search: 'M10.7 10.7l3.2 3.2M12 7a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
      play: 'M5 3l8 5-8 5z',
      pause: 'M5.5 3.5v9m5-9v9',
      star: 'm8 1.8 1.9 4 4.4.5-3.2 3  .9 4.4L8 11.6l-4 2.1.9-4.4-3.2-3 4.4-.5z',
      folder: 'M2 5V3h4l1.5 2H14v7.5H2z',
      trash: 'M2 4h12M6 4V2h4v2m3 0-.7 10H3.7L3 4m3 3v4m4-4v4',
      refresh: 'M13 6A5.5 5.5 0 1 0 13 10m.3-7V6H10',
      theme: 'M13 9.5A5.8 5.8 0 0 1 6.5 3 5.5 5.5 0 1 0 13 9.5'
    };
    const ns = 'http://www.w3.org/2000/svg';
    const node = document.createElementNS(ns, 'svg');
    for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', width: '16', height: '16',
      'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) node.setAttribute(key, value);
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', paths[name] || '');
    node.append(path);
    return node;
  }

  function labelIconButton(button, label) {
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
    return button;
  }

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key.startsWith('on')) {
        if (typeof value === 'function') node.addEventListener(key.slice(2), value);
      } else if (key !== 'innerHTML' && key !== 'outerHTML' && key !== 'srcdoc') {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    node.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false));
    return node;
  }

  function toast(message, options = {}) {
    if (typeof options === 'number') options = { duration: options };
    const dialog = document.querySelector('dialog:modal:focus-within') || document.querySelector('dialog:modal');
    let stack = document.getElementById('toast');
    if (dialog) {
      stack = dialog.querySelector(':scope > .toast');
      if (!stack) {
        stack = el('div', { class: 'toast', 'aria-live': 'polite' });
        dialog.append(stack);
        dialog.addEventListener('close', () => stack.remove(), { once: true });
      }
    }
    if (!stack) return;
    const { type = 'info', duration = 2600, actionLabel, onAction } = options;
    const item = el('div', { class: 'notice notice-' + type }, el('span', {}, String(message)));
    if (actionLabel && onAction) item.append(el('button', { type: 'button', class: 'btn btn-sm', onclick: () => { onAction(); item.remove(); } }, actionLabel));
    while (stack.children.length >= 4) stack.firstElementChild.remove();
    stack.append(item);
    stack.hidden = false;
    setTimeout(() => {
      item.remove();
      stack.hidden = !stack.children.length;
    }, duration);
  }

  let nextDialog = Promise.resolve();
  function ask({ title, message, confirmText = '确定', cancelText = '取消', danger, input, value = '' }) {
    const previous = document.activeElement;
    return new Promise(resolve => {
      const field = input ? el('input', { 'aria-label': input, placeholder: input, maxlength: '80', value }) : null;
      const dialog = el('dialog', { class: 'panel core-dialog', 'aria-label': title || '请确认' },
        el('form', { method: 'dialog' }, el('h2', {}, title || '请确认'), el('p', {}, message || ''), field,
          el('footer', {},
            el('button', { type: 'submit', value: 'cancel', class: 'btn', autofocus: !field }, cancelText),
            el('button', { type: 'submit', value: 'confirm', class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary') }, confirmText))));
      dialog.addEventListener('close', () => {
        const accepted = dialog.returnValue === 'confirm';
        dialog.remove();
        if (previous?.isConnected) previous.focus();
        resolve(input ? accepted ? field.value.trim() : '' : accepted);
      }, { once: true });
      document.body.append(dialog);
      dialog.showModal();
      field?.focus();
    });
  }
  function confirmDialog(options) {
    const result = nextDialog.then(() => ask(typeof options === 'string' ? { message: options } : options));
    nextDialog = result.catch(() => {});
    return result;
  }

  const urls = new Map();
  const blobRegistry = {
    create(blob, scope) {
      const url = URL.createObjectURL(blob);
      urls.set(url, scope);
      return url;
    },
    revoke(url) {
      if (urls.delete(url)) URL.revokeObjectURL(url);
    },
    clear(scope) {
      for (const [url, owner] of urls) if (owner === scope) blobRegistry.revoke(url);
    }
  };

  const initializedDialogs = new WeakSet();
  const dialogClosures = new WeakMap();
  const modal = {
    open(dialog, onClose) {
      if (dialog.open) return;
      const previous = document.activeElement;
      if (!initializedDialogs.has(dialog)) {
        initializedDialogs.add(dialog);
        dialog.addEventListener('close', () => {
          // A queued close can arrive after another guide has reopened this dialog.
          if (dialog.open) return;
          const finish = dialogClosures.get(dialog);
          dialogClosures.delete(dialog);
          finish?.();
        });
        dialog.addEventListener('click', event => {
          if (event.target !== dialog) return;
          const bounds = dialog.getBoundingClientRect();
          if (event.clientX < bounds.left || event.clientX > bounds.right ||
              event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
        });
      }
      dialogClosures.set(dialog, () => {
        dialog.hidden = true;
        onClose?.();
        if (previous?.isConnected) previous.focus();
      });
      dialog.hidden = false;
      dialog.showModal();
    },
    close(dialog) {
      if (!dialog?.open) return;
      dialog.hidden = true;
      dialog.close();
    }
  };

  function debounce(callback, delay = 150) {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => callback(...args), delay);
    };
  }

  // No persistent queue or global Blob URLs. Each receiver is scoped to one mounted workbench.
  const receivers = new Map(), delivering = new Set();
  const handoff = {
    receive(page, handler) {
      receivers.set(page, handler);
      return () => { if (receivers.get(page) === handler) receivers.delete(page); };
    },
    async send(page, payload) {
      if (!receivers.has(page)) throw Error('请先在插件管理启用目标工作台。');
      if (delivering.has(page)) throw Error('请等待上一项接力完成。');
      if (Array.isArray(payload)) {
        if (!payload.length || payload.length > 33 || payload.some(f => !(f instanceof Blob)) ||
            payload.reduce((n, f) => n + f.size, 0) > 160 * 1048576) throw Error('接力文件数量或体积超出限制。');
      } else if (page !== 'outputs' || !/^[a-z0-9-]{8,48}$/.test(payload?.id || '')) throw Error('接力内容无效。');
      delivering.add(page);
      try { await receivers.get(page)(payload); }
      finally { delivering.delete(page); }
    }
  };
  function subtitleMenu(source, name, extra = []) {
    const formats = [['ass', 'ASS 角色配色'], ['vtt', 'WebVTT'], ['lrc', 'LRC 歌词'], ['txt', 'Audacity 标签'],
      ...[25, 24, 30].map(fps => ['edl-' + fps, 'CMX 标记 · ' + fps + ' fps'])];
    const menu = el('select', { class: 'delivery-menu btn btn-sm', 'aria-label': name + ' · 交付与接力' },
      new Option(extra.length ? '接力 / 交付' : '专业字幕', ''),
      ...extra.map(([id, text]) => new Option(text, id)),
      ...(source ? formats.map(([id, text]) => new Option(text, id)) : []));
    menu.onchange = async () => {
      const selected = menu.value;
      if (!selected) return;
      menu.value = '';
      const action = extra.find(([id]) => id === selected);
      try {
        if (action) return await action[2]();
        const [format, fps = 25] = selected.split('-');
        const body = await source();
        const result = await api('/local/subtitles?format=' + format + '&fps=' + fps, { method: 'POST', body });
        downloadBlob(await result.blob(), name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') + '.' + format);
      } catch (err) { toast(err.message); }
    };
    return menu;
  }
  async function quickSave(blob, filename) {
    const name = filename.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[. ]+/, '_');
    const { folder } = await api.json('/local/export');
    if (!folder) return downloadBlob(blob, name);
    const result = await api.json('/local/export/save?name=' + encodeURIComponent(name), { method: 'POST', body: blob });
    toast('已保存：' + result.name);
  }
  return { api, bus, el, quickSave, handoff, subtitleMenu, esc, icon, labelIconButton, toast, confirmDialog, blobRegistry, debounce, modal };
})();
if (typeof window !== 'undefined') window.VoiceTrackCore = VoiceTrackCore;
if (typeof module === 'object' && module.exports) module.exports = VoiceTrackCore;
