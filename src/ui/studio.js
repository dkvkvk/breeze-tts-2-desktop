'use strict';

const Studio = (() => {
  const { el, icon, bus, labelIconButton, modal } = VoiceTrackCore;
  const tools = [
    ['ai-director','AI 导演','自动分镜与角色配音','配音创作','movie'],
    ['voice-director-pro','声音实验室','多版试音，盲听挑选','配音创作','wave'],
    ['convert','变声转换','保留原声节奏，更换音色','音频处理','convert','convert'],
    ['soundscape-mixer','场景混音台','混合人声、环境声与音效','音频处理','mix'],
    ['video-dubbing-studio','视频对轨配音','按字幕时间轴同步配音','视频制作','video'],
    ['lexicon','发音词典','自定义人名与多音字读法','文本处理','book','lexicon-open'],
    ['text-normalizer','读音规范化','处理数字、日期和金额','文本处理','type'],
    ['english-listening-studio','英语听力工坊','制作跟读与听写练习','学习工具','phones'],
    ['watch','自动化热文件夹','监测目录，自动处理文稿','自动化','folder','watch-open']
  ];
  const button = (text, fn, cls = 'btn btn-sm') => el('button', { type:'button', class:cls, onclick:fn }, text);
  const glyph = (name, title, fn) => labelIconButton(button(icon(name), fn, 'glyph'), title);
  function art(key, cover = false) {
    let code = 0;
    for (const c of String(key)) code = (code * 31 + c.codePointAt(0)) >>> 0;
    const tile = code % 8 + (cover ? 8 : 0);
    const node = el('span', { class:cover ? 'art cover' : 'art avatar', 'aria-hidden':'true' });
    node.style.backgroundPosition = (tile % 4 * 33 + .5) + '% ' + (Math.floor(tile / 4) * 33 + .5) + '%';
    return node;
  }
  const pref = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem('studio.' + key) ?? 'null') ?? fallback; } catch { return fallback; }
  };
  function save(key, value) {
    try { localStorage.setItem('studio.' + key, JSON.stringify(value)); } catch { /* session only */ }
  }
  function bindTools() {
    const pins = new Set(pref('pins', ['ai-director','soundscape-mixer']));
    let category = '全部';
    let installed = [], catalog = [];
    const list = $('tool-cards');
    const categories = ['全部', ...new Set(tools.map(t => t[3]))];
    function open(id, local) {
      if (local === 'convert' && !document.querySelector('[data-tab="convert"]').hidden) return switchTab('convert');
      if (local && local !== 'convert') return $(local).click();
      if (document.querySelector('[data-panel="plugin:' + CSS.escape(id) + '"]')?.dataset.ready) return switchTab('plugin:' + id);
      $('plugins-open').click();
      requestAnimationFrame(() => {
        const row = document.querySelector('[data-catalog-id="' + CSS.escape(id) + '"]') || $('pl-modules');
        row.scrollIntoView({ block:'center' });
        row.querySelector('[data-enable-plugin]')?.focus({preventScroll:true});
      });
    }
    function render() {
      const defs = [...tools];
      for (const item of [...installed, ...catalog]) {
        if (!defs.some(t => t[0] === item.id)) defs.push([item.id,item.name,item.description,'扩展插件','case']);
      }
      if (defs.length > tools.length && !categories.includes('扩展插件')) {
        categories.push('扩展插件');
        tabs();
      }
      const nav = $('nav-plugins-items');
      for (const [id, name, , , symbol, local] of defs) {
        const tab = local ? id : 'plugin:' + id;
        let item = Array.from(nav.children).find(b => b.dataset.tab === tab || b.dataset.pinned === id);
        if (!item && local && pins.has(id)) {
          item = button(name, () => open(id, local), 'nav-item');
          item.dataset.pinned = id;
          nav.append(item);
        }
        if (item) {
          item.classList.toggle('unpinned', !pins.has(id));
          if (!item.querySelector('svg')) item.prepend(icon(symbol));
          item.setAttribute('aria-label', name);
        }
      }
      for (const b of $('tool-categories').children) b.setAttribute('aria-pressed', String(b.textContent === category));
      const term = $('tool-search').value.toLowerCase().trim();
      list.replaceChildren();
      for (const [id,name,desc,group,symbol,local] of defs) {
        if ((category !== '全部' && category !== group) || ![name,desc,group,id].join(' ').toLowerCase().includes(term)) continue;
        const fixed = pins.has(id);
        const pin = glyph('pin', (fixed ? '取消固定' : '固定到侧栏') + name, () => {
          if (fixed) pins.delete(id); else pins.add(id);
          save('pins', [...pins]); render();
          list.querySelector('[data-tool="' + CSS.escape(id) + '"] .glyph')?.focus({preventScroll:true});
        });
        pin.setAttribute('aria-pressed', String(fixed));
        const entry = installed.find(p => p.id === id);
        const ready = local ? local !== 'convert' || !document.querySelector('[data-tab="convert"]').hidden : entry?.enabled;
        if (!ready && !fixed) {
          pin.disabled = true;
          pin.title = '启用后可固定到侧栏';
        }
        const action = local ? (id === 'convert' && document.querySelector('[data-tab="convert"]').hidden ? '启用' : '打开') :
          entry ? (entry.enabled ? '打开' : '启用') : '安装';
        const card = el('article',{class:'tool-card','data-tool':id},
          el('header',{},el('span',{},icon(symbol)),el('h2',{},name),pin),
          el('p',{},desc), el('footer',{},el('small',{},local ? '内置' : '插件'),
            button(action + (action === '打开' ? ' ↗' : '…'),() => open(id,local),'tool-open')));
        list.append(card);
      }
      if (!list.childElementCount) list.append(el('p',{class:'lib-empty'},'没有匹配的工具'));
    }
    function tabs() {
      $('tool-categories').replaceChildren(...categories.map(c => button(c, () => { category = c; render(); },'mode')));
    }
    $('tool-search').oninput = render;
    $('pins-edit').onclick = () => {
      category = '全部'; $('tool-search').value = ''; switchTab('tools'); $('tool-search').focus();
    };
    bus.on('tools:changed', data => {
      installed = data.installed || []; catalog = data.catalog || [];
      render();
    });
    bus.on('page:changed', page => { if (page === 'tools') render(); });
    tabs(); render();
  }

  function bindDrafts() {
    for (const paper of document.querySelectorAll('.draft-paper')) {
      const text = paper.querySelector('.draft textarea');
      const count = paper.querySelector('.draft-count');
      const update = () => { count.textContent = text.value.length + ' 字'; };
      text.addEventListener('input', update);
      text.addEventListener('focus', update);
      bus.on('page:changed', update);
      update();
      const file = paper.querySelector('.file-label input:not(#b-file)');
      if (file) file.onchange = async () => {
        const item = file.files[0];
        file.value = '';
        if (!item) return;
        try {
          if (item.size > 1024 * 1024) throw new Error('请导入 1 MB 以内的 TXT 文件。');
          const value = await item.text();
          if (text.value && !await VoiceTrackCore.confirmDialog('用导入的文稿替换当前台词？')) return;
          text.value = value;
          text.dispatchEvent(new Event('input'));
        } catch (error) { toast(error.message); }
      };
      const tags = paper.querySelector('[data-tags]');
      if (tags) tags.onclick = () => {
        const chips = $(tags.dataset.tags);
        chips.hidden = !chips.hidden;
        tags.setAttribute('aria-expanded',String(!chips.hidden));
      };
    }
    for (const opts of document.querySelectorAll('.inspector .adv')) {
      const label = opts.querySelector('.field');
      const field = label.querySelector('input');
      const slider = el('input',{ type:'range', min:field.min, max:field.max, step:field.step,
        value:field.value, 'aria-label':'引导强度滑块', oninput:() => { field.value = slider.value; } });
      field.oninput = () => { slider.value = field.value; };
      label.classList.add('strength');
      label.append(slider);
      opts.before(label);
      opts.querySelector('summary').textContent = '高级参数';
    }
    const presets = document.querySelector('.design-presets');
    const manage = el('details',{},el('summary',{},'保存与管理预设'),$('d-preset-form'),$('d-preset-delete'));
    presets.append(manage);
    $('d-inst').closest('.field').before(presets);
  }

  function playerBar(audio, title, parts, total) {
    const peaks = new Float32Array(112);
    let at = 0;
    for (const part of parts) for (let i=0; i<part.length; i++) {
      const bin = Math.floor(at++ * peaks.length / total);
      peaks[bin] = Math.max(peaks[bin], Math.abs(part[i]));
    }
    const peak = Math.max(1, ...peaks);
    const bars = Array.from(peaks, v => {
      const bar = el('i');
      bar.style.height = (5 + Math.sqrt(v/peak)*95) + '%';
      return bar;
    });
    const seek = el('input',{type:'range', min:0,max:1000, value:0,'aria-label':'播放位置',
      oninput:() => { if (audio.duration) audio.currentTime = audio.duration * seek.value / 1000; }});
    const clock = el('span',{class:'play-clock'});
    const wave = el('div',{class:'track'},bars,seek);
    const play = glyph('play','播放',() => audio.paused ? audio.play().catch(()=>toast('音频无法播放')) : audio.pause());
    function update() {
      const format = sec => Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2,'0');
      const ratio = audio.currentTime / audio.duration || 0;
      seek.value = Math.round(ratio * 1000);
      clock.textContent = format(audio.currentTime) + ' / ' + format(audio.duration || 0);
      bars.forEach((b,i) => b.classList.toggle('played',i < ratio * bars.length));
    }
    for (const event of ['play','pause','ended']) audio.addEventListener(event,() => {
      play.replaceChildren(icon(audio.paused ? 'play' : 'pause'));
      labelIconButton(play,audio.paused ? '播放' : '暂停');
    });
    audio.addEventListener('timeupdate',update);
    audio.addEventListener('loadedmetadata',update);
    update();
    return el('div',{class:'player-bar'},art(title,true),el('strong',{title},title),play,wave,clock,
      el('input',{type:'range', min:0,max:1,step:.01,value:1,'aria-label':'音量',title:'音量',oninput:e => {audio.volume = e.target.value;}}));
  }

  function bind() {
    for (const b of document.querySelectorAll('[data-icon]')) {
      if (b.matches('button') && b.textContent.trim()) b.setAttribute('aria-label',b.textContent.trim());
      b.prepend(icon(b.dataset.icon));
    }
    for (const b of document.querySelectorAll('[data-open]')) b.addEventListener('click', () => {
      modal.close(b.closest('dialog'));
      $(b.dataset.open).click();
    });
    const toggle = $('side-toggle');
    function fold(value) {
      $('app').classList.toggle('compact',value);
      toggle.setAttribute('aria-expanded',String(!value));
      labelIconButton(toggle,value ? '展开导航' : '收起导航');
    }
    fold(pref('compact',false));
    toggle.onclick = () => { fold(!$('app').classList.contains('compact')); save('compact',$('app').classList.contains('compact')); };
    bindTools();
    bindDrafts();
    bus.on('page:changed',page => {
      $('chapter-directory').hidden = page !== 'chapter';
      $('nav-plugins').hidden = page === 'chapter';
      const insideTool = page === 'convert' || page.startsWith('plugin:');
      const pinned = document.querySelector('#nav-plugins-items .is-on:not(.unpinned):not([hidden])');
      document.querySelector('[data-tab="tools"]').classList.toggle('tool-active',insideTool && !pinned);
      $('workspace-name').textContent = page === 'chapter' ? $('chapter-title').value : '';
      const slot = document.querySelector('.tab:not([hidden]) .mode-slot');
      if (slot) slot.append($('subtabs'));
      else $('onboard-bar').before($('subtabs'));
    });
  }
  return { bind, playerBar, art, button, glyph, pref, save };
})();
