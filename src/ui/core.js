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

  return { api, bus, el, esc, toast, confirmDialog, blobRegistry, debounce, modal };
})();
if (typeof window !== 'undefined') window.VoiceTrackCore = VoiceTrackCore;
if (typeof module === 'object' && module.exports) module.exports = VoiceTrackCore;
