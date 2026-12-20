'use strict';

// The same steps power offline reading and the in-panel spotlight tour.
const VoiceTrackGuides = (() => {
  const guides = {
    'ai-director': {
      title: 'AI 导演', goal: '把故事做成多角色配音',
      steps: [
        ['.aid-project-bar', '新建或接着做', '首次使用可直接粘贴文稿，输入工程名会自动保存。「历史工程」用来切换旧稿。「新建空白工程」会保留当前工程，再打开一份空稿。'],
        ['#aid-load-sample', '从示例开始', '点「新建示例工程」会另建一份《旧书店》，自动生成分镜，无需密钥。想用自己的文稿，可导入 TXT、Word 或直接粘贴。'],
        ['#aid-plan-local', '将自己的文稿拆成台词', '点「本地分镜（免 Key）」。每一镜是一段要读的台词。示例已有分镜，可跳过这一步。使用云端 AI 前，请先展开「AI 模型接入」并确认文稿可以发给服务商。'],
        ['#aid-cast-box summary, #aid-cast-box', '设置剧组与镜头', '分镜生成后展开「剧组音色」。展开单镜可上移、下移、插入、按光标拆分或合并相邻同角色镜头；勾选多镜可统一改角色或停顿。',
          ['#aid-article', '先准备角色台词', '粘贴文稿并生成分镜后，右侧会出现「剧组音色」，可给每个角色分配声音。']],
        ['#aid-qa', '质检前先看变更', '生成分镜后才显示「AI 质检修复」。先预览哪些对白、角色或段落会改，再应用；不满意还可撤销，也可选仅本地检查。',
          ['#aid-cfg-box summary, #aid-empty', '分镜完成后再质检', '生成分镜后可选本地检查。如需云端 AI，请先配置并确认文稿允许发送给服务商。']],
        ['#aid-to-chapter', '发送到整篇配音草稿', '不用先生成音频即可发送。章节里会另存草稿，保留剧组映射和单句表演设置；也可从多角色章节把项目交回 AI 导演。',
          ['#aid-empty', '分镜表会出现在这里', '生成分镜后，点表中的「发送到整篇配音」即可保留剧组和表演设置，无需先合成。']],
        ['#aid-synth-all', '合成、续录与导出', '点 ▶ 先试一句；Take 是同一镜头的不同录音，可试听或锁定喜欢的一版。点「合成全篇」并在中断后续录，最后从成品库试听、裁剪或导出。',
          ['#aid-stepper [data-step="synth"], #aid-plan-local', '分镜完成后进入配音阶段', '核对角色后可在分镜表试读单句，再点「合成全篇」。中断后可续录。']]
      ],
      tip: '想换一篇稿件，先新建工程。重新分镜会替换当前分镜和录音选择，删除工程会同时删除该工程的镜头录音。'
    },
    'english-listening-studio': {
      title: '英语听力工坊', goal: '制作分角色听力、跟读和听写练习',
      steps: [
        ['.els-tpls', '载入一份脚本', '载入雅思或托福示例，也可导入 TXT、DOCX、SRT、JSON。手写脚本时，每行例如 Amy: Good morning.'],
        ['#els-script', '区分字幕与读音', '需要让数字读得自然时，用两条竖线分隔。例如 Amy: Room 304 || Room three oh four。左边显示，右边朗读。'],
        ['#els-speakers', '每位说话人锁定独立音色', '脚本中的每位说话人都可选已有音色，也可按当前英美口音生成并锁定。初次试用也可保持自动音色。'],
        ['#els-shadow', '给跟读留出时间', '选句长 ×1.0、×1.5 或固定 2000 毫秒来留白，听完上一句即可跟读。字幕与时间轴自动对齐。'],
        ['#els-dictation', '逐句精听与挖空听写', '生成后可单句循环或遮罩试听。勾选「挖空听写」，填写单词和数字后点「评分」，可只重听错句。',
          ['#els-go', '先生成听力材料', '生成后会出现逐句播放和「挖空听写」，可循环播放单句、填写答案、评分并重听错句。']],
        ['#els-dl-json', '带走练习材料', '生成后选择原始 WAV 或统一响度母带；下载 SRT 或时间轴 JSON，保留跟读留白对应的起止时间。']
      ],
      tip: '先用两句短对话测试。生成期间可以停止，长句建议拆成几行。'
    },
    'text-normalizer': {
      title: '读音规范化', goal: '让日期、金额和数字读得自然',
      steps: [
        ['#tn-mode', '按朗读语言选模式', '选中文或英文。想先看效果，点对应示例即可同时填入原文和结果。'],
        ['#tn-in', '粘贴原文', '试试“本月增长 18.5%”。网页或 Markdown 文稿可勾选清理标记与网址。'],
        ['#tn-run', '生成并核对', '点「一键规范化」，检查右侧结果里的金额、日期和编号。需要保留特殊读法时，可直接修改结果。'],
        ['.tn-actions', '送去配音', '单人朗读选「发送到单音色长文」，多人对白选「发送到多角色章节」。也可以复制结果到其他工具。']
      ],
      tip: '文本处理在本地完成，无需生成音频。发送前请先保存目标页里正在编辑的文稿。'
    },
    'soundscape-mixer': {
      title: '场景混音台', goal: '把角色分轨、环境声与音效合成一幕广播剧',
      steps: [
        ['#scm-drop', '导入已对齐的人声', '从整篇配音或导演接力分轨，再给轨道添加滤镜、选择空间。也可选 WAV、MP3 和配套 SRT。每条录音从时间轴零点开始。'],
        ['#scm-preset', '给人物安排位置', '两个人隔桌交谈，可先选双人预设；旁白留在中间。戴上耳机微调声像和音量。'],
        ['#scm-ambience', '给房间加一点声音', '试试细雨或壁炉。先从低音量开始，再听人声出现时环境声的闪避效果。'],
        ['#scm-add', '在一句话后放上音效', '用字幕边界或输入秒数定位，再加门铃、敲门或闷雷。自己的短音效不能超过 15 秒。'],
        ['#scm-preview', '先听左右和衔接', '添加人声后试听混音，检查开头与结尾的淡入淡出，确认音效没有盖过台词。'],
        ['#scm-export', '归档立体声成品', '添加人声后即可导出。选 WAV 方便后期剪辑，选 MP3 便于分享。导出会写入成品库，有字幕时可一并下载。']
      ],
      tip: '分轨请保留各自开头的静音，否则角色台词会同时响起。'
    },
    'video-dubbing-studio': {
      title: '视频对轨配音', goal: '让译文贴合原片字幕的起止时间',
      steps: [
        ['#vd-open, #vd-video', '打开本地视频', '选 MP4、WebM 或 MOV。播放器只在本机读取视频，能否播放取决于当前 Chromium 支持的编码。'],
        ['#vd-open-subs, #vd-open-text', '读入双语字幕', '导入 SRT、VTT 或粘贴字幕。双行字幕第一行是原文，第二行是待配音的译文；单行可以直接改。'],
        ['#vd-list .vd-row .vd-bar, #vd-roles', '逐句指定声音', '点击句子的时间定位画面，核对译文，给角色选音色或填入这句的语气。',
          ['#vd-empty, #vd-list', '字幕台词会出现在这里', '导入字幕后，每句会显示时间码。展开台词就能设置角色、音色与语气。']],
        ['#vd-run', '先对齐，再精简', '导入字幕后才能开始配音。合成时可暂停续录。轻微超时可用不变调压缩；超出窗口较多时，优先精简台词再单句重录。'],
        ['#vd-export', '带走单独音轨', '超时句可先预览 AI 缩句，采用重录后可撤销。导出 WAV 或 MP3 及单语或双语 SRT，在剪辑软件中从零点摆放。不会改写原视频。']
      ],
      tip: '不导入视频也可以先用字幕试配。若原声与配音重叠，把原片音量调低。'
    },
    'voice-director-pro': {
      title: '声音实验室', goal: '比较多版试音，留下喜欢的声音',
      steps: [
        ['.vdp-seg', '确定要比较的声音', '从零开始选「文字捏声」。已经有合适的角色声音，选「已有音色」再从列表选择。'],
        ['#vdp-templates, #vdp-voice, .vdp-seg', '选模板、写短台词', '点「纪录片旁白」等模板，或自己描述语气。台词用一两句话，所有版本都读同一句。'],
        ['#vdp-batch-mode', '选择对比维度', '初次可用三档引导强度。矩阵模式用两档引导和两档温度交叉盲听；种子模式可填 2–4 个自选值或留空随机。'],
        ['#vdp-reveal, .vdp-card', '先盲听，再看参数和波形', '矩阵试音先显示 A/B/C/D，可从波形、时长和实测 LUFS/dBTP 辅助对比，满意再揭晓。',
          ['#vdp-text', '准备统一的试音台词', '输入一两句短台词，让每个版本读同一段话，方便比较。']],
        ['.vdp-card-foot', '留下声音或继续精修', '可存为音色，或把本卡描述和参数存为文字捏声预设。点「发往快速配音精修」会带上台词和当前参数。',
          ['#vdp-run', '批量生成再挑选', '生成后先盲听各版本，矩阵模式可揭晓参数。用结果卡片底部的按钮保存音色或发往快速配音精修。']]
      ],
      tip: '试音不会全部自动保存。重新生成前，请先保存想保留的版本。'
    }
  };

  function launch(id) {
    const { modal } = VoiceTrackCore;
    const guide = guides[id];
    const tab = 'plugin:' + id;
    const panel = document.querySelector('[data-panel="' + tab + '"]');
    modal.close($('plugin-guide-modal'));
    modal.close($('help-modal'));
    if (panel?.dataset.ready !== 'true') {
      const dialog = $('plugin-modal');
      if (!dialog.open) $('plugins-open').click();
      const row = '[data-catalog-id="' + id + '"]';
      VoiceTrackTour.startPlugin([
        { selector: row + ' .md-row-name, #pl-source', title: '找到「' + guide.title + '」',
          desc: '在插件目录里找到这个名称。如果没有列出，请刷新目录。' },
        { selector: row + ' [data-enable-plugin], ' + row + ' .lib-actions, #pl-refresh',
          title: '安装或启用后继续', desc: '结束引导后，点「安装」或「启用」。再点插件旁的「指南」即可逐步学习。引导不会自动安装插件。' }
      ], dialog);
      return;
    }
    modal.close($('plugin-modal'));
    switchTab(tab);
    VoiceTrackTour.startPlugin(guide.steps.map(([selector, title, desc, fallback]) => ({
      scope: panel, selector, title, desc, fallback
    })));
  }

  function show(id) {
    const guide = guides[id];
    const { el, modal } = VoiceTrackCore;
    const dialog = $('plugin-guide-modal');
    const tab = 'plugin:' + id;
    const panel = document.querySelector('[data-panel="' + tab + '"]');
    const ready = panel?.dataset.ready === 'true';
    $('guide-title').textContent = guide.title + ' · 使用指南';
    $('guide-steps').replaceChildren(...guide.steps.map(([, title, desc]) =>
      el('li', {}, el('strong', {}, title), el('p', {}, desc))));
    $('guide-tip').textContent = guide.tip;
    $('guide-close').onclick = () => modal.close(dialog);
    $('guide-tour').textContent = ready ? '逐步引导 →' : '安装与启用引导 →';
    $('guide-open').textContent = ready ? '打开插件' : '前往插件管理';
    function open() {
      modal.close(dialog);
      modal.close($('help-modal'));
      if (!ready) { $('plugins-open').click(); return; }
      modal.close($('plugin-modal'));
      switchTab(tab);
    }
    $('guide-open').onclick = open;
    $('guide-tour').onclick = () => launch(id);
    modal.open(dialog);
  }

  function bind() {
    const { el } = VoiceTrackCore;
    $('guide-list').replaceChildren(...Object.entries(guides).map(([id, guide]) =>
      el('div', { class: 'guide-plugin', 'data-help-page': 'plugin:' + id },
        el('button', { type: 'button', class: 'guide-start', 'data-guide': id, onclick: () => launch(id) },
          el('strong', {}, guide.title), el('span', {}, guide.goal)),
        el('button', { type: 'button', class: 'btn btn-sm btn-ghost', 'aria-label': guide.title + '使用说明',
          onclick: () => show(id) }, '说明'))));
  }

  return { bind, show, launch, get: id => guides[id] };
})();
