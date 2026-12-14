import { HZ, windowLabel } from './cues.js';

const statuses = {
  pending: '待配音', fit: '贴合', shrink: '待微缩',
  shrunk: '已自动微缩', borrow: '已借位', over: '超时需精简'
};

export function editor(root, api, { rerecord, edit, seek, shorten }) {
  const { el } = api.core;
  const list = root.querySelector('#vd-list');
  const fold = root.querySelector('#vd-fold');
  const caption = root.querySelector('#vd-caption');
  let rows = [], current, folded = false;

  function voices() {
    const options = api.getVoices();
    for (const { cue, select } of rows) {
      select.replaceChildren(el('option', { value: '' }, '默认音色'),
        ...options.map(v => el('option', { value: v.id }, v.metadata?.display_name || v.id)));
      if (cue.voiceId && !options.some(v => v.id === cue.voiceId)) {
        select.append(el('option', { value: cue.voiceId }, '音色已移除 · 请选择'));
      }
      select.value = cue.voiceId;
    }
  }

  function collapse(row, close) {
    row.body.hidden = close;
    row.toggle.setAttribute('aria-expanded', String(!close));
    row.toggle.textContent = close ? '▸ ' + row.cue.text : '▾ ' + (row.cue.original ? '原文与配音译文' : '配音台词');
  }
  fold.onclick = () => {
    folded = !folded;
    for (const row of rows) collapse(row, folded);
    fold.textContent = folded ? '全部展开' : '全部折叠';
  };

  function rowFor(cue, index) {
    const label = '第 ' + (index + 1) + ' 句';
    const badge = el('span', { class: 'vd-badge' });
    const jump = el('button', { class: 'vd-seek', title: '定位到' + label,
      onclick: () => seek(cue.startMs / 1000) }, (index + 1) + ' · ' + windowLabel(cue));
    const toggle = el('button', { class: 'vd-toggle', title: '展开或折叠' + label });
    const select = el('select', { class: 'vd-voice', 'aria-label': label + '角色音色' });
    const instruction = el('input', { class: 'vd-instruction', placeholder: '语气，如轻声', maxlength: 300, 'aria-label': label + '语气提示' });
    const text = el('textarea', { class: 'vd-translation', rows: 2, maxlength: 1000, 'aria-label': label + '配音译文' });
    text.value = cue.text;
    instruction.value = cue.instruction;
    const reduce = el('button', { class: 'btn btn-sm vd-shorten', onclick: () => shorten([index]) }, 'AI 缩句贴合');
    reduce.hidden = true;
    const record = el('button', { class: 'btn btn-sm vd-rerecord', onclick: () => rerecord(index) }, '录制');
    const body = el('div', { class: 'vd-edit' }, cue.original ? el('div', { class: 'vd-reference' }, cue.original) : null,
      text, el('div', { class: 'vd-fields' }, select, instruction, record));
    const node = el('div', { class: 'vd-row' }, el('div', { class: 'vd-bar' }, jump, cue.role || '', badge, reduce), toggle, body);
    const row = { node, toggle, body, select, badge, reduce, record, cue };
    toggle.onclick = () => { seek(cue.startMs / 1000); collapse(row, !body.hidden); };
    select.onchange = () => edit(index, 'voiceId', select.value);
    text.oninput = () => edit(index, 'text', text.value);
    instruction.oninput = () => edit(index, 'instruction', instruction.value);
    collapse(row, folded);
    return row;
  }

  function paint(index, plan) {
    const { cue, node, badge, record } = rows[index];
    record.textContent = cue.raw ? '重录' : '录制';
    rows[index].reduce.hidden = plan.state !== 'over';
    node.dataset.state = plan.state;
    badge.textContent = (cue.raw ? (cue.raw.length / HZ).toFixed(2) + 's · ' : '') + statuses[plan.state];
    badge.title = plan.state === 'over' ? '精简台词后重录，或允许借用下一句前的静音。短于 150 ms 的片段不做微缩。' : '';
  }

  function position(seconds, plans) {
    const ms = Math.round(seconds * 1000);
    const next = rows.find((row, i) => row.cue.startMs <= ms && ms < (plans[i]?.endMs ?? row.cue.endMs));
    if (next !== current) {
      current?.node.classList.remove('is-current');
      next?.node.classList.add('is-current');
      current = next;
    }
    const text = next ? [next.cue.original, next.cue.text].filter(Boolean).join('\n') : '';
    if (caption.textContent !== text) caption.textContent = text;
  }

  return {
    voices, position, paint,
    reveal(index) {
      collapse(rows[index], false);
      rows[index].node.scrollIntoView({ block: 'nearest' });
    },
    populate(cues) {
      rows = cues.map(rowFor);
      voices();
      list.replaceChildren(...rows.map(row => row.node));
      list.scrollTop = 0;
      fold.disabled = false;
    },
    lock(busy) {
      for (const control of list.querySelectorAll('textarea, input, select, .vd-rerecord, .vd-shorten')) control.disabled = busy;
    }
  };
}
