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
    const stack = document.getElementById('toast');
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
  const modal = {
    open(dialog, onClose) {
      if (dialog.open) return;
      const previous = document.activeElement;
      if (!initializedDialogs.has(dialog)) {
        initializedDialogs.add(dialog);
        dialog.addEventListener('click', event => {
          if (event.target !== dialog) return;
          const bounds = dialog.getBoundingClientRect();
          if (event.clientX < bounds.left || event.clientX > bounds.right ||
              event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
        });
      }
      dialog.addEventListener('close', () => {
        dialog.hidden = true;
        onClose?.();
        if (previous?.isConnected) previous.focus();
      }, { once: true });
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

  return { api, bus, el, esc, icon, labelIconButton, toast, confirmDialog, blobRegistry, debounce, modal };
})();
if (typeof window !== 'undefined') window.VoiceTrackCore = VoiceTrackCore;
if (typeof module === 'object' && module.exports) module.exports = VoiceTrackCore;
