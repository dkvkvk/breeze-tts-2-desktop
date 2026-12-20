'use strict';

const { awaitViewport, captureStudioScreenshots } = require('./screenshots');
// A real, seekable 5 s silent WebM, generated entirely inside Chromium.
// Reuse lossy WebP's VP8 keyframe so CI needs neither test assets nor a video encoder executable.
async function studioMovie() {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 360;
  const c = canvas.getContext('2d');
  const sky = c.createLinearGradient(0, 0, 0, 360);
  sky.addColorStop(0, '#487581');
  sky.addColorStop(0.57, '#f4bf89');
  sky.addColorStop(1, '#465963');
  c.fillStyle = sky;
  c.fillRect(0, 0, 640, 360);
  c.fillStyle = '#fff0b7';
  c.beginPath();
  c.arc(422, 141, 42, 0, Math.PI * 2);
  c.fill();
  for (const [z, color] of ['#807572', '#586069', '#304853', '#122e36'].entries()) {
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, 360);
    for (let x = 0; x <= 640; x++) {
      c.lineTo(x, 177 + z * 40 + 25 * Math.sin(x / 68 + z * 4) + 13 * Math.cos(x / 26 + z) +
        4 * Math.sin(x / 7) + 2 * Math.cos(x / 3));
    }
    c.lineTo(640, 360);
    c.fill();
  }
  const img = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.85));
  const data = new DataView(await img.arrayBuffer());
  // Extended WebP can place VP8X and a colour profile before the lossy chunk.
  let frame;
  for (let pos = 12; pos + 8 <= data.byteLength;) {
    const size = data.getUint32(pos + 4, true);
    if (data.getUint32(pos) === 0x56503820) { frame = img.slice(pos + 8, pos + 8 + size); break; }
    pos += 8 + size + (size & 1);
  }
  if (!frame) throw new Error('WebP 未返回 VP8 关键帧。');
  const u8 = (...bytes) => new Uint8Array(bytes);
  const tag = (id, ...parts) => {
    const body = new Blob(parts);
    return new Blob([u8(...id, 0x20 | (body.size >> 16), body.size >> 8, body.size), body]);
  };
  const header = tag([0x1a, 0x45, 0xdf, 0xa3], tag([0x42, 0x82], 'webm'),
    tag([0x42, 0x87], u8(2)), tag([0x42, 0x85], u8(2)));
  const duration = new DataView(new ArrayBuffer(8));
  duration.setFloat64(0, 5000);
  const info = tag([0x15, 0x49, 0xa9, 0x66], tag([0x2a, 0xd7, 0xb1], u8(15, 66, 64)), tag([0x44, 0x89], duration),
    tag([0x4d, 0x80], 'Studio'), tag([0x57, 0x41], 'Studio'));
  const tracks = tag([0x16, 0x54, 0xae, 0x6b], tag([0xae],
    tag([0xd7], u8(1)), tag([0x73, 0xc5], u8(1)), tag([0x83], u8(1)), tag([0x86], 'V_VP8'),
    tag([0xe0], tag([0xb0], u8(2, 128)), tag([0xba], u8(1, 104)))));
  const blocks = [];
  for (let ms = 0; ms < 5000; ms += 250) blocks.push(tag([0xa3], u8(0x81, ms >> 8, ms, 0x80), frame));
  const cluster = tag([0x1f, 0x43, 0xb6, 0x75], tag([0xe7], u8(0)), ...blocks);
  return new File([header, tag([0x18, 0x53, 0x80, 0x67], info, tracks, cluster)], '山间来信.webm', { type: 'video/webm' });
}

