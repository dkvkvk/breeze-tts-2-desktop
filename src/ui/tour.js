'use strict';
/* 交互式聚光灯 + 方向箭头引导引擎（零依赖，类似 Driver.js / Shepherd.js） */
(function (global) {
  var activeTour = null;
  var activeIndex = 0;
  var rafId = 0;
  var previousFocus;
  var lastTarget;

  function els() {
    return {
      layer: $('tour-layer'),
      ring: $('tour-ring'),
      pop: $('tour-pop'),
      arrow: $('tour-arrow'),
      stepNum: $('tour-step-num'),
      dots: $('tour-dots'),
      title: $('tour-title'),
      desc: $('tour-desc'),
      action: $('tour-action'),
      prev: $('tour-prev'),
      next: $('tour-next'),
      skip: $('tour-skip'),
      close: $('tour-close')
    };
  }

  function isVisible(el) {
    if (!el || el.hidden) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 &&
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }

  function resolveTarget(step) {
    if (!step || !step.selector) return null;
    if (typeof step.selector === 'function') {
      const target = step.selector();
      return isVisible(target) ? target : null;
    }
    for (const selector of step.selector.split(',')) {
      const target = Array.from((step.scope || document).querySelectorAll(selector.trim())).find(isVisible);
      if (target) return target;
    }
    return null;
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function positionSpotlight() {
    if (!activeTour) return;
    var u = els();
    var step = activeTour.steps[activeIndex];
    if (!step) return;
    var target = resolveTarget(step);
    if (!target && step.fallback) {
      const [selector, title, desc] = step.fallback;
      step = { ...step, selector, title, desc };
      target = resolveTarget(step);
    }
    if (u.title.textContent !== step.title) u.title.textContent = step.title;
    if (u.desc.textContent !== step.desc && !step.onAction) u.desc.textContent = step.desc;
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var pad = step.pad != null ? step.pad : 6;
    u.pop.style.width = '';
    var popW = u.pop.offsetWidth || 320;
    var popH = u.pop.offsetHeight || 170;
    var gap = 14;
    var margin = 16;

    if (!target) {
      stop(false);
      toast('当前页面没有可用的引导目标，请先确认模块已启用。');
      return;
    }

    let rect = target.getBoundingClientRect();
    if (target !== lastTarget || rect.top >= vh || rect.bottom <= 0) {
      lastTarget = target;
      target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
      rect = target.getBoundingClientRect();
    }
    var rx = Math.max(4, rect.left - pad);
    var ry = Math.max(4, rect.top - pad);
    var rw = Math.min(vw - 4, rect.right + pad) - rx;
    var rh = Math.min(vh - 4, rect.bottom + pad) - ry;
    // Fit beside a tall editor on compact screens before reducing the highlighted area.
    const sideWidth = Math.floor(Math.max(rx, vw - rx - rw) - gap - margin);
    if (sideWidth >= 260 && sideWidth < popW &&
        Math.max(ry, vh - ry - rh) < popH + gap + margin) {
      u.pop.style.width = sideWidth + 'px';
      popW = u.pop.offsetWidth;
      popH = u.pop.offsetHeight;
    }
    if (rh > vh - popH - gap - margin - ry && rx < popW + gap + margin &&
        vw - rx - rw < popW + gap + margin && ry < popH + gap + margin) {
      // Guide the start of a full-height text editor without obscuring the target.
      rh = Math.max(24, Math.min(96, vh - popH - gap - margin - ry));
    }

    u.ring.style.left = Math.round(rx) + 'px';
    u.ring.style.top = Math.round(ry) + 'px';
    u.ring.style.width = Math.round(rw) + 'px';
    u.ring.style.height = Math.round(rh) + 'px';

    // Choose best side based on preference and available space
    var order = step.side
      ? [step.side, 'bottom', 'top', 'right', 'left']
      : ['bottom', 'right', 'top', 'left'];
    var space = {
      bottom: vh - (ry + rh) - gap - margin,
      top: ry - gap - margin,
      right: vw - (rx + rw) - gap - margin,
      left: rx - gap - margin
    };
    var side = order.find(function (s) {
      return (s === 'bottom' || s === 'top') ? space[s] >= popH : space[s] >= popW;
    }) || (space.top > space.bottom ? 'top' : 'bottom');

    var tx = rx + rw / 2;
    var ty = ry + rh / 2;
    var left = 0;
    var top = 0;

    if (side === 'bottom') {
      left = clamp(tx - popW / 2, margin, vw - popW - margin);
      top = clamp(ry + rh + gap, margin, vh - popH - margin);
    } else if (side === 'top') {
      left = clamp(tx - popW / 2, margin, vw - popW - margin);
      top = clamp(ry - popH - gap, margin, vh - popH - margin);
    } else if (side === 'right') {
      left = clamp(rx + rw + gap, margin, vw - popW - margin);
      top = clamp(ty - popH / 2, margin, vh - popH - margin);
    } else {
      left = clamp(rx - popW - gap, margin, vw - popW - margin);
      top = clamp(ty - popH / 2, margin, vh - popH - margin);
    }

    u.pop.style.left = Math.round(left) + 'px';
    u.pop.style.top = Math.round(top) + 'px';
    u.pop.dataset.side = side;

    // Position the directional triangle arrow so it points right at the target's center
    u.arrow.hidden = false;
    u.arrow.className = 'tour-arrow is-' + side;
    if (side === 'bottom' || side === 'top') {
      var ax = clamp(tx - left, 22, popW - 22);
      u.arrow.style.left = Math.round(ax) + 'px';
      u.arrow.style.top = '';
    } else {
      var ay = clamp(ty - top, 22, popH - 22);
      u.arrow.style.top = Math.round(ay) + 'px';
      u.arrow.style.left = '';
    }
  }

  const observer = new MutationObserver(schedulePosition);
  function schedulePosition() {
    if (!activeTour) return;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(function () {
      rafId = 0;
      positionSpotlight();
    });
  }

  function renderStep(index) {
    if (!activeTour) return;
    activeIndex = clamp(index, 0, activeTour.steps.length - 1);
    var step = activeTour.steps[activeIndex];
    var u = els();

    if (typeof step.before === 'function') {
      step.before();
    }

    lastTarget = null;
    var total = activeTour.steps.length;
    u.stepNum.textContent = (activeIndex + 1) + ' / ' + total;
    u.dots.replaceChildren();
    for (var i = 0; i < total; i++) {
      var dot = document.createElement('i');
      if (i === activeIndex) dot.className = 'is-on';
      else if (i < activeIndex) dot.className = 'is-done';
      u.dots.appendChild(dot);
    }
    u.title.textContent = step.title;
    u.desc.textContent = step.desc;

    if (step.actionLabel && typeof step.onAction === 'function') {
      u.action.textContent = step.actionLabel;
      u.action.hidden = false;
      u.action.onclick = function () {
        step.onAction();
        schedulePosition();
      };
    } else {
      u.action.hidden = true;
      u.action.onclick = null;
    }

    u.prev.hidden = activeIndex === 0;
    u.next.textContent = activeIndex === total - 1 ? '完成引导' : '下一步 →';
    u.layer.hidden = false;
    if (!u.layer.open) u.layer.showModal();
    u.next.focus({ preventScroll: true });

    positionSpotlight();
    schedulePosition();
  }

  function stop(completed) {
    if (!activeTour) return;
    var doneCb = activeTour.onDone;
    activeTour = null;
    els().layer.close();
    els().layer.hidden = true;
    observer.disconnect();
    lastTarget = null;
    $('app').inert = false;
    if (previousFocus?.isConnected && isVisible(previousFocus)) previousFocus.focus({ preventScroll: true });
    else $('help-open')?.focus({ preventScroll: true });
    if (completed && typeof doneCb === 'function') doneCb();
  }

  function start(tour) {
    if (!tour || !tour.steps || !tour.steps.length) return;
    if (activeTour) stop(false);
    if (!tour.dialog) {
      for (const dialog of document.querySelectorAll('dialog.modal[open]')) VoiceTrackCore.modal.close(dialog);
    }
    previousFocus = document.activeElement;
    $('app').inert = true;
    activeTour = tour;
    observer.observe(tour.dialog || $('app'), { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open'] });
    renderStep(0);
  }

  function buildQuickTour(helpers) {
    return {
      id: 'quick',
      onDone: function () {
        if (helpers && helpers.onComplete) helpers.onComplete();
        toast('新手引导完成！可在「帮助 → 更多帮助」中重新打开。');
      },
      steps: [
        {
          selector: '#model-open',
          side: 'bottom',
          title: '模型与加速开关',
          desc: '首次启动可以下载模型或选择已有的 GGUF 文件。点这里可切换模型，或在 GPU 与仅 CPU 之间切换。'
        },
        {
          selector: '#d-inst',
          side: 'bottom',
          before: function () { switchTab('design'); },
          title: '用一句话“捏”出音色',
          desc: '不需要录音，直接写下想要的性别、年龄、语气或中英口音；下方可把喜欢的描述存为预设。',
          actionLabel: '填入示例音色与台词',
          onAction: function () {
            var dInst = $('d-inst');
            var dText = $('d-text');
            if (dInst.value.trim() || dText.value.trim()) {
              els().desc.textContent = '已有音色描述或台词，已保留原稿。可以继续下一步。';
              return;
            }
            if (dInst) dInst.value = '温暖清澈的青年女声，语速从容，略带笑意。';
            if (dText) dText.value = '欢迎来到声轨工坊，[笑] 这一句由你电脑上的本地模型直接生成。';
            toast('已填入示例，待会点「生成语音」就能听效果。');
          }
        },
        {
          selector: '[data-tags="d-events"]',
          side: 'bottom',
          before: function () { switchTab('design'); },
          title: '点一下插入笑声与叹气',
          desc: '点击 [叹气]、[笑]、(sigh) 等标签可插入台词光标处，并自动拉高引导强度，让模型真正演出来。'
        },
        {
          selector: '#d-go',
          side: 'top',
          before: function () { switchTab('design'); },
          title: '边算边听，满意一键存为音色',
          desc: '点击「生成语音」即可流式试听；生成完后可直接点「存为音色」，后续在长文和章节里反复用同一个声音。'
        },
        {
          selector: '[data-tab="chapter"], #plugins-open',
          side: 'right',
          title: '整篇配音（多角色章节 + 单音色长文）',
          desc: '切换「多角色章节」或「单音色长文」。整本书可先「整本拆章」核对标题和剧组，完成后可在章节历史打包或合并做专辑。'
        },
        {
          selector: '#subtabs',
          side: 'bottom',
          before: function () { switchTab('clone'); },
          title: '快速配音三合一：捏声 · 表演 · 克隆',
          desc: '顶部可切换「文字捏声」「选音色表演」「录音克隆」。已有录音或参考音色时，不必重新捏声。'
        },
        {
          selector: '#clone-mic button, #c-file',
          side: 'bottom',
          before: function () {
            switchTab('clone');
            document.querySelector('#c-src [data-mode="upload"]')?.click();
          },
          title: '麦克风直录',
          desc: '选「上传 / 直录」，点击「麦克风直录」。建议录 3–15 秒清晰人声；先回听，满意后填逐字稿，可立即克隆或存进音色库。'
        },
        {
          selector: '.lib-tools',
          side: 'bottom',
          before: function () { switchTab('library'); },
          title: '音色库：收藏、标签与两种试听',
          desc: '收藏让常用音色置顶，也可用标签和关键词筛选。带参考录音的音色可直接听原声；点「试听合成」可以试听自选短句。'
        },
        {
          selector: '#lexicon-open',
          before: function () { switchTab('design'); },
          side: 'bottom',
          title: '发音词典：改读法，不改字幕',
          desc: '人名或多音字读错时，打开「发音词典」添加词条。预览可分别检查原文和朗读文本，字幕仍使用原句。'
        },
        {
          selector: '#out-trim-toggle',
          fallback: ['.out-row .art, #out-empty, #out-stats', '先选一条成品', '点作品封面打开播放器。选择 WAV 成品后可用「区间裁剪」，有字幕时可双击台词校对。'],
          side: 'right',
          before: function () { switchTab('outputs'); },
          title: '成品库：裁剪波形、校对字幕',
          desc: '打开一条 WAV 成品，再点「区间裁剪」拖选或填起止时间。试听后另存，原音频与字幕不动。双击字幕或按 F2 可改字。母带精修可选去齿音和质感，并查看实测响度。'
        },
        {
          selector: '#v-mic button, #v-drop',
          side: 'bottom',
          before: function () { switchTab('convert'); },
          title: '直接录一段，再用原声对比',
          desc: '在变声转换直录，或一次拖入最多 20 条录音。选韵律预设和目标音色，生成后用 A/B 切换回听，满意可套用母带另存。'
        },
        {
          selector: '#settings-open',
          side: 'bottom',
          title: '迁移工作室配置',
          desc: '换电脑前，从「设置」或 Ctrl+K 导出配置备份。导入会先显示差异。备份不含密钥、模型和录音，但可能含私人稿件。'
        },
        {
          selector: '[data-tab="tools"]',
          side: 'bottom',
          title: '插件管理：按需装高阶玩法',
          desc: '在插件管理点「安装」或「启用」，从工具箱打开插件。也可以在「帮助 → 更多帮助」里选择插件引导。'
        }
      ]
    };
  }

  function buildChapterTour(helpers) {
    let demo = false;
    return {
      id: 'chapter',
      onDone: function () {
        if (helpers && helpers.onComplete) helpers.onComplete();
        toast('整篇配音引导完成！点「生成整章」就能合成并导出成品。');
      },
      steps: [
        {
          selector: '#chapter-source',
          fallback: ['#chapter-edit-source', '① 查看或修改正文', '当前文稿已有批注。「编辑正文」可回到原文输入区，引导会保留现有批注。'],
          side: 'bottom',
          before: function () {
            switchTab('chapter');
            if ($('chapter-review').hidden && helpers?.fillDemoOnly?.()) demo = true;
          },
          title: '① 粘贴正文或导入 TXT',
          desc: '空白时会填入示例。可粘贴正文、批量导入章节文件，或用「整本拆章」处理 TXT、Markdown、DOCX、EPUB。'
        },
        {
          selector: '#chapter-parse',
          fallback: ['#chapter-roles > :first-child, #chapter-legend, .chapter-properties h2', '② 核对已识别的角色', '这里列出识别出的角色和音色。核对角色后，可以在正文里修改具体台词的说话人。'],
          side: 'right',
          title: '② 自动识别对白与说话人',
          desc: '示例会自动识别。已有文稿请在引导结束后点击「识别对白并标注」，避免覆盖原批注。'
        },
        {
          selector: '#chapter-document [data-index], #chapter-document',
          fallback: ['#chapter-source', '③ 核对原稿再标注', '引导不会覆盖你写的文稿。识别对白后可划选正文，换角色或调整单句语气。'],
          side: 'top',
          before: function () {
            switchTab('chapter');
            if (demo && $('chapter-review').hidden) $('chapter-parse').click();
          },
          title: '③ 划选文字改角色或加语气',
          desc: '彩色下划线代表已识别角色，虚线代表待确认。点击下划线或划选任意句子即可换音色或单句调语气（Alt+N 跳下一处）。'
        },
        {
          selector: '#chapter-go',
          fallback: ['#chapter-parse', '④ 先识别对白，再生成整章', '点「识别对白并标注」，核对角色和音色后即可生成整章并导出。'],
          side: 'top',
          before: function () { switchTab('chapter'); },
          title: '④ 生成整章并导出多格式成品',
          desc: '生成后可导出 WAV、MP3、分轨与 SRT。用「接力 / 交付」送进混音台，按 ? 查看快捷键。完成多章后可打包专辑，统一响度并附章节表或时间戳。'
        }
      ]
    };
  }

  // Each selector lists the preferred control first, followed by visible prerequisites.
  const work = {
    tools: ['查找和固定工具', [
      ['#tool-search', '搜索工具或插件', '输入名称或功能关键词。清空搜索框可以恢复当前分类的全部工具。'],
      ['#tool-categories', '按用途筛选', '选择一个分类缩小范围，点「全部」取消分类筛选。'],
      ['#tool-cards .tool-card .glyph, #tool-cards', '固定常用工具', '点卡片右上角的图钉，把工具放入左侧常用工具栏。插件需要先安装并启用。'],
      ['#plugins-open', '管理插件', '在这里安装或启用插件，返回工具箱后点「打开」即可使用。']
    ]],
    design: ['文字捏声', [
      ['#d-text', '写一句台词', '从一两句短台词开始，也可以用下方的声音标签。'],
      ['#d-inst', '描述想要的声音', '写下年龄、音色和语速，例如“温暖的青年女声，稍慢”。'],
      ['#d-go', '生成并回听', '结束引导后点击生成。满意的声音可以存入音色库。']
    ]],
    direct: ['选音色表演', [
      ['#r-voice', '选择演员', '从音色库选一个声音。遇到重名时，核对名称旁的编号。'],
      ['#r-text', '输入台词', '把需要朗读的文字写在这里。'],
      ['#r-inst', '补充表演要求', '例如“先停顿一下，再压低声音”。'],
      ['#r-go', '生成语音', '先听短句，再调整语气和节奏。']
    ]],
    clone: ['录音克隆与试读', [
      ['#c-src [data-mode="upload"]', '选择上传或直录', '请使用已获授权的单人录音。'],
      ['#clone-mic button, #c-file', '录制参考人声', '用麦克风录制 3–15 秒清晰人声，也可以在下方选择已有文件。'],
      ['#c-wave, #c-quality', '检查音质与范围', '根据音质提示调整选区，避开静音和失真。回听满意后再填写逐字稿。',
        ['#c-file', '载入录音后检查音质', '在这里选文件，读取后会出现波形和音质提示。拖动选区可避开静音和失真。']],
      ['#c-reftext', '填写逐字稿', '逐字写下选区里说的话。换了选区，也要一起核对这段文字。'],
      ['#c-sentence', '准备试读短句', '可以用台词首句试读，也可自填一句。',
        ['#c-text', '先写一句要朗读的台词', '载入录音后，右侧会出现「短句试读」。可取这里的首句，也可以另写一句。']],
      ['#c-audition', '先听一句', '填写逐字稿后，点「生成试读」。试读不进入成品库。',
        ['#c-name', '给参考音色取名', '如需保存音色，在这里填写名称。载入录音后可先点「生成试读」检查效果，试读不进入成品库。']],
      ['#c-go', '生成正式配音', '确认声音后生成正文，或先保存音色，供长文和章节使用。']
    ]],
    library: ['音色库与同名试听', [
      ['#lib-import', '导入音色', '选择参考录音或音色包，确认名称和逐字稿后再导入。'],
      ['#lib-search', '按名称或编号查找', '同名音色可以分别保存。记住编号，配音时就能准确选回。'],
      ['#lib-sample', '用同一句话试听', '填写短句，再点相应音色的试听按钮。有参考录音的音色也能回听原声。'],
      ['.lib-row.selected .voice-more, .lib-row .voice-more', '打开音色操作菜单', '点「···」可直接使用、试听或编辑这一条音色。核对名称和编号后再操作。',
        ['#libCount', '当前没有可用的音色', '导入音色或清除筛选后，点音色旁的「···」即可使用、试听或编辑。']]
    ]],
    longform: ['长文改稿与重录', [
      ['#b-text', '按段写入文稿', '换行会开始新的一段。再次打开原稿后，直接修改要重录的段落。'],
      ['#b-voice', '确认旁白音色', '尽量沿用原音色和设置。更换模型或音色可能需要重新生成。'],
      ['#b-plan, #b-text', '检查重录范围', '已有录音时，这里会列出沿用和重录的段数。仅改停顿也可重排时间轴。'],
      ['#b-go', '提交本次修改', '核对数量后生成。完成后可试听、下载音频和字幕。']
    ]],
    convert: ['变声转换', [
      ['#v-drop', '导入原声', '选择音频文件或直接录音，可一次处理多条。'],
      ['#v-voice', '选择目标声音', '选定音色后，原声的节奏会用于变声。'],
      ['#v-presets', '选择韵律预设', '根据原声选择合适的节奏和表现方式。'],
      ['#v-go', '生成并回听', '转换后切换原声和变声试听，再保存喜欢的结果。']
    ]],
    outputs: ['成品库与台词重录', [
      ['#out-search', '找到作品', '可以搜索标题、台词、音色或编号。'],
      ['.out-play-btn', '播放与定位', '点击封面播放。点同步字幕能跳到对应位置，双击可校对字幕。',
        ['#out-stats', '先找到一条成品', '当前列表为空。生成作品或清除筛选后，点击封面播放。']],
      ['.out-linked-cue button:last-child, #out-return, .out-origin, .out-row:has(.out-origin) summary', '回到原稿', '点字幕旁的「定位原稿」修改并重录对应台词。也可点「返回原工程」，或在作品的「···」里选「回到原稿」。',
        ['#out-playing-title, #out-empty, #out-stats', '当前作品没有关联工程', '选择保留原工程的长文或章节成品，才会显示「返回原工程」。有关联字幕时，还可以逐句定位并重录。']],
      ['#out-zip:enabled', '打包下载', '下载已勾选作品的音频和配套字幕。',
        ['.out-row input[type=checkbox], #out-zip', '勾选后打包下载', '在作品封面左侧勾选需要的作品，即可使用「下载所选 ZIP」。']]
    ]]
  };
  const tools = {
    lexicon: ['发音词典', 'lexicon-open', [
      ['#lexicon-form [name=pattern]', '输入原词', '填写文稿里的原始写法，例如“行长”。'],
      ['#lexicon-form [name=replacement]', '填写读法', '用同音字指定发音，例如“航掌”。原稿和字幕保留“行长”。'],
      ['#lexicon-form select', '选择适用范围', '可选全部、中文或英文。下方的启用开关控制词条是否生效。'],
      ['#lexicon-form [type=submit]', '保存词条', '可先补充备注。点「保存词条」后，新读法才会用于预览和配音。'],
      ['#lexicon-search', '查找或修改', '按原词、读法或备注搜索，点词条旁的编辑按钮即可修改。'],
      ['#lexicon-preview', '预览朗读文本', '输入一句含有原词的话，下方会标出替换结果。']
    ]],
    model: ['模型与设备', 'model-open', [
      ['#model-active', '核对当前模型', '先查看正在使用的模型和存放目录。'],
      ['#model-device', '选择推理设备', '自动模式优先使用显卡。切换设备会重启服务，请先等待任务完成。'],
      ['#model-list .md-row', '切换本地模型', '在本地列表里选择已下载的模型。',
        ['#model-catalog .md-row, #model-catalog, #model-list', '选择可用模型', '当前没有列出本地模型。可以在下载列表中选择适合本机的档位。']]
    ]],
    plugins: ['插件管理', 'plugins-open', [
      ['#pl-source', '查看目录来源', '内置插件可以离线安装。刷新目录可查询在线更新。'],
      ['#pl-catalog .lib-actions, #pl-refresh', '选择插件', '在目标插件旁点安装或启用，随后可从工具箱打开。'],
      ['#pl-mode-full', '管理内置模块', '可开启全部内置模块，也可以在下方逐项切换。']
    ]],
    watch: ['自动化热文件夹', 'watch-open', [
      ['#watch-inputDir', '指定输入目录', '请用专用目录。开启后已有的文稿也会被处理。'],
      ['#watch-outputDir', '指定输出目录', '输出目录与输入目录要分开，不能互相嵌套。'],
      ['#watch-castSheetName', '设置剧组和格式', '核对剧组表、识别方式、成片格式和停顿。'],
      ['#watch-enabled', '确认是否开启', '处理成功的稿件会移到 processed，失败的会移到 failed。'],
      ['#watch-save', '保存设置', '建议先用一份副本测试。引导不会开启自动处理。']
    ]],
    export: ['快捷导出与快捷键', 'settings-open', [
      ['#export-choose', '选择快捷导出目录', '为常用下载设置默认位置，取消设置后恢复普通下载。'],
      ['#keys-open', '打开快捷键速查', '结束引导后点这里查看快捷键，或在主窗口按问号键。']
    ]],
    backup: ['配置备份与迁移', 'settings-open', [
      ['#backup-export', '导出工作室配置', '文件可含文稿与备注。模型、音频和凭据需单独保管。'],
      ['#backup-import', '检查导入差异', '选择备份后先查看差异，核对无误再确认导入。']
    ]],
    update: ['更新与诊断', 'settings-open', [
      ['#help-version', '查看当前版本', '核对电脑上正在运行的版本。'],
      ['#update-check-btn', '查询正式版', '点击后查看检查结果。升级前先保存工程和重要成品。'],
      ['#diagnostics-open', '查看诊断日志', '启动或生成异常时，打开诊断报告，检查后再复制分享。']
    ]],
    api: ['本机 API', 'api-open', [
      ['#api-base', '确认服务地址', '启动应用后使用这里显示的本机地址。'],
      ['#api-modal .api-table tr', '选择接口', '按用途查看端点、请求方法和返回格式。'],
      ['#api-copy-all', '复制调用示例', '复制当前地址和示例，按需修改台词后在本机使用。']
    ]]
  };

  const topicDialogs = {
    'lexicon-open': 'lexicon-dialog', 'plugins-open': 'plugin-modal', 'settings-open': 'settings-modal',
    'model-open': 'model-modal', 'watch-open': 'watch-modal', 'api-open': 'api-modal'
  };

  function launchTopic(id) {
    const item = work[id] || tools[id];
    const steps = item.at(-1).map(([selector, title, desc, fallback]) => ({ selector, title, desc, fallback }));
    VoiceTrackCore.modal.close($('help-modal'));
    if (work[id]) {
      switchTab(id);
      if (id === 'clone') document.querySelector('#c-src [data-mode="upload"]').click();
      start({ steps });
    } else {
      const dialog = $(topicDialogs[item[1]]);
      if (!dialog.open) $(item[1]).click();
      if (dialog.open) start({ steps, dialog });
    }
  }

  function bindTopics() {
    const { el } = VoiceTrackCore;
    const { tools: toolbox, ...production } = work;
    for (const [list, topics] of [['work-guides', production], ['tools-guides', { tools: toolbox, ...tools }]]) {
      $(list).replaceChildren(...Object.entries(topics).map(([id, item]) =>
        el('button', { type: 'button', class: 'guide-start', 'data-topic': id,
          'data-help-dialog': tools[id] ? topicDialogs[item[1]] : undefined, onclick: () => launchTopic(id) },
          el('strong', {}, item[0]), el('span', {}, item.at(-1).length + ' 步引导'))));
    }
    $('lexicon-tour').onclick = () => launchTopic('lexicon');
  }

  function bindTourControls() {
    bindTopics();
    var u = els();
    if (!u.layer) return;
    u.layer.onclose = () => { if (!u.layer.open) stop(false); };
    u.layer.oncancel = e => { e.preventDefault(); stop(false); };
    u.prev.onclick = function () { renderStep(activeIndex - 1); };
    u.next.onclick = function () {
      if (!activeTour) return;
      if (activeIndex >= activeTour.steps.length - 1) stop(true);
      else renderStep(activeIndex + 1);
    };
    u.skip.onclick = function () { stop(false); };
    u.close.onclick = function () { stop(false); };

    window.addEventListener('resize', () => { lastTarget = null; schedulePosition(); });
    window.addEventListener('scroll', schedulePosition, true);
    document.addEventListener('keydown', function (e) {
      if (!activeTour) return;
      if (e.key === 'Tab') {
        const buttons = Array.from(u.pop.querySelectorAll('button')).filter(button => !button.hidden && !button.disabled);
        const index = buttons.indexOf(document.activeElement);
        if (buttons.length && (index < 0 || index === (e.shiftKey ? 0 : buttons.length - 1))) {
          e.preventDefault();
          buttons[e.shiftKey ? buttons.length - 1 : 0].focus();
        }
      } else if (e.key === 'Escape') { e.preventDefault(); stop(false); }
      else if (e.key === 'ArrowRight' || (e.key === 'Enter' && e.target.tagName !== 'BUTTON')) {
        e.preventDefault();
        if (activeIndex >= activeTour.steps.length - 1) stop(true);
        else renderStep(activeIndex + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (activeIndex > 0) renderStep(activeIndex - 1);
      }
    });
  }

  global.VoiceTrackTour = {
    bind: bindTourControls,
    startPlugin: function (steps, dialog) { start({ steps, dialog }); },
    startQuick: function (helpers) { start(buildQuickTour(helpers)); },
    startChapter: function (helpers) { start(buildChapterTour(helpers)); },
    stop: stop,
    isActive: function () { return !!activeTour; }
  };
})(window);
