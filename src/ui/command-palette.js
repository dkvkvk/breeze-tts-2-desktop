'use strict';

function bindCommandPalette({ switchTab }) {
  const { el, modal, icon } = VoiceTrackCore;
  const dialog = $('command-dialog');
  const input = $('command-search');
  const matches = $('command-results');
  const pageNames = {
    tools: '工具箱 toolbox gongju', chapter: '整篇配音 zhengpian peiyin chapter zp',
    design: '快速配音 kuaisu peiyin quick ks',
    library: '音色库 yinseku voices ysk',
    outputs: '成品库 chengpinku outputs cpk',
    convert: '变声转换 biansheng conversion bs'
  };
  const primary = { chapter: 'chapter-go', longform: 'b-go', design: 'd-go', clone: 'c-go', direct: 'r-go',
    convert: 'v-go', 'plugin:ai-director': 'aid-auto-all' };
  function pluginFocus(id, control) {
    const field = document.getElementById(control);
    if (!field) return $('plugins-open').click();
    switchTab('plugin:' + id);
    if (control === 'vdp-batch-mode') {
      field.value = 'matrix';
      field.dispatchEvent(new Event('change'));
    }
    if (control === 'els-dictation') {
      if (field.closest('[hidden]')) {
        $('els-script')?.focus();
        VoiceTrackCore.toast('请先生成听力音频，再在播放器中开启「挖空听写」。');
        return;
      }
      if (!field.checked) field.click();
    }
    for (let group = field.closest('details'); group; group = group.parentElement.closest('details')) group.open = true;
    field.focus();
  }
  function keys() {
    if ($('help-modal').open) modal.close($('help-modal'));
    modal.open($('keys-modal'));
  }
  $('keys-open').onclick = keys;
  $('keys-close').onclick = () => modal.close($('keys-modal'));
  const commands = [
    ['工作室设置', 'settings shezhi', 'settings-open'],
    ['快捷键速查', 'kuaijiejian shortcut keys ?', keys],
    ['默认快捷导出目录', 'export folder save', () => { $('settings-open').click(); $('export-choose').focus(); }],
    ['导出工作室配置备份', 'beifen daochu backup export vtbak', 'backup-export'],
    ['导入工作室配置备份', 'beifen daoru huifu backup import restore vtbak', 'backup-import'],
    ['变声直录与 A/B 对比', 'bian sheng mic convert ab 录音 波形', () => {
      switchTab('convert');
      $('v-mic').querySelector('button')?.focus();
    }],
    ['整本拆章', 'zhengben chaizhang split book epub docx', () => {
      switchTab('chapter');
      const button = $('chapter-book-open');
      const group = button.closest('details');
      if (group) group.open = true;
      if (button.disabled) return VoiceTrackCore.toast('请等待当前章节任务完成，再导入整本书。');
      button.focus();
      button.click();
    }],
    ['母带 · 柔和去齿音与语音质感', 'quchiyin sibilance deesser tone lufs', () => {
      let setting = document.querySelector('.tab:not([hidden]) .master-settings');
      if (setting?.closest('#out-master')) {
        if (setting.closest('[hidden]') || $('out-mix').disabled) return VoiceTrackCore.toast('请先打开一条 WAV 成品，再使用母带精修。');
        $('out-mix').click();
      }
      if (!setting || setting.closest('[hidden]')) {
        switchTab('convert');
        setting = $('v-master').querySelector('.master-settings');
      }
      for (let group = setting; group; group = group.parentElement.closest('details')) group.open = true;
      setting.querySelector('.master-deesser').focus();
    }],
    ['英语听力 · 跟读留白', 'gendu shadowing english', () => pluginFocus('english-listening-studio', 'els-shadow')],
    ['英语听力 · 挖空听写评分', 'tingxie dictation', () => pluginFocus('english-listening-studio', 'els-dictation')],
    ['声音实验室 · 2×2 盲测', 'mangce voice lab matrix', () => pluginFocus('voice-director-pro', 'vdp-batch-mode')],
    ['场景混音台', 'changjing hunyin stereo soundscape mixer 混音 广播剧', () => pluginFocus('soundscape-mixer', 'scm-preset')],
    ['视频对轨配音', 'shipin duigui peiyin video dubbing studio srt vtt', () => pluginFocus('video-dubbing-studio', 'vd-open')],
    ['自动化热文件夹', 'zidonghua rewenjianjia watch folder automation', () => VoiceTrackWatch.open()],
    ['发音词典', 'fayin cidian fycd lexicon dictionary', 'lexicon-open'],
    ['插件管理', '插件中心 chajian cj plugins', 'plugins-open'],
    ['模型管理', 'moxing mx models', 'model-open'],
    ['接口说明', 'jiekou jk api', 'api-open'],
    ['诊断日志', 'zhenduan rizhi zd diagnostics logs', 'diagnostics-open'],
    ['开始箭头引导', 'yindao yd guide tour help', 'onboard-help'],
    ['新建章节', 'xinjian zhangjie new chapter', () => { switchTab('chapter'); $('chapter-new').click(); }],
    ['新建 AI 导演工程', 'xinjian daoyan new director project', () => { switchTab('plugin:ai-director'); $('aid-project-new').click(); }],
    ['蓝白工作室', '浅色纸感 qianse zhi gan light paper', () => VoiceTrackTheme.set('paper')],
    ['深色工作室', 'shense gongzuoshi dark studio', () => VoiceTrackTheme.set('dark')],
    ['主题跟随系统', 'zhuti xitong system theme auto', () => VoiceTrackTheme.set('system')]
  ];
  let index = 0;
  function render() {
    const nav = [...document.querySelectorAll('.nav-item[data-tab]:not([hidden])')].filter(button => !button.closest('.nav-group[hidden]'));
    // The explicit shortcuts below are also available before installation.
    const candidates = nav.filter(button => !['plugin:soundscape-mixer', 'plugin:video-dubbing-studio'].includes(button.dataset.tab))
      .map(button => [button.textContent, pageNames[button.dataset.tab] ||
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
    if (event.key === 'F1' && !event.repeat) {
      event.preventDefault();
      $('help-open').click();
    } else if (modifier && event.key.toLowerCase() === 'k' && !event.repeat) {
      event.preventDefault();
      open();
    } else if (!document.querySelector('dialog[open]') && !(window.VoiceTrackTour?.isActive())) {
      if (event.key === '?' && !modifier && !event.repeat && !event.target.closest?.('input,textarea,select,[contenteditable]')) {
        event.preventDefault();
        keys();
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