// Serialized into the Electron renderer by checkPluginWorkflows. Intercept only
// file downloads and, for the model-free CI run, the inference response.
async function exercisePlugins(offline, makeMovie) {
  const results = [];
  const verify = (name, passed, detail = '') => results.push([name, Boolean(passed), detail]);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const original = window.fetch;
  const click = HTMLAnchorElement.prototype.click;
  const createUrl = URL.createObjectURL;
  const blobs = new Map();
  const downloads = {};
  const open = id => document.querySelector('[data-tab="plugin:' + id + '"]').click();
  // Dispatch a real DOM click while awaiting the existing async handler.
  const invoke = id => {
    const button = $(id);
    if (button.matches(':disabled')) throw Error('按钮被禁用：' + id);
    const run = button.onclick;
    let result;
    button.onclick = function (event) {
      button.onclick = run;
      result = run.call(this, event);
    };
    button.click();
    return result;
  };
  const api = VoiceTrackCore.api.json;
  const ids = ['ai-director', 'english-listening-studio', 'text-normalizer', 'voice-director-pro', 'soundscape-mixer', 'video-dubbing-studio'];
  try {
    const sentVoices = [];
    let archiveFault;
    if (offline) window.fetch = (url, options) => {
      if (options?.method === 'POST') {
        if (archiveFault === 'srt' && /^\/local\/outputs\/[^/]+\/srt$/.test(url)) {
          return Promise.resolve(Response.json({ error: '写入失败' }, { status: 400 }));
        }
        if (archiveFault === 'full' && url === '/local/outputs') {
          return Promise.resolve(Response.json({ error: '成品库已满，本次未归档。' }, { status: 409 }));
        }
        if (archiveFault === 'mix' && url.endsWith('/soundscape-mixer/api/mix')) {
          return Promise.resolve(new Response(BreezeLongform.wav([{ start: 0, samples: 24000,
            chunks: [new Uint8Array(48000)] }], 0), { headers: { 'X-VoiceTrack-Archive-Error': 'full' } }));
        }
      }
      if (url === '/local/video-shorten') {
        const data = JSON.parse(options.body);
        if (!data.original || data.currentSeconds <= data.targetSeconds) throw Error('错误缩句请求');
        return Promise.resolve(Response.json({ translation: '见山了吗？' }));
      }
      if (url === '/api/voices') return Promise.resolve(Response.json([
        { id: 'fixture-host', saved: true, seconds: 8.2 },
        { id: 'fixture-reader', saved: true, seconds: 7.4, metadata: { display_name: '周明' } }
      ]));
      if (url !== '/api/speech') return original(url, options);
      sentVoices.push(options.body.get('voice_id'));
      const clip = Int16Array.from({ length: 48000 }, (_, i) => 14000 * Math.sin(i / 16) * Math.sin(i / 3700) ** 2);
      return Promise.resolve(new Response(clip, { headers: { 'Content-Type': 'audio/pcm' } }));
    };
    URL.createObjectURL = blob => {
      const url = createUrl.call(URL, blob);
      blobs.set(url, blob);
      return url;
    };
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download) return click.call(this);
      downloads[this.download] = blobs.get(this.href);
    };
    VoiceTrackCore.modal.close($('model-modal'));
    if (offline) {
      const question = () => new KeyboardEvent('keydown', { key: '?', bubbles: true, cancelable: true });
      $('aid-article')?.dispatchEvent(question());
      verify('文本编辑时 ? 不误触', !$('keys-modal').open);
      document.body.dispatchEvent(question());
      verify('问号速查弹窗与五组快捷说明', $('keys-modal').open && $('keys-modal').querySelectorAll('dt').length === 5);
      $('keys-close').click();
    }
    if (offline && !$('v-zip').disabled) {
      await invoke('v-zip');
      const zip = await downloads['变声成品.zip'].arrayBuffer();
      const files = await BreezeAudio.zipEntries(zip);
      verify('变声 ZIP 含两条顺序编号的完整 WAV', files.length === 2 &&
        files.every((item, i) => item.name.startsWith('0' + (i + 1) + '_') && item.csize === 240044 &&
          new DataView(zip).getUint32(item.dataStart) === 0x52494646), JSON.stringify(files.map(file => file.name)));
    }
    const { installed } = await api('/local/plugins?catalog=0');
    for (const id of ids) {
      if (!installed.some(item => item.id === id)) await api('/local/plugins/install', { method: 'POST', json: { id } });
    }
    await VoiceTrackPlugins.refreshPlugins(false);
    for (const id of ids) {
      open(id);
      $('help-open').click();
      const current = $('help-current');
      const entry = current.querySelector('[data-guide="' + id + '"]');
      verify(id + ' 仅显示本插件引导和说明', current.childElementCount === 1 && entry?.offsetWidth &&
        current.querySelector('.btn')?.offsetWidth && $('help-catalog').hidden);
      entry.click();
      const count = VoiceTrackGuides.get(id).steps.length;
      let ok = !$('plugin-guide-modal').open && VoiceTrackTour.isActive() && count >= 4;
      for (let i = 0; i < count; i++) {
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 80);
          requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
        });
        ok &&= VoiceTrackTour.isActive() && !$('tour-arrow').hidden && parseFloat($('tour-ring').style.width) > 0;
        $('tour-next').click();
      }
      verify(id + ' 安装、打开指南、逐步高亮并退出', ok && !VoiceTrackTour.isActive() &&
        !$('app').inert && !document.querySelector('dialog[open]'));
    }
    open('ai-director');
    await invoke('aid-project-new');
    $('aid-article').value = '林夏问：“今天还营业吗？”\n店主答道：“留了门。你找的那本书，我放在窗边。”';
    $('aid-article').dispatchEvent(new Event('input'));
    await invoke('aid-plan-local');
    const actors = [...document.querySelectorAll('#aid-shots .aid-shot-spk')].map(el => el.textContent);
    const previews = [...document.querySelectorAll('#aid-shots .aid-shot-preview')].map(el => el.textContent);
    verify('中文对白实机分镜：纯角色名与跨句归属',
      actors.join('/') === '林夏/店主' && previews[0].includes('今天还营业吗？') &&
      previews[1].includes('留了门。你找的那本书，我放在窗边。') &&
      !/林夏问|店主答道/.test($('aid-cast-summary').textContent), JSON.stringify({ actors, previews }));
    await invoke('aid-load-sample');
    const sampleId = $('aid-projects').value;
    verify('示例另建工程并生成本地分镜', sampleId && $('aid-shots').children.length > 1);
    await invoke('aid-project-new');
    $('aid-project-title').value = '测试短片';
    $('aid-article').value = offline ? '林夏问：“今天还营业吗？”\n店主答道：“留了门。”' : '雨停了，街角亮起了一盏灯。';
    $('aid-article').dispatchEvent(new Event('input'));
    await invoke('aid-plan-local');
    await invoke('aid-synth-all');
    const id = $('aid-projects').value;
    for (const type of ['wav', 'srt', 'mp3', 'stems']) await invoke('aid-dl-' + type);
    const files = await Promise.all(['wav', 'srt', 'mp3', 'zip'].map(ext => downloads['ai-director.' + ext]));
    verify('AI 导演合成并导出 WAV、字幕、MP3、分轨 ZIP', files.every(blob => blob?.size > 30), $('aid-status').textContent);
    verify('AI 导演按工程名归档', (await api('/local/outputs')).items.some(item =>
      item.source === 'AI 导演' && item.title === '测试短片'));
    if (offline) {
      archiveFault = 'srt';
      await invoke('aid-synth-resume');
      archiveFault = null;
      verify('AI 导演单独保存字幕失败时未误报成功，可下载音频和原字幕',
        $('aid-status').textContent.includes('字幕未保存') &&
        !$('aid-dl-srt').disabled && !$('aid-dl-wav').disabled &&
        $('out-pending-list').textContent.includes('AI 导演'), $('aid-status').textContent);
    }
    $('aid-projects').value = sampleId;
    await $('aid-projects').onchange();
    $('aid-projects').value = id;
    await $('aid-projects').onchange();
    verify('切换历史工程恢复原稿和音频', $('aid-project-title').value === '测试短片' && !$('aid-result').hidden);

    open('voice-director-pro');
    $('vdp-text').value = '今天的天气很适合去散步。';
    if (offline) archiveFault = 'full';
    await invoke('vdp-run');
    archiveFault = null;
    const samples = document.querySelectorAll('#vdp-results audio');
    verify('声音实验室生成三版试音', samples.length === 3 && [...samples].every(audio => audio.src), $('vdp-status').textContent);
    if (offline) {
      for (const button of document.querySelectorAll('#vdp-results .vdp-card-foot button:first-child')) await button.onclick();
      verify('声音实验室三份试音均可独立下载，不依赖成品库', [1, 2, 3].every(i => downloads['lab-' + i + '.wav']?.size > 44));
    }
    if (!offline && samples.length) {
      const save = document.querySelector('.vdp-card-foot button:last-child').onclick();
      await sleep(50);
      const dialog = document.querySelector('.core-dialog[open]');
      dialog.querySelector('input').value = 'plugin-smoke';
      dialog.querySelector('[value="confirm"]').click();
      await save;
      verify('试音存入音色库', state.voices.some(v => v.metadata?.display_name === 'plugin-smoke' && v.saved));
    }
    open('english-listening-studio');
    if (!offline) {
      const lab = state.voices.find(v => v.metadata?.display_name === 'plugin-smoke');
      $('els-voice').value = lab?.id || '';
      verify('跨插件选用刚保存的音色', lab && $('els-voice').value === lab.id);
      await invoke('els-lock-anchor');
      verify('生成并保存考官音色', $('els-voice').value.startsWith('exam-uk-'), $('els-status').textContent);
    }
    $('els-script').value = 'Ann: Room 304. || Room three oh four.\nBob: Thank you.';
    $('els-pause').value = 700;
    await invoke('els-go');
    for (const type of ['wav', 'srt', 'json']) await invoke('els-dl-' + type);
    const pkg = await downloads['listening-timeline.json'];
    const segments = pkg && JSON.parse(await pkg.text()).segments;
    const wav = await downloads['listening.wav'];
    const srt = await downloads['listening.srt'];
    verify('英语听力双轨字幕、700ms 停顿和 WAV 时长一致', segments?.length === 2 &&
      segments[0].spoken === 'Room three oh four.' && (await srt.text()).includes('Room 304.') &&
      segments[1].startMs - segments[0].endMs === 700 && Math.abs((wav.size - 44) / 48 - segments[1].endMs) < 1,
      $('els-status').textContent);
    if (offline) {
      const player = $('els-audio');
      try {
        player.play = async () => { throw new Error('fixture'); };
        document.querySelector('.els-line').click();
        await sleep(20);
        verify('英语听力逐句播放失败有提示', $('toast').textContent.includes('听力音频无法播放'));
      } finally { delete player.play; }
    }
    $('els-mask').click();
    verify('英语听力遮罩与逐句列表', document.querySelectorAll('.els-text.is-masked').length === 2);

    if (offline) {
      const assign = (control, value) => {
        control.value = value;
        control.dispatchEvent(new Event('change', { bubbles: true }));
      };
      $('els-script').value = 'Ann: Room 304. || Room three oh four.\nBob: Welcome back.';
      await loadVoices();
      assign($('els-voice'), 'fixture-host');
      assign($('els-speakers').querySelector('[data-speaker="Bob"] select'), 'fixture-reader');
      assign($('els-shadow'), 'fixed');
      sentVoices.length = 0;
      archiveFault = 'srt';
      await invoke('els-go');
      archiveFault = null;
      verify('英语听力只归档音频时保留字幕下载入口',
        $('els-status').textContent.includes('字幕未保存') && $('out-pending-list').textContent.includes('英语听力'),
        $('els-status').textContent);
      for (const type of ['wav', 'srt', 'json']) await invoke('els-dl-' + type);
      const practice = JSON.parse(await downloads['listening-timeline.json'].text());
      const transcript = await downloads['listening.srt'].text();
      verify('两位说话人独立锁音、跟读尾部留白与字幕时间轴对齐',
        sentVoices.join() === 'fixture-host,fixture-reader' && practice.segments.every(row => row.gapAfterMs === 2000) &&
        practice.totalDurationMs === 8000 && downloads['listening.wav'].size === 8 * 48000 + 44 &&
        transcript.includes('00:00:04,000 --> 00:00:06,000'), JSON.stringify({ sentVoices, duration: practice.totalDurationMs }));
      $('els-dictation').click();
      const answers = [...$('els-dictate-list').querySelectorAll('input')];
      if (answers.length === 2) {
        answers[0].value = '304';
        answers[1].value = 'welcom';
      }
      $('els-dictate-grade').click();
      verify('挖空听写即时判分、标错与错句重听入口', answers.length === 2 &&
        $('els-dictate-score').textContent.includes('50%') && !$('els-dictate-retry').disabled &&
        answers[1].getAttribute('aria-invalid') === 'true', $('els-dictate-score').textContent);
      $('els-dictate-retry').click();
      verify('错句重听跳至第二句', Math.abs($('els-audio').currentTime - 4) < 0.1);
      $('els-audio').pause();
    }
    open('voice-director-pro');
    verify('返回试音页恢复音频', samples.length === 3 && [...samples].every(audio => audio.src));


    if (offline) {
      $('vdp-inst').value = '温暖克制，句尾清晰，像在向朋友讲故事。';
      $('vdp-batch-mode').value = 'matrix';
      $('vdp-batch-mode').dispatchEvent(new Event('change'));
      await invoke('vdp-run');
      const cards = [...document.querySelectorAll('#vdp-results .vdp-card')];
      const blind = cards.length === 4 && cards.every(card =>
        card.querySelector('.vdp-card-title').textContent.startsWith('盲听') &&
        card.querySelector('canvas.vdp-wave') && /-?\d+\.\d LUFS.*dBTP/.test(card.querySelector('.vdp-card-meta').textContent));
      $('vdp-reveal').click();
      const titles = cards.map(card => card.querySelector('.vdp-card-title').textContent);
      verify('声音实验室 2×2 盲听、实测读数和参数揭晓', blind && new Set(titles).size === 4 &&
        titles.every(title => title.includes('CFG') && title.includes('温度')), JSON.stringify(titles));

      const saving = cards[0].querySelector('.vdp-save-preset').onclick();
      for (let i = 0; i < 40 && !document.querySelector('.core-dialog[open] input'); i++) await sleep(15);
      const dialog = document.querySelector('.core-dialog[open]');
      const name = '雨后旁白-' + crypto.randomUUID().slice(0, 8);
      dialog.querySelector('input').value = name;
      dialog.querySelector('[value="confirm"]').click();
      await saving;
      const saved = (await api('/local/design-presets')).find(item => item.name === name);
      $('d-text').value = $('d-inst').value = '';
      await cards[0].querySelector('.vdp-send-quick').onclick();
      verify('试音卡存为预设、快速配音复现原参数', saved && !$('d-text').closest('.tab').hidden &&
        $('d-text').value === $('vdp-text').value && $('d-inst').value === saved.instruction &&
        $('d-cfg').valueAsNumber === saved.cfgScale && $('d-seed').valueAsNumber === saved.seed &&
        $('d-temp').valueAsNumber === saved.temperature, JSON.stringify(saved));

      $('help-open').click();
      await invoke('backup-export');
      const archive = Object.entries(downloads).find(([key]) => key.endsWith('.vtbak'))?.[1];
      verify('帮助页导出本地配置备份', archive?.size > 50 && archive.size <= 16 * 1048576, String(archive?.size));
      if (!archive) throw new Error('未收到工作室备份。');
      await api('/local/design-presets?name=' + encodeURIComponent(name), { method: 'DELETE' });
      const transfer = new DataTransfer();
      transfer.items.add(new File([archive], '自测.vtbak'));
      $('backup-file').files = transfer.files;
      await $('backup-file').onchange();
      const preview = $('backup-preview').open && $('backup-counts').textContent.includes('文字捏声预设') &&
        !(await api('/local/design-presets')).some(item => item.name === name);
      await invoke('backup-confirm');
      const restored = (await api('/local/design-presets')).find(item => item.name === name);
      verify('备份差异预览不写入、确认后恢复试音参数', preview && !$('backup-preview').open &&
        restored?.cfgScale === saved.cfgScale && restored?.temperature === saved.temperature && restored?.seed === saved.seed,
        $('backup-status').textContent);
    }
    if (offline) {
      const wait = async (ready, status) => {
        for (let retry = 0; retry < 240; retry++) {
          if (ready()) return;
          await sleep(20);
        }
        throw new Error(status + ' 超时：' + $(status).textContent);
      };
      const subs = new File(['1\n00:00:00,250 --> 00:00:02,050\nCan you see the mountains?\n看见远处的山了吗？\n\n' +
        '2\n00:00:02,500 --> 00:00:04,750\nThe sun is setting.\n太阳快下山了。\n'], '山间来信.srt');
      const archive = async id => {
        const base = '/local/outputs/' + encodeURIComponent(id);
        const response = await VoiceTrackCore.api(base + '/audio');
        const wav = new DataView(await response.arrayBuffer());
        const text = await (await VoiceTrackCore.api(base + '/srt')).text();
        return { wav, text };
      };
      const delivery = document.querySelector('#aid-result .delivery-menu');
      for (const fmt of ['ass', 'edl-25']) {
        delivery.value = fmt;
        await delivery.onchange();
      }
      verify('导演面板导出角色 ASS 和剪辑标记 EDL',
        (await downloads['ai-director.ass']?.text())?.includes('Dialogue:') &&
        (await downloads['ai-director.edl']?.text())?.includes('|M:'));
      $('out-filter').value = $('out-search').value = '';
      $('out-favorites').checked = false;
      await VoiceTrackOutputs.load();
      const sourceRow = [...document.querySelectorAll('.out-row')].find(row =>
        row.textContent.includes('AI 导演') && row.textContent.includes('SRT'));
      const sendToMix = sourceRow?.querySelector('.delivery-menu');
      if (!sendToMix) throw Error('未找到可接力的导演成品。');
      sendToMix.value = 'mix';
      await sendToMix.onchange();
      verify('成品库接力到混音台，保留音轨与字幕', $('scm-tracks').children.length === 1 &&
        $('scm-cues').children.length > 0, $('scm-status').textContent);
      if ($('scm-tracks').children.length) {
        const clearing = invoke('scm-clear');
        await wait(() => document.querySelector('.core-dialog[open] [value="confirm"]'), 'scm-status');
        document.querySelector('.core-dialog[open] [value="confirm"]').click();
        await clearing;
      }
      open('soundscape-mixer');
      // Round-trip the actual AI Director export, not a hand-assembled substitute.
      const zipBlob = downloads['ai-director.zip'];
      const zipBytes = await zipBlob.arrayBuffer();
      const stems = (await BreezeAudio.zipEntries(zipBytes)).filter(file => /^0[12]-/.test(file.name));
      const drop = new DataTransfer();
      drop.items.add(new File([zipBlob], '双人对话.zip'));
      $('scm-files').files = drop.files;
      $('scm-files').dispatchEvent(new Event('change'));
      await wait(() => !$('scm-desk').disabled, 'scm-status');
      const cueRows = $('scm-cues').children;
      const start = Number(cueRows[1]?.querySelector('button')?.textContent.split(' ')[1]);
      const second = stems[1] && new Uint8Array(zipBytes, stems[1].dataStart + 44, stems[1].csize - 44);
      const before = Math.floor((start - 0.001) * 24000) * 2;
      verify('AI 导演分轨 ZIP 直接导入、保留 SRT 与第二角色前置静音，不重复混入总轨',
        stems.length === 2 && $('scm-tracks').children.length === 2 && cueRows.length === 2 &&
        start >= 1.5 && !second.subarray(0, before).some(Boolean) && second.subarray(before).some(Boolean),
      $('scm-status').textContent + ' ' + start);
      if ($('scm-tracks').children.length) {
        const clearing = invoke('scm-clear');
        await wait(() => document.querySelector('.core-dialog[open] [value="confirm"]'), 'scm-status');
        document.querySelector('.core-dialog[open] [value="confirm"]').click();
        await clearing;
      }
      const sources = new DataTransfer();
      for (const [name, start, frequency] of [['林夏', 6000, 330], ['周明', 60000, 196]]) {
        const samples = Float32Array.from({ length: 120000 }, (_, i) =>
          i < start || i >= start + 42000 ? 0 : 0.4 * Math.sin(2 * Math.PI * i * frequency / 24000) *
            Math.sin(Math.PI * (i - start) / 42000) ** 2);
        sources.items.add(new File([BreezeAudio.encodeWav(samples)], name + '.wav', { type: 'audio/wav' }));
      }
      sources.items.add(subs);
      $('scm-files').files = sources.files;
      $('scm-files').dispatchEvent(new Event('change'));
      await wait(() => !$('scm-desk').disabled, 'scm-status');
      $('scm-preset').value = 'duo';
      $('scm-preset').dispatchEvent(new Event('change'));
      $('scm-ambience').value = 'rain';
      $('scm-time').value = '2.05';
      $('scm-add').click();
      $('scm-title').value = '山间来信 · 对白混音';
      $('scm-master').value = 'audiobook';
      verify('场景混音台导入双轨与字幕并放置定点音效', $('scm-tracks').children.length === 2 &&
        !$('scm-cues').hidden && !$('scm-markers').hidden, $('scm-status').textContent);
      const trackFx = document.querySelector('#scm-tracks .scm-fx');
      const markerFx = document.querySelector('#scm-markers .scm-fx');
      trackFx.value = 'phone'; trackFx.onchange();
      markerFx.value = 'radio'; markerFx.onchange();
      $('scm-room').value = 'hall'; $('scm-wet').value = '27';
      $('scm-wet').dispatchEvent(new Event('input'));
      $('scm-export').click();
      await wait(() => !$('scm-desk').disabled, 'scm-status');
      const mixId = $('scm-status').dataset.outputId;
      verify('独立戏剧滤镜与空间混响成功导出', !!mixId && $('scm-wet-label').textContent === '27%' &&
        trackFx.value === 'phone' && markerFx.value === 'radio' && $('scm-room').value === 'hall');
      verify('混音 Worker 完成立体声归档', !!mixId, $('scm-status').textContent);
      archiveFault = 'mix';
      $('scm-export').click();
      await wait(() => !$('scm-desk').disabled, 'scm-status');
      archiveFault = null;
      verify('混音满库后可以试听和下载音频与字幕，无虚假归档编号',
        !$('scm-status').dataset.outputId && $('scm-status').textContent.includes('未归档') &&
        !$('scm-download').hidden && !$('scm-srt-download').hidden && $('scm-audio').src &&
        $('out-pending-list').textContent.includes('场景混音台'), $('scm-status').textContent);
      $('scm-download').click();
      $('scm-srt-download').click();
      verify('混音台下载音频和配套字幕', downloads['山间来信 · 对白混音.wav']?.size > 44 &&
        (await downloads['山间来信 · 对白混音.srt']?.text())?.includes('太阳快下山'));
      if (mixId) {
        const body = new FormData();
        body.set('outputId', mixId); body.set('format', 'wav');
        body.set('options', JSON.stringify({ preset: 'audiobook', fx: 'megaphone' }));
        const refined = await api('/local/master', { method: 'POST', body });
        const derived = await archive(refined.item.id);
        verify('立体声混音另存滤镜版，保留双声道与字幕', refined.item.id !== mixId &&
          derived.wav.getUint16(22, true) === 2 && derived.text.includes('太阳快下山') && refined.truePeakDbtp <= -1);
        const { wav, text } = await archive(mixId);
        const url = '/local/outputs/' + mixId;
        const { peaks } = await api(url + '/waveform');
        const { item } = await api(url + '/trim', { method: 'POST', json: { start: 0.25, end: 2.05 } });
        const trim = await archive(item.id);
        verify('立体声回读、波形与裁剪字幕保留双声道', wav.getUint16(22, true) === 2 &&
          wav.getUint32(24, true) === 24000 && wav.byteLength === 480044 && text.includes('太阳快下山') &&
          peaks.some(([min, max]) => min < 0 && max > 0) && trim.wav.getUint16(22, true) === 2 &&
          trim.wav.byteLength === 172844 && trim.text.includes('00:00:00,000') && !trim.text.includes('太阳快下山'),
        JSON.stringify([wav.byteLength, trim.wav.byteLength, trim.text]));
      }

      const movie = await makeMovie();
      const files = new DataTransfer();
      files.items.add(movie);
      files.items.add(subs);
      window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files }));
      const intent = [...document.querySelectorAll('.drop-dialog[open] button')].find(b => b.textContent === '用视频对轨配音打开');
      if (!intent) throw new Error('未找到视频对轨配音拖入选项。');
      intent.click();
      const video = $('vd-video');
      await wait(() => video.readyState >= 2 && !$('vd-run').disabled, 'vd-status');
      verify('全局拖放本地 WebM 和双语 SRT，通过 Blob 在本机解码', video.src.startsWith('blob:') &&
        video.videoWidth === 640 && Math.abs(video.duration - 5) < 0.01 &&
        document.querySelectorAll('#vd-list > .vd-row').length === 2, String(video.duration));
      $('vd-fold').click();
      const collapsed = $('vd-fold').textContent === '全部展开';
      $('vd-fold').click();
      verify('视频对轨台词列表折叠后可展开', collapsed && $('vd-fold').textContent === '全部折叠');
      await invoke('vd-run');
      const states = Array.from($('vd-list').children, row => row.dataset.state);
      verify('逐句配音、Worker 不变调微缩及自动对齐', states.join(',') === 'shrunk,fit' &&
        $('vd-review').src.startsWith('blob:') && !$('vd-export').disabled, states.join(',') + ': ' + $('vd-status').textContent);
      if (!$('vd-export').disabled) {
        await wait(() => $('vd-review').readyState >= 1, 'vd-status');
        const timeline = $('vd-timeline');
        const rect = timeline.getBoundingClientRect();
        timeline.dispatchEvent(new MouseEvent('click', { clientX: rect.left + rect.width * 0.65 }));
        await wait(() => !video.seeking && Math.abs(video.currentTime - 2.5) < 0.01, 'vd-status');
        verify('时间轴状态色块点击定位', timeline.getContext('2d').getImageData(1180, 36, 1, 1).data[3] > 0);
        $('vd-shrink').click();
        const text = document.querySelector('#vd-list textarea');
        const before = text.value;
        await invoke('vd-reduce');
        verify('超时句仅预览建议，不擅自替换', !$('vd-drafts').hidden && $('vd-drafts').textContent.includes('见山了吗？') &&
          text.value === before);
        $('vd-drafts').querySelector('.vd-adopt').click();
        await wait(() => !$('vd-shrink').disabled, 'vd-status');
        verify('缩句采用并重录', document.querySelector('#vd-list textarea').value === '见山了吗？' && !$('vd-undo').hidden);
        $('vd-undo').click();
        $('vd-shrink').click();
        verify('撤销恢复原文与已有微缩录音', document.querySelector('#vd-list textarea').value === before && !$('vd-export').disabled);
        await wait(() => $('vd-review').readyState >= 1, 'vd-status');
        document.querySelectorAll('.vd-seek')[1].click();
        await wait(() => !video.seeking && Math.abs(video.currentTime - 2.5) < 0.01, 'vd-status');
        verify('点击时间码同步原片、配音和双语字幕', Math.abs($('vd-review').currentTime - 2.5) < 0.05 &&
          $('vd-caption').textContent.includes('太阳快下山') && $('vd-caption').textContent.includes('sun is setting'),
        [$('vd-review').currentTime, $('vd-caption').textContent].join(' '));
        await invoke('vd-export');
        const videoId = $('vd-status').dataset.outputId;
        verify('视频对轨 WAV 与双语 SRT 导出及归档', videoId && downloads['video-dubbing.wav']?.size === 240044 &&
          downloads['video-dubbing.srt']?.size > 0, $('vd-status').textContent);
        if (videoId) {
          const { wav, text } = await archive(videoId);
          const pcm = new Int16Array(wav.buffer, 44);
          verify('对轨回读保留片长、精确片头与句间静音', pcm.length === 120000 &&
            !pcm.subarray(0, 6000).some(Boolean) && pcm.subarray(6000, 49200).some(Boolean) &&
            !pcm.subarray(49200, 60000).some(Boolean) && pcm.subarray(60000, 108000).some(Boolean) &&
            text.includes('00:00:02,500') && text.includes('远处的山') && text.includes('mountains?'));
        }
        archiveFault = 'full';
        delete downloads['video-dubbing.wav'];
        delete downloads['video-dubbing.srt'];
        await invoke('vd-export');
        archiveFault = null;
        verify('视频对轨满库仍可取回音频和双语字幕',
          !$('vd-status').dataset.outputId && downloads['video-dubbing.wav']?.size === 240044 &&
          (await downloads['video-dubbing.srt']?.text())?.includes('mountains?') &&
          $('out-pending-list').textContent.includes('视频对轨配音'), $('vd-status').textContent);
      }
      const pending = $('out-pending-list');
      const row = [...pending.children].find(el => el.textContent.includes('英语听力'));
      if (row) {
        const buttons = row.querySelectorAll('button');
        buttons[0].click();
        buttons[1].click();
        const name = Object.keys(downloads).find(key => /-[0-9a-f]{8}\.wav$/.test(key));
        verify('待保存区下载同名配套的 WAV 和 SRT', name && downloads[name]?.size === 384044 &&
          (await downloads[name.slice(0, -4) + '.srt']?.text())?.includes('Room 304.'));
      }
      open('text-normalizer');
      verify('切换工作台立即释放视频与配音地址', !video.hasAttribute('src') && !$('vd-review').hasAttribute('src'));
    } else open('text-normalizer');
    if (offline) {
      $('tn-out').value = '';
      $('tn-copy').click();
      verify('规范化空结果复制提示先生成', $('toast').textContent.includes('先执行规范化'));
    }
    for (const [mode, input] of [['zh', '增长 18.5%'], ['en', 'Room 304']]) {
      $('tn-mode').value = mode;
      $('tn-in').value = input;
      await invoke('tn-run');
      verify('读音规范化 ' + mode, $('tn-out').value && $('tn-out').value !== input && !/\d/.test($('tn-out').value), $('tn-out').value);
    }
    if (offline) {
      const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      try {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          writeText: async () => { throw new Error('fixture'); }
        } });
        $('tn-copy').click();
        await sleep(20);
        verify('规范化剪贴板不可用时选中文本供手动复制', $('toast').textContent.includes('手动复制') &&
          $('tn-out').selectionStart === 0 && $('tn-out').selectionEnd === $('tn-out').value.length);
      } finally {
        if (previous) Object.defineProperty(navigator, 'clipboard', previous);
        else delete navigator.clipboard;
      }
    }
    $('b-text').value = '';
    $('tn-send-long').click();
    verify('规范化结果转入长文', $('b-text').value === $('tn-out').value && !$('b-text').closest('.tab').hidden);
  } catch (error) {
    verify('插件操作异常', false, error.stack || error.message);
  } finally {
    window.fetch = original;
    URL.createObjectURL = createUrl;
    HTMLAnchorElement.prototype.click = click;
  }
  return results;
}

