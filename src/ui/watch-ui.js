'use strict';

window.VoiceTrackWatch = (() => {
  const { api, el, modal, confirmDialog } = VoiceTrackCore;
  const fields = {};
  const button = (id, text, onclick, primary = false) => el('button', {
    id, type: 'button', class: 'btn btn-sm' + (primary ? ' btn-primary' : ''), onclick
  }, text);
  const check = (key, label) => {
    fields[key] = el('input', { type: 'checkbox', id: 'watch-' + key });
    return el('label', {}, fields[key], ' ' + label);
  };
  const option = ([value, label]) => el('option', { value }, label);
  const select = (key, label, choices) => {
    fields[key] = el('select', { id: 'watch-' + key, style: 'width:100%;min-width:0' }, choices.map(option));
    return el('label', { style: 'min-width:0;display:grid;gap:5px' }, label, fields[key]);
  };
  const status = el('div', { id: 'watch-status', role: 'status' });
  const message = el('div', { role: 'alert', style: 'overflow-wrap:anywhere' });
  const list = el('tbody');
  const saveButton = button('watch-save', '保存设置', save, true);
  const stopButton = button('watch-stop', '立即暂停', stop);
  let saved, timer, revision = 0, lastHistory;
  function folder(key, label) {
    const input = fields[key] = el('input', { id: 'watch-' + key, type: 'text', placeholder: '请选择已有的本机目录',
      'aria-label': label, style: 'width:100%;min-width:0' });
    const pick = button('watch-pick-' + key, '选择目录', async () => {
      const current = revision;
      pick.disabled = true;
      try {
        const { folder } = await api.json('/local/watch/pick', { method: 'POST' });
        if (current === revision && folder) input.value = folder;
      } catch (error) { message.textContent = error.message; }
      finally { pick.disabled = false; }
    });
    pick.setAttribute('aria-label', '选择' + label);
    return el('div', {}, el('label', { for: input.id }, label),
      el('div', { style: 'display:grid;grid-template-columns:1fr auto;gap:8px;margin-top:5px' }, input, pick));
  }
  const controls = el('fieldset', { style: 'display:grid;min-width:0;gap:14px;border:0;margin:0;padding:0' },
    check('enabled', '应用运行时自动处理文稿'),
    folder('inputDir', '输入目录'), folder('outputDir', '输出目录'),
    el('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px' },
      select('castSheetName', '剧组表', [['', '使用默认音色']]),
      select('mode', '识别方式', [['dialogue', '小说对话'], ['script', '角色剧本']]),
      select('format', '成片格式', [['wav', 'WAV'], ['mp3', 'MP3']]),
      select('masterPreset', '母带', [['raw', '原声'], ['audiobook', '有声书'], ['podcast', '播客']]),
      select('tone', '音色倾向', [['neutral', '自然'], ['warm', '温暖'], ['clear', '清晰']]),
      select('pauseMs', '句间停顿', [0, 250, 500, 1000].map(n => [n, n + ' 毫秒']))),
    el('div', { class: 'btn-row' }, check('deEss', '减弱齿音'), check('includeSpeakers', '字幕保留角色名')));
  const dialog = el('dialog', { id: 'watch-modal', class: 'modal', 'aria-labelledby': 'watch-title', hidden: true },
    el('div', { class: 'modal-box help-box' },
      el('header', { class: 'modal-head' }, el('h2', { class: 'modal-title', id: 'watch-title' }, '自动化热文件夹'),
        button('watch-close', '关闭', () => modal.close(dialog))),
      el('div', { class: 'modal-body', style: 'display:grid;gap:14px' }, status,
        el('p', { class: 'api-hint' }, '仅选专用目录，输入和输出不能嵌套。开启后会处理已有及新放入的 TXT、MD、DOCX、EPUB（每份最多 10 MiB、10 万字）。成功后原稿移入 processed，失败移入 failed。'),
        controls,
        el('div', { class: 'api-hint' }, '应用发音词典，输出音频和 SRT，并同步保存到成品库。更改规则会中断当前合成，未处理原稿将重新排队。'),
        el('table', { style: 'width:100%;text-align:left;overflow-wrap:anywhere' },
          el('caption', { style: 'text-align:left;margin-bottom:6px' }, '本次运行 · 最近记录'),
          el('thead', {}, el('tr', {}, ['时间', '文稿', '结果'].map(label => el('th', { scope: 'col' }, label)))), list)),
      el('footer', { class: 'modal-foot' }, message, stopButton, saveButton)));
  document.body.append(dialog);
  document.getElementById('watch-open')?.addEventListener('click', open);

  function render(data) {
    const labels = { paused: '已暂停', watching: '监控中', running: '正在合成', waiting: '等待引擎空闲', unavailable: '目录不可用' };
    status.textContent = [labels[data.status], '已处理 ' + data.processed + ' 个文件', '失败 ' + data.failed,
      '当前队列 ' + data.queued, data.error].filter(Boolean).join(' · ');
    stopButton.hidden = !data.config.enabled;
    if (saved?.enabled && !data.config.enabled) fields.enabled.checked = saved.enabled = false;
    const version = data.history[0]?.time || 0;
    if (lastHistory === version) return;
    lastHistory = version;
    list.replaceChildren(...(data.history.length ? data.history.map(item => el('tr', {},
      el('td', { style: 'white-space:nowrap' }, new Date(item.time).toLocaleTimeString()),
      el('td', {}, item.name), el('td', {}, item.failed ? item.error : '已归档')))
      : [el('tr', {}, el('td', { colspan: 3, class: 'api-hint' }, '暂无记录。可先放入一份短文稿试用。'))]));
  }
  function lock(state) {
    controls.disabled = saveButton.disabled = stopButton.disabled = state;
  }
  async function refresh(current) {
    try {
      const data = await api.json('/local/watch');
      if (current === revision) render(data);
    } catch { if (current === revision) status.textContent = '状态刷新失败，正在重试…'; }
    if (current === revision) timer = setTimeout(() => refresh(current), 1500);
  }
  async function open() {
    if (dialog.open) return;
    modal.close(document.getElementById('help-modal'));
    const current = ++revision;
    modal.open(dialog, () => { ++revision; clearTimeout(timer); });
    status.textContent = '正在读取本机规则…';
    message.textContent = '';
    stopButton.hidden = true;
    lock(true);
    try {
      const [data, sheets] = await Promise.all([api.json('/local/watch'), api.json('/local/cast-sheets')]);
      if (current !== revision) return;
      saved = data.config;
      const choices = [['', '使用默认音色'], ...sheets.map(({ name }) => [name, name])];
      if (saved.castSheetName && !sheets.some(s => s.name === saved.castSheetName)) {
        choices.push([saved.castSheetName, '已失效 · ' + saved.castSheetName]);
      }
      fields.castSheetName.replaceChildren(...choices.map(option));
      for (const [key, field] of Object.entries(fields)) {
        if (field.type === 'checkbox') field.checked = saved[key];
        else field.value = saved[key];
      }
      render(data);
      lock(false);
      timer = setTimeout(() => refresh(current), 1500);
    } catch (error) { if (current === revision) status.textContent = '无法读取规则，请重新打开。' + error.message; }
  }
  async function submit(config) {
    clearTimeout(timer);
    const current = ++revision;
    lock(true);
    try {
      const result = await api.json(config ? '/local/watch' : '/local/watch/stop',
        config ? { method: 'PUT', json: config } : { method: 'POST' });
      if (current !== revision) return;
      saved = result.config;
      fields.enabled.checked = saved.enabled;
      render(result);
      message.textContent = config ? '已保存' : '已暂停，未完成的原稿留在输入目录。';
    } catch (error) { if (current === revision) message.textContent = error.message; }
    finally {
      if (current === revision) {
        lock(false);
        timer = setTimeout(() => refresh(current), 1500);
      }
    }
  }
  async function save() {
    const config = {};
    for (const [key, field] of Object.entries(fields)) {
      config[key] = field.type === 'checkbox' ? field.checked : field.value.trim();
    }
    config.pauseMs = Number(config.pauseMs);
    if (config.enabled && (!config.inputDir || !config.outputDir)) {
      message.textContent = '请先指定输入和输出目录。';
      return;
    }
    if (config.enabled && (!saved.enabled || saved.inputDir !== config.inputDir || saved.outputDir !== config.outputDir)) {
      if (!await confirmDialog({ title: '开启自动处理并移动原稿？', confirmText: '开启监控',
        message: '会处理「' + config.inputDir + '」中已有和新增的支持文稿，并把原稿移入 processed 或 failed。请选择专用目录。' })) return;
    }
    await submit(config);
  }
  function stop() { return submit(null); }
  return { open };
})();
