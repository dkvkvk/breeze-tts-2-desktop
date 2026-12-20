'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const dialog = $('lexicon-dialog');
  const form = $('lexicon-form');
  const input = $('lexicon-preview');
  const spoken = $('lexicon-spoken');
  const status = $('lexicon-status');
  const fileInput = $('lexicon-file');
  const endpoint = '/local/lexicon';
  let entries = [];
  let editing = '';
  let timer;
  let previewVersion = 0;

  async function request(route = '', method = 'GET', data) {
    const response = await fetch(endpoint + route, {
      method,
      headers: data === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }

  function preview() {
    const version = ++previewVersion;
    clearTimeout(timer);
    if (!input.value) {
      spoken.textContent = '';
      return;
    }
    timer = setTimeout(async () => {
      try {
        const result = await request('/preview', 'POST', { text: input.value });
        if (version === previewVersion) {
          const before = [...result.original];
          const after = [...result.spoken];
          let prefix = 0;
          let suffix = 0;
          while (prefix < before.length && before[prefix] === after[prefix]) prefix++;
          while (suffix + prefix < Math.min(before.length, after.length) && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
          const end = after.length - suffix;
          const changedText = after.slice(prefix, end).join('');
          spoken.replaceChildren(after.slice(0, prefix).join(''), changedText ? VoiceTrackCore.el('mark', {}, changedText) : '', after.slice(end).join(''));
        }
      } catch (error) {
        if (version === previewVersion) spoken.textContent = error.message;
      }
    }, 150);
  }

  function edit(entry) {
    editing = entry?.id || '';
    form.reset();
    if (!entry) return;
    for (const field of form.elements) {
      if (!field.name) continue;
      if (field.type === 'checkbox') field.checked = entry[field.name];
      else field.value = entry[field.name];
    }
    form.elements.pattern.focus();
  }

  function button(label, handler) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'btn btn-sm';
    element.textContent = label;
    element.onclick = handler;
    return element;
  }

  function render() {
    const term = $('lexicon-search').value.trim().toLowerCase();
    const rows = entries.filter(entry => [entry.pattern, entry.replacement, entry.note].some(value => String(value || '').toLowerCase().includes(term))).map(entry => {
      const row = document.createElement('li');
      const text = document.createElement('span');
      text.textContent = entry.pattern + ' → ' + entry.replacement + (entry.enabled ? '' : '（已停用）');
      row.append(text, button('编辑', () => edit(entry)), button('删除', () => update('/' + entry.id, 'DELETE')));
      return row;
    });
    if (!rows.length) rows.push(VoiceTrackCore.el('li', { class: 'lib-empty' },
      entries.length ? '未找到匹配的词条。' : '词典为空。可以添加词条或导入常用模板。'));
    $('lexicon-count').textContent = entries.length + ' 条';
    $('lexicon-list').replaceChildren(...rows);
  }
  $('lexicon-search').oninput = VoiceTrackCore.debounce(render);

  async function update(route, method = 'GET', payload) {
    try {
      entries = await request(route, method, payload);
      if (method !== 'GET') edit();
      render();
      preview();
      if (method && method !== 'GET') VoiceTrackCore.bus.emit('lexicon:changed', entries);
      status.textContent = method === 'GET' ? '' : '已保存词典。';
    } catch (error) {
      status.textContent = error.message;
    }
  }

  $('lexicon-open').onclick = () => { VoiceTrackCore.modal.open(dialog); update(); };
  $('lexicon-close').onclick = () => VoiceTrackCore.modal.close(dialog);
  $('lexicon-new').onclick = () => edit();
  $('lexicon-templates').onclick = () => update('/templates', 'POST', {});
  $('lexicon-import').onclick = () => fileInput.click();
  $('lexicon-export').onclick = () => downloadBlob(
    new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' }), 'lexicon.json');
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file || !await VoiceTrackCore.confirmDialog({ message: '用所选词典替换当前所有词条？', danger: true })) return;
    try {
      if (file.size > 1024 * 1024) throw new Error('JSON 文件不能超过 1 MB。');
      await update('', 'PUT', JSON.parse(await file.text()));
    } catch (error) {
      status.textContent = error.message;
    }
  };
  form.onsubmit = event => {
    event.preventDefault();
    const payload = Object.fromEntries(Array.from(form.elements).filter(field => field.name)
      .map(field => [field.name, field.type === 'checkbox' ? field.checked : field.value]));
    update(editing ? '/' + editing : '', editing ? 'PATCH' : 'POST', payload);
  };
  input.oninput = preview;
});