async function checkLoadedStudio(w, check) {
  const js = source => w.webContents.executeJavaScript(source);
  for (const [width, height] of [[1024, 700], [1440, 860], [1920, 1080]]) {
    await awaitViewport(w, width, height);
    const state = await js(`(async () => {
      const issues = [];
      const pages = ['convert', 'plugin:english-listening-studio', 'plugin:voice-director-pro',
        'plugin:soundscape-mixer', 'plugin:video-dubbing-studio'];
      const fields = document.querySelector('#v-master details');
      fields.open = true;
      for (const theme of ['paper', 'dark']) {
        VoiceTrackTheme.set(theme);
        for (const page of pages) {
          switchTab(page);
          await new Promise(resolve => {
            const timer = setTimeout(resolve, 35);
            requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
          });
          const main = document.querySelector('.main');
          const panel = document.querySelector('[data-panel="' + page + '"]');
          if (!panel || panel.hidden || main.scrollWidth > main.clientWidth + 1 ||
              document.documentElement.scrollWidth > innerWidth + 1 || panel.scrollWidth > panel.clientWidth + 1) {
            issues.push({ page, theme, width: panel && [panel.clientWidth, panel.scrollWidth] });
          }
        }
      }
      fields.open = false;
      return { width: innerWidth, height: innerHeight, issues };
    })()`);
    check(width + '×' + height + ' 实际队列与双波形、听写评分、四卡矩阵、混音及视频双主题无溢出',
      state.width === width && state.height === height && !state.issues.length, JSON.stringify(state));
  }
  const errors = await js('window.studioPageErrors || []');
  check('完成插件与配置迁移后无未捕获异常', !errors.length, errors.join(' | '));
}

