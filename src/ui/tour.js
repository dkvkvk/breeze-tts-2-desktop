'use strict';
/* 交互式聚光灯 + 方向箭头引导引擎（零依赖，类似 Driver.js / Shepherd.js） */
(function (global) {
  var activeTour = null;
  var activeIndex = 0;
  var rafId = 0;
  var previousFocus;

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
    return r.width > 0 && r.height > 0;
  }

  function resolveTarget(step) {
    if (!step || !step.selector) return null;
    var el = typeof step.selector === 'function' ? step.selector() : document.querySelector(step.selector);
    return isVisible(el) ? el : null;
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
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var pad = step.pad != null ? step.pad : 6;
    var popW = u.pop.offsetWidth || 320;
    var popH = u.pop.offsetHeight || 170;
    var gap = 14;
    var margin = 16;

    if (!target) {
      // Fallback: center card if target is hidden (e.g., disabled built-in module)
      u.ring.style.top = (vh / 2) + 'px';
      u.ring.style.left = (vw / 2) + 'px';
      u.ring.style.width = '0px';
      u.ring.style.height = '0px';
      u.pop.style.left = Math.round((vw - popW) / 2) + 'px';
      u.pop.style.top = Math.round((vh - popH) / 2) + 'px';
      u.arrow.hidden = true;
      return;
    }

    var rect = target.getBoundingClientRect();
    var rx = Math.max(4, rect.left - pad);
    var ry = Math.max(4, rect.top - pad);
    var rw = Math.min(vw - rx - 4, rect.width + pad * 2);
    var rh = Math.min(vh - ry - 4, rect.height + pad * 2);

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
    }) || order[0];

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

  function schedulePosition() {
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
      try { step.before(); } catch (e) {}
    }

    var target = resolveTarget(step);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' });
    }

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
    u.next.focus({ preventScroll: true });

    schedulePosition();
    // Second pass after layout/tab paint settles
    setTimeout(positionSpotlight, 60);
  }

  function stop(completed) {
    if (!activeTour) return;
    var doneCb = activeTour.onDone;
    activeTour = null;
    els().layer.hidden = true;
    $('app').inert = false;
    if (previousFocus?.isConnected && isVisible(previousFocus)) previousFocus.focus({ preventScroll: true });
    else $('help-open')?.focus({ preventScroll: true });
    if (completed && typeof doneCb === 'function') doneCb();
  }

  function start(tour) {
    if (!tour || !tour.steps || !tour.steps.length) return;
    // Close any open modal before spotlighting the workspace
    for (const dialog of document.querySelectorAll('dialog.modal[open]')) VoiceTrackCore.modal.close(dialog);
    if (!activeTour) previousFocus = document.activeElement;
    $('app').inert = true;
    activeTour = tour;
    renderStep(0);
  }

  function buildQuickTour(helpers) {
    return {
      id: 'quick',
      onDone: function () {
        if (helpers && helpers.onComplete) helpers.onComplete();
        toast('新手引导完成！随时可点右上角「帮助」或按 F1 重新打开。');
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
            if (dInst) dInst.value = '温暖清澈的青年女声，语速从容，略带笑意。';
            if (dText) dText.value = '欢迎来到声轨工坊，[笑] 这一句由你电脑上的本地模型直接生成。';
            toast('已填入示例，待会点「生成语音」就能听效果。');
          }
        },
        {
          selector: '#d-events',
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
          selector: '[data-tab="chapter"]',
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
          selector: '#clone-mic button',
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
          side: 'bottom',
          title: '发音词典：改读法，不改字幕',
          desc: '人名或多音字读错时，打开「发音词典」添加词条。预览可分别检查原文和朗读文本，字幕仍使用原句。'
        },
        {
          selector: function () {
            var trim = $('out-trim-toggle');
            return isVisible(trim) ? trim : document.querySelector('[data-tab="outputs"]');
          },
          side: 'right',
          before: function () { switchTab('outputs'); },
          title: '成品库：裁剪波形、校对字幕',
          desc: '打开一条 WAV 成品，再点「开启区间裁剪」拖选或填起止时间。试听后另存，原音频与字幕不动。双击字幕或按 F2 可改字。母带精修可选去齿音和质感，并查看实测响度。'
        },
        {
          selector: '#v-presets',
          side: 'bottom',
          before: function () { switchTab('convert'); },
          title: '直接录一段，再用原声对比',
          desc: '在变声转换直录，或一次拖入最多 20 条录音。选韵律预设和目标音色，生成后用 A/B 切换回听，满意可套用母带另存。'
        },
        {
          selector: '#help-open',
          side: 'bottom',
          title: '迁移工作室配置',
          desc: '换电脑前，从「帮助 → 诊断日志」或 Ctrl+K 导出配置备份。导入会先显示差异。备份不含密钥、模型和录音，但可能含私人稿件。'
        },
        {
          selector: '#plugins-open',
          side: 'bottom',
          title: '插件中心：按需装高阶玩法',
          desc: '在插件中心点「安装」或「启用」，从侧栏打开插件。每个插件都有使用指南，按 F1 也能查看。'
        }
      ]
    };
  }

  function buildChapterTour(helpers) {
    return {
      id: 'chapter',
      onDone: function () {
        if (helpers && helpers.onComplete) helpers.onComplete();
        toast('整篇配音引导完成！点「生成整章」就能合成并导出成品。');
      },
      steps: [
        {
          selector: '#chapter-source',
          side: 'bottom',
          before: function () {
            switchTab('chapter');
            var review = $('chapter-review');
            var editBtn = $('chapter-edit-source');
            if (review && !review.hidden && editBtn) editBtn.click();
            if (helpers && helpers.fillDemoOnly) helpers.fillDemoOnly();
          },
          title: '① 粘贴正文或导入 TXT',
          desc: '空白时会填入示例。可粘贴正文、批量导入章节文件，或用「整本拆章」处理 TXT、Markdown、DOCX、EPUB。'
        },
        {
          selector: '#chapter-parse',
          side: 'right',
          before: function () { switchTab('chapter'); },
          title: '② 自动识别对白与说话人',
          desc: '点击「识别对白并标注」（直接点“下一步”会自动帮你点击），程序会自动区分旁白和角色台词。'
        },
        {
          selector: '#chapter-document',
          side: 'top',
          before: function () {
            switchTab('chapter');
            var review = $('chapter-review');
            var parseBtn = $('chapter-parse');
            if (review && review.hidden && parseBtn) parseBtn.click();
          },
          title: '③ 划选文字改角色或加语气',
          desc: '彩色下划线代表已识别角色，虚线代表待确认。点击下划线或划选任意句子即可换音色或单句调语气（Alt+N 跳下一处）。'
        },
        {
          selector: '#chapter-go',
          side: 'top',
          before: function () { switchTab('chapter'); },
          title: '④ 生成整章并导出多格式成品',
          desc: '生成后可导出 WAV、MP3、分轨与 SRT。用「接力 / 交付」送进混音台，按 ? 查看快捷键。完成多章后可打包专辑，统一响度并附章节表或时间戳。'
        }
      ]
    };
  }

  function bindTourControls() {
    var u = els();
    if (!u.layer) return;
    u.prev.onclick = function () { renderStep(activeIndex - 1); };
    u.next.onclick = function () {
      if (!activeTour) return;
      if (activeIndex >= activeTour.steps.length - 1) stop(true);
      else renderStep(activeIndex + 1);
    };
    u.skip.onclick = function () { stop(false); };
    u.close.onclick = function () { stop(false); };

    window.addEventListener('resize', schedulePosition);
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
    startPlugin: function (steps) { start({ steps }); },
    startQuick: function (helpers) { start(buildQuickTour(helpers)); },
    startChapter: function (helpers) { start(buildChapterTour(helpers)); },
    stop: stop,
    isActive: function () { return !!activeTour; }
  };
})(window);
