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
        ['#aid-cast-box, #aid-empty', '设置剧组与镜头', '分镜生成后展开「剧组音色」。展开单镜可上移、下移、插入、按光标拆分或合并相邻同角色镜头；勾选多镜可统一改角色或停顿。'],
        ['#aid-qa, #aid-empty', '质检前先看变更', '生成分镜后才显示「AI 质检修复」。先预览哪些对白、角色或段落会改，再应用；不满意还可撤销，也可选仅本地检查。'],
        ['#aid-to-chapter, #aid-empty', '发送到整篇配音草稿', '不用先生成音频即可发送。章节里会另存草稿，保留剧组映射和单句表演设置；也可从多角色章节把项目交回 AI 导演。'],
        ['#aid-synth-all, #aid-empty', '合成、续录与导出', '点 ▶ 先试一句；Take 是同一镜头的不同录音，可试听或锁定喜欢的一版。点「合成全篇」并在中断后续录，最后从成品库试听、裁剪或导出。']
      ],
      tip: '想换一篇稿件，先新建工程。重新分镜会替换当前分镜和录音选择，删除工程会同时删除该工程的镜头录音。'
    },
    'english-listening-studio': {
      title: '英语听力工坊', goal: '制作听力材料和逐句字幕',
      steps: [
        ['.els-tpls', '载入一份脚本', '先点「载入雅思示例」或「载入托福示例」。也可以自己写，每行一句，开头写说话人，例如 Amy: Good morning.'],
        ['#els-script', '区分字幕与读音', '需要让数字读得自然时，用两条竖线分隔。例如 Amy: Room 304 || Room three oh four。左边显示，右边朗读。'],
        ['.els-bar', '选口音、语速和停顿', '首次试用可保持自动音色。需要稳定主声时，选已有音色或点「一键生成考官音色」，只锁定第一位说话人。'],
        ['#els-go', '生成后逐句精听', '点「生成听力材料」，完成后点任意一行跳到该句。勾选「单句循环」反复听，勾选「遮罩盲听」后点句子查看答案。'],
        ['#els-dl-json', '带走练习材料', '下载 WAV 音频和 SRT 字幕。需要把逐句起止时间、显示文本和朗读文本带入其他工具时，再导出时间轴 JSON。']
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
    'voice-director-pro': {
      title: '声音实验室', goal: '比较多版试音，留下喜欢的声音',
      steps: [
        ['.vdp-seg', '确定要比较的声音', '从零开始选「文字捏声」。已经有合适的角色声音，选「已有音色」再从列表选择。'],
        ['#vdp-templates', '选模板、写短台词', '点「纪录片旁白」等模板，或自己描述语气。台词用一两句话，所有版本都读同一句。'],
        ['#vdp-batch-mode', '选择对比维度', '第一次选「引导强度」听三个版本。想换声音细节选随机种子，想比较表演方式选四种情绪。'],
        ['#vdp-run', '试听并保存', '点「批量生成对比」。逐个播放结果，满意的点「存为音色」并命名，或下载 WAV。']
      ],
      tip: '试音不会全部自动保存。重新生成前，请先保存想保留的版本。'
    }
  };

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
    $('guide-tour').hidden = !ready;
    $('guide-open').textContent = ready ? '打开插件' : '前往插件中心';
    function open() {
      modal.close(dialog);
      modal.close($('help-modal'));
      if (!ready) { $('plugins-open').click(); return; }
      modal.close($('plugin-modal'));
      switchTab(tab);
    }
    $('guide-open').onclick = open;
    $('guide-tour').onclick = () => {
      open();
      VoiceTrackTour.startPlugin(guide.steps.map(([selector, title, desc]) => ({
        selector: () => Array.from(panel.querySelectorAll(selector)).find(node => node.getClientRects().length),
        title, desc
      })));
    };
    modal.open(dialog);
  }

  function bind() {
    const { el } = VoiceTrackCore;
    $('guide-list').replaceChildren(...Object.entries(guides).map(([id, guide]) =>
      el('button', { type: 'button', 'data-guide': id, onclick: () => show(id) },
        el('strong', {}, guide.title), el('span', {}, guide.goal))));
  }

  return { bind, show, get: id => guides[id] };
})();
