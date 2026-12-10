'use strict';

function bindCommandPalette({ switchTab }) {
  const { el, modal, icon } = VoiceTrackCore;
  const dialog = $('command-dialog');
  const input = $('command-search');
  const matches = $('command-results');
  const pageNames = {
    chapter: '整篇配音 zhengpian peiyin chapter zp',
    design: '快速配音 kuaisu peiyin quick ks',
    library: '音色库 yinseku voices ysk',
    outputs: '成品库 chengpinku outputs cpk',
    convert: '变声转换 biansheng conversion bs'
  };
  const primary = { chapter: 'chapter-go', longform: 'b-go', design: 'd-go', clone: 'c-go', direct: 'r-go',
    convert: 'v-go', 'plugin:ai-director': 'aid-auto-all' };
  const commands = [
    ['发音词典', 'fayin cidian fycd lexicon dictionary', 'lexicon-open'],
    ['插件中心', 'chajian cj plugins', 'plugins-open'],
    ['模型管理', 'moxing mx models', 'model-open'],
    ['接口说明', 'jiekou jk api', 'api-open'],
    ['诊断日志', 'zhenduan rizhi zd diagnostics logs', 'diagnostics-open'],
    ['开始箭头引导', 'yindao yd guide tour help', 'onboard-help'],
    ['新建章节', 'xinjian zhangjie new chapter', () => { switchTab('chapter'); $('chapter-new').click(); }],
    ['新建 AI 导演工程', 'xinjian daoyan new director project', () => { switchTab('plugin:ai-director'); $('aid-project-new').click(); }],
    ['浅色纸感', 'qianse zhi gan light paper', () => VoiceTrackTheme.set('paper')],
    ['深色工作室', 'shense gongzuoshi dark studio', () => VoiceTrackTheme.set('dark')],
    ['主题跟随系统', 'zhuti xitong system theme auto', () => VoiceTrackTheme.set('system')]
  ];
  let index = 0;
  function render() {
    const nav = [...document.querySelectorAll('.nav-item[data-tab]:not([hidden])')].filter(button => !button.closest('[hidden]'));
    const candidates = nav.map(button => [button.textContent, pageNames[button.dataset.tab] ||
      button.dataset.tab + (button.dataset.tab === 'plugin:ai-director' ? ' daoyan aidy ai director' : ''), () => button.click()]);
    candidates.push(...commands.filter(([name, , action]) => typeof action === 'string' ? $(action) :
      !name.includes('AI 导演') || $('aid-project-new')));
    const terms = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const fuzzy = (term, candidate) => {
      if (candidate.includes(term)) return true;
      let position = 0;
      for (const letter of candidate) if (letter === term[position]) position++;
      return position === term.length;
    };
    const items = candidates.filter(([title, words]) => terms.every(term => fuzzy(term, (title + ' ' + words).toLowerCase())));
    matches.replaceChildren(...items.map(([title, , action], i) => el('button', {
      type: 'button', class: 'command-item', tabindex: '-1', id: 'command-item-' + i,
      onclick: () => {
        modal.close(dialog);
        setTimeout(() => typeof action === 'function' ? action() : $(action)?.click(), 0);
      }
    }, title)));
    if (!items.length) matches.append(el('p', { class: 'lib-empty' }, '未找到匹配的命令。'));
    select(0);
  }
  function select(position) {
    const rows = [...matches.querySelectorAll('button')];
    if (!rows.length) { input.removeAttribute('aria-activedescendant'); return; }
    index = (position + rows.length) % rows.length;
    rows.forEach((row, i) => row.classList.toggle('is-selected', i === index));
    input.setAttribute('aria-activedescendant', rows[index].id);
    rows[index].scrollIntoView({ block: 'nearest' });
  }
  function open() {
    if (dialog.open) return modal.close(dialog);
    if (document.querySelector('dialog[open]')) return;
    input.value = '';
    modal.open(dialog);
    render();
    input.focus();
  }

  $('command-open').prepend(icon('search'));
  $('command-open').onclick = open;
  $('command-close').onclick = () => modal.close(dialog);
  input.oninput = render;
  input.onkeydown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      select(index + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      matches.querySelectorAll('button')[index]?.click();
    }
  };
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.altKey) return;
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key.toLowerCase() === 'k' && !event.repeat) {
      event.preventDefault();
      open();
    } else if (!document.querySelector('dialog[open]') && !(window.VoiceTrackTour?.isActive())) {
      if (event.key === 'F1') {
        event.preventDefault();
        $('onboard-help').click();
      } else if (modifier && event.key === 'Enter' && !event.repeat) {
        const page = document.querySelector('[data-panel]:not([hidden])')?.dataset.panel;
        const action = document.getElementById(primary[page]);
        if (action && !action.disabled && action.getClientRects().length) {
          event.preventDefault();
          action.click();
        }
      }
    }
  });
}