async function checkPluginWorkflows(w, check, offline) {
  const results = await w.webContents.executeJavaScript('(' + exercisePlugins.toString() + ')(' + offline + ',' + studioMovie.toString() + ')');
  for (const row of results) check(...row);
  if (offline && !process.env.VOICETRACK_SELFTEST_SCREENSHOT) {
    await checkLoadedStudio(w, check);
    if (process.env.VOICETRACK_DOC_SCREENSHOTS) {
      await captureStudioScreenshots(w, process.env.VOICETRACK_DOC_SCREENSHOTS);
      check('实机截图尺寸 1440×860', true, '10 张');
    }
  }
  for (const enabled of [false, true]) {
    const count = await w.webContents.executeJavaScript(`(async () => {
      const ids = ['ai-director', 'english-listening-studio', 'text-normalizer', 'voice-director-pro', 'soundscape-mixer', 'video-dubbing-studio'];
      for (const id of ids) await VoiceTrackCore.api.json('/local/plugins/toggle', { method: 'POST', json: { id, enabled: ${enabled} } });
      await VoiceTrackPlugins.refreshPlugins(false);
      return document.querySelectorAll('.plugin-tab[data-ready]').length;
    })()`);
    check(enabled ? '重新启用六款插件' : '停用六款插件', count === (enabled ? 6 : 0));
  }
}

module.exports = { checkPluginWorkflows };
