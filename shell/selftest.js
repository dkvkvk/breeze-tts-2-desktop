'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function offlineUpdate(root) {
  const { checkForUpdates, createUpdateManager } = require('./updater');
  const directory = path.join(root, 'update-test-' + randomUUID());
  const file = 'VoiceTrackStudio-Setup-999.0.0.exe';
  const bytes = Buffer.from('MZtest');
  const hash = createHash('sha256').update(bytes).digest('hex');
  let finish, installed;
  const updateManager = createUpdateManager({
    directory,
    fetcher: async url => url.endsWith('SHA256SUMS.txt') ? new Response(hash + '  ' + file) :
      new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 3));
          finish = () => { controller.enqueue(bytes.subarray(3)); controller.close(); };
        }
      }), { headers: { 'content-length': String(bytes.length) } })
  });
  return {
    options: {
      updateManager,
      checkForUpdates: ver => checkForUpdates(ver, async () => Response.json({ tag_name: 'v999.0.0' })),
      hooks: { installUpdate: installer => { installed = installer; } }
    },
    async run(w, check) {
      const js = source => w.webContents.executeJavaScript(source);
      async function waitFor(condition) {
        for (let i = 0; i < 80; i++) {
          if (await js(condition)) return;
          await delay(50);
        }
        throw new Error('更新界面超时 ' + condition + ' / ' + await js("$('upd-message').textContent"));
      }
      try {
        await js("$('update-check-btn').click()");
        await waitFor("$('update-modal').open && !$('upd-download').hidden && $('upd-download').textContent === '立即下载更新'");
        await js("$('upd-download').click()");
        await waitFor("$('upd-bar').value === 50 && $('upd-download').textContent === '后台下载'");
        await js("$('upd-download').click()");
        check('更新弹窗关闭后侧栏显示下载进度', await js("!$('update-modal').open && $('update-check-btn').textContent === '下载更新 50%'"));
        finish();
        await waitFor("$('update-check-btn').textContent === '重启更新 v999.0.0'");
        await js("$('update-check-btn').click()");
        check('重新打开更新弹窗显示安装入口', await js("$('update-modal').open && $('upd-download').textContent === '立即重启并安装'"));
        await js("$('upd-download').click()");
        await waitFor("$('upd-download').textContent === '正在安装…'");
        check('安装仅调用离线模拟钩子', installed === path.join(directory, file));
      } finally {
        await updateManager.cancelDownload();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }
  };
}

// Windows can acknowledge setContentSize before a hidden renderer receives resize.
// Read the renderer's own dimensions before measuring layout; never skip a size.
async function awaitViewport(w, width, height) {
  const started = performance.now();
  w.setContentSize(width, height);
  let actual;
  do {
    await delay(35);
    actual = await w.webContents.executeJavaScript('[window.innerWidth, window.innerHeight]');
    if (actual[0] === width && actual[1] === height) return;
  } while (performance.now() - started < 2000);
  throw new Error('视口未就绪：需要 ' + width + '×' + height + '，实际 ' + actual.join('×'));
}

async function captureStudioScreenshots(w, directory) {
  await awaitViewport(w, 1440, 860);
  const style = await w.webContents.insertCSS('*, *::before, *::after { transition: none !important; animation: none !important; }');
  const js = source => w.webContents.executeJavaScript(source);
  const capture = async (name, prepare, focus = '') => {
    w.webContents.sendInputEvent({ type: 'mouseMove', x: 1400, y: 840 });
    await js(`(async () => {
      ${prepare}
      setStatus('', '离线演示');
      document.getElementById('sideMeta').textContent = '本机工作区';
      document.getElementById('onboard-bar').hidden = true;
      if (document.activeElement?.blur) document.activeElement.blur();
      const target = document.getElementById(${JSON.stringify(focus)});
      if (target) target.scrollIntoView({ block: 'center', behavior: 'instant' });
      else window.scrollTo(0, 0);
      if (target?.id === 'els-dictate-panel') window.scrollBy(0, -80);
      document.getElementById('toast').replaceChildren();
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 100);
        requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
      });
    })()`);
    await delay(220);
    const image = await w.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    const { width, height } = image.getSize();
    if (image.isEmpty() || width !== 1440 || height !== 860) throw new Error('截图尺寸无效：' + width + '×' + height);
    fs.writeFileSync(path.join(directory, name + '.png'), image.toPNG());
  };
  await capture('convert-studio', `
    VoiceTrackTheme.set('paper');
    switchTab('convert');
    if ($('v-out').hidden || !$('v-queue').children.length) throw new Error('没有可对比的录音');
    $('v-b').currentTime = 2;
    $('v-master').querySelector('details').open = false;
    document.querySelector('.main').scrollTop = 0;
  `);
  await capture('voice-lab', `
    VoiceTrackTheme.set('dark');
    switchTab('plugin:voice-director-pro');
    if ($('vdp-results').children.length !== 4) throw new Error('试音矩阵未就绪');
    document.querySelector('.main').scrollTop = 0;
  `, 'vdp-results');
  await capture('listening-studio', `
    VoiceTrackTheme.set('paper');
    switchTab('plugin:english-listening-studio');
    if (!$('els-dictate-score').textContent) throw new Error('听写练习未就绪');
    document.querySelector('.main').scrollTop = 0;
  `);
  await capture('listening-dictation', `
    switchTab('plugin:english-listening-studio');
  `, 'els-dictate-panel');
  await capture('soundscape-mixer', `
    VoiceTrackTheme.set('paper');
    switchTab('plugin:soundscape-mixer');
    if (!$('scm-status').dataset.outputId) throw new Error('混音台未完成归档');
    document.querySelector('.main').scrollTop = 0;
  `);
  await capture('video-dubbing', `
    VoiceTrackTheme.set('dark');
    switchTab('plugin:video-dubbing-studio');
    if (!$('vd-status').dataset.outputId) throw new Error('视频对轨未完成归档');
    for (let i = 0; i < 60 && $('vd-video').readyState < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
    document.querySelector('.vd-seek').click();
    document.querySelector('.main').scrollTop = 0;
  `);
  await capture('voice-design', `
    VoiceTrackTheme.set('paper');
    document.querySelector('[data-tab="design"]').click();
    document.getElementById('d-text').value = '欢迎搭乘今天的末班车。车窗外，雨后的灯火正慢慢亮起来。';
    document.getElementById('d-inst').value = '温和自然的女声，带一点亲切的笑意。语速放慢，句尾清晰。';
  `);
  await capture('plugins-center', `
    document.getElementById('plugins-open').click();
    for (let retry = 0; retry < 40 && !document.getElementById('pl-catalog').children.length; retry++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!document.getElementById('pl-catalog').children.length) throw new Error('插件目录未加载');
  `);
  await capture('ai-director-workbench', `
    VoiceTrackCore.modal.close(document.getElementById('plugin-modal'));
    VoiceTrackTheme.set('dark');
    document.querySelector('[data-tab="plugin:ai-director"]').click();
    const el = name => document.getElementById('aid-' + name);
    await el('project-new').onclick();
    el('project-title').value = '雨后的旧书店';
    el('project-title').dispatchEvent(new Event('input'));
    el('cfg-box').open = false;
    el('article').value = '雨停后，林夏沿着石板路走到巷子尽头。旧书店亮着一盏暖黄的灯。\\n\\n林夏问：“今天还营业吗？”\\n\\n店主答道：“留了门。你找的那本书，我放在窗边。”';
    el('article').dispatchEvent(new Event('input'));
    await el('plan-local').onclick();
    if (!el('shots').children.length || el('project-new').disabled) throw new Error('AI 导演示例分镜未加载');
  `);
  await capture('outputs-studio', `
    VoiceTrackTheme.set('paper');
    const el = name => document.getElementById('out-' + name);
    el('filter').value = '';
    el('favorites').checked = false;
    el('search').value = '雨后的旧书店';
    const sample = Float32Array.from({ length: 24000 * 10 }, (_, i) => {
      const t = i / 24000;
      const syllable = Math.pow(Math.sin(t * 10 + 2 * Math.sin(t * 3.5)), 2);
      const envelope = (0.4 + 0.25 * Math.sin(7 * t) + 0.15 * Math.sin(4 * t)) * syllable;
      const pause = t < 0.28 || t > 9.55 || (t > 3.1 && t < 3.6) || (t > 5.5 && t < 5.9);
      return pause ? 0 : envelope * (Math.sin(i / 20) + 0.25 * Math.sin(i / 12));
    });
    const lines = ['雨停了，旧书店还亮着一盏暖黄的灯。', '今天还营业吗？', '留了门。你找的那本书，我放在窗边。'];
    const srtText = [
      '1', '00:00:00,300 --> 00:00:03,100', lines[0], '',
      '2', '00:00:03,600 --> 00:00:05,500', lines[1], '',
      '3', '00:00:05,900 --> 00:00:09,550', lines[2]
    ].join('\\n');
    const item = await VoiceTrackOutputs.save({
      title: '雨后的旧书店 · 第一幕', source: 'AI 导演', text: lines.join(' '), durationSec: 10,
      voice: '林夏、店主', audioBlob: BreezeAudio.encodeWav(sample), srtText
    });
    switchTab('outputs');
    await VoiceTrackOutputs.load();
    const audio = el('player');
    audio.muted = true;
    document.querySelector('.out-row[data-id="' + item.id + '"] .out-play-btn').click();
    for (let n = 0; n < 60 && (audio.duration !== 10 || el('subtitles').children.length !== 3 ||
      el('trim-toggle').disabled || el('wave-status').textContent); n++) {
      await new Promise(resolve => setTimeout(resolve, 70));
    }
    audio.pause();
    audio.muted = false;
    audio.currentTime = 4.25;
    el('trim-toggle').click();
    el('in').value = '0.24';
    el('out').value = '9.68';
    el('in').dispatchEvent(new Event('input'));
    el('in').blur();
    if (el('trim').hidden || el('subtitles').children.length !== 3 || audio.duration !== 10 ||
      el('wave-status').textContent) throw new Error('成品库示例选区或字幕未加载');
  `);
  await w.webContents.removeInsertedCSS(style);
}

// Executed in the real offline renderer. Replace only backend voice/inference
// requests and microphone access; the metadata, WAV and SRT routes stay real.
async function exerciseStudio() {
  const results = [];
  const verify = (name, ok, detail) => results.push([name, Boolean(ok), JSON.stringify(detail)]);
  const original = window.fetch;
  const api = VoiceTrackCore.api.json;
  const getSrt = async id => (await VoiceTrackCore.api('/local/outputs/' + id + '/srt')).text();
  const wait = async test => {
    for (let n = 0; n < 80 && !test(); n++) await new Promise(resolve => setTimeout(resolve, 40));
    return test();
  };
  try {
    const source = (await api('/local/outputs')).items.find(item => item.title === '离线精听自测');
    const cues = $('out-subtitles');
    cues.children[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = cues.querySelector('textarea');
    input.value = '校对后的原句';
    await input.onkeydown(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    const edited = await getSrt(source.id);
    verify('双击校对、Enter 保存：播放器与下载字幕同步',
      cues.children[1].textContent === input.value && edited.includes('00:00:02,250 --> 00:00:04,000') && edited.includes(input.value));
    $('out-trim-toggle').click();
    $('out-in').value = '0.5';
    $('out-out').value = '3';
    $('out-in').dispatchEvent(new Event('input'));
    const ready = !$('out-trim').hidden && $('out-wave').classList.contains('is-trimming') && !$('out-cut').disabled;
    await $('out-cut').onclick();
    const { items } = await api('/local/outputs');
    const copy = items.find(item => item.title === source.title + ' · 裁剪');
    const clipped = copy && await getSrt(copy.id);
    verify('成品库波形选区另存：原件不变、选区 2.5 秒、字幕首尾对齐',
      ready && copy && copy.durationSec === 2.5 && copy.id !== source.id &&
      items.some(item => item.id === source.id && item.durationSec === 4) && edited === await getSrt(source.id) &&
      clipped.includes('00:00:00,000 --> 00:00:00,500') && clipped.includes('00:00:01,750 --> 00:00:02,500') &&
      clipped.includes(input.value), { ready, duration: copy?.durationSec });
    $('out-trim-toggle').click();
    const master = $('out-master').querySelector('details');
    master.open = true;
    const preset = master.querySelector('select');
    preset.value = 'audiobook';
    preset.dispatchEvent(new Event('change'));
    const saving = master.querySelector('.btn-primary').onclick();
    const visible = !$('task-center').hidden && $('task-items').textContent.includes('母带导出');
    await saving;
    const rendered = (await api('/local/outputs')).items.find(item => item.title === source.title + ' · 母带');
    verify('精修面板另存母带：任务可见、字幕对齐、处理后收起',
      visible && $('task-center').hidden && rendered?.durationSec === 4 && rendered.id !== source.id &&
      (await getSrt(rendered.id)).includes(input.value), { visible, duration: rendered?.durationSec });
    preset.value = 'raw';
    preset.dispatchEvent(new Event('change'));
    master.open = false;
  } catch (error) { verify('精修台操作', false, error.stack); }

  const payload = new DataTransfer();
  payload.items.add(new File(['测试段落。'], '本地文档.txt'));
  payload.items.add(new File(['测试音频'], '本地参考.wav'));
  const drag = type => new DragEvent(type, { dataTransfer: payload, bubbles: true, cancelable: true });
  document.body.dispatchEvent(drag('dragover'));
  const overlay = document.querySelector('.drop-overlay');
  const shown = !overlay.hidden;
  document.body.dispatchEvent(drag('drop'));
  const choice = document.querySelector('.drop-dialog');
  verify('窗口级拖放弹层同时识别文稿和参考音频', shown && overlay.hidden && choice.open &&
    choice.textContent.includes('送入整篇配音') && choice.textContent.includes('导入音色库') &&
    choice.textContent.includes('用于录音克隆') && choice.textContent.includes('用于变声转换'));
  if (choice.open) VoiceTrackCore.modal.close(choice);

  const play = HTMLMediaElement.prototype.play;
  const media = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  let calls = 0, plays = 0, invokedAt;
  try {
    const voices = [{ id: 'fixture-reader', saved: true }, { id: 'fixture-host', saved: true, seconds: 8.2 }];
    window.fetch = async (url, options) => {
      if (url === '/api/voices') return Response.json(voices);
      if (url !== '/api/speech') return original(url, options);
      calls++;
      return new Response(new Uint8Array(48000), { headers: { 'Content-Type': 'audio/pcm' } });
    };
    HTMLMediaElement.prototype.play = function () {
      plays++;
      invokedAt = performance.now();
      return play.call(this);
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: async () => { throw new DOMException('Fixture denial', 'NotAllowedError'); }
    } });
    await api('/local/voices-meta/fixture-host', { method: 'PATCH', json: {
      displayName: '林夏', tags: ['女声', '角色'], note: '书店访客', favorite: true
    } });
    switchTab('library');
    await loadVoices();
    const rows = () => [...document.querySelectorAll('#libList .lib-id')].map(row => row.textContent);
    const initial = rows();
    $('lib-fav').click();
    const favorites = rows();
    $('lib-fav').click();
    [...$('lib-tags').children].find(button => button.textContent === '角色').click();
    const tagged = rows();
    $('lib-search').value = '无此人';
    $('lib-search').dispatchEvent(new Event('input'));
    const empty = await wait(() => rows().length === 0);
    $('lib-search').value = '访客';
    $('lib-search').dispatchEvent(new Event('input'));
    const found = await wait(() => rows().join() === '林夏');
    verify('音色库收藏置顶、标签与备注防抖检索',
      initial.length === 2 && initial[0] === '林夏' && favorites.join() === '林夏' && tagged.join() === '林夏' && empty && found,
      { initial, favorites, tagged, empty, found });
    const rowButtons = [...$('libList').querySelectorAll('button')];
    const preview = rowButtons.find(button => button.textContent === '试听合成');
    $('lib-sample').value = '今天还营业吗？' + Math.floor(performance.now());
    preview.click();
    await wait(() => !preview.disabled);
    const started = performance.now();
    preview.click();
    const playbackMs = invokedAt - started;
    verify('二次试听点击到调用 play() 小于 20 ms，首合成只请求一次，无原声可降级',
      plays === 2 && calls === 1 && playbackMs >= 0 && playbackMs < 20 &&
      rowButtons.some(button => button.textContent === '无原声' && button.disabled),
      { calls, plays, playbackMs: Number(playbackMs.toFixed(2)) });
    $('lib-sample').value += '新句';
    preview.click();
    await wait(() => !preview.disabled);
    verify('试听换句重新推理', plays === 3 && calls === 2);
    const mic = $('lib-mic').querySelector('button');
    mic.click();
    await wait(() => !mic.disabled);
    verify('麦克风拒绝授权提示可改用上传', !mic.disabled && $('lib-mic').textContent.includes('未获授权') &&
      $('lib-mic').textContent.includes('上传文件'));

    switchTab('convert');
    const convertMic = $('v-mic').querySelector('button');
    convertMic.click();
    await wait(() => !convertMic.disabled);
    verify('变声直录使用同一授权回退', $('v-mic').textContent.includes('未获授权'));
    const choose = (input, files) => {
      const data = new DataTransfer();
      files.forEach(file => data.items.add(file));
      input.files = data.files;
      return input.onchange({ target: input });
    };
    // One deterministic, artificial voice-like amplitude envelope at two different lengths.
    const signal = (samples, rate) => Float32Array.from({ length: samples }, (_, i) => {
      const t = i / 24000;
      const envelope = (0.45 + 0.25 * Math.sin(5 * t) + 0.16 * Math.cos(t * 8)) *
        Math.pow(Math.sin(11 * t + Math.sin(t * rate)), 2);
      return Math.sin(i / rate) * envelope;
    });
    const source = BreezeAudio.encodeWav(signal(96000, 19));
    const target = Int16Array.from(signal(120000, 16), n => Math.round(n * 32767));
    const passthrough = window.fetch;
    const sent = [];
    window.fetch = (url, options) => {
      if (url !== '/api/convert') return passthrough(url, options);
      sent.push(['keep_acoustic', 'temperature', 'voice_id'].map(name => options.body.get(name)).join('/'));
      return Promise.resolve(new Response(target, { headers: { 'Content-Type': 'audio/pcm' } }));
    };
    const selected = $('v-voice');
    selected.value = 'fixture-host';
    $('v-presets').querySelector('[data-style="rhythm"]').click();
    const originals = ['雨停了 · 开场', '旧书店 · 问候'].map(name => new File([source], name + '.wav', { type: 'audio/wav' }));
    await choose($('v-file'), originals);
    const count = async () => (await api('/local/outputs')).items.filter(item => item.source === '变声转换').length;
    const prior = await count();
    const off = VoiceTrackCore.bus.on('task:progress', entry => {
      if (entry.id === 'convert' && entry.count === '2/2 条') $('v-stop').click();
    });
    try { await $('v-go').onclick(); } finally { off(); }
    verify('变声预设参数联动、任务中心停止保留首条归档',
      sent.length === 1 && sent[0] === '12/0.2/fixture-host' && $('v-status').textContent.includes('已停止') &&
      await count() === prior + 1 && !$('v-zip').disabled, { sent, status: $('v-status').textContent });
    await $('v-go').onclick();
    verify('变声队列逐条归档与 ZIP 入口', await count() === prior + 3 &&
      $('v-queue').querySelectorAll('button').length === 2 && !$('v-zip').disabled, $('v-status').textContent);
    const a = $('v-a'), b = $('v-b');
    const ready = await wait(() => !$('v-original').disabled && a.duration > 0 && b.duration > 0);
    b.currentTime = 2;
    $('v-original').click();
    const matched = !a.hidden && b.hidden && Math.abs(a.currentTime / a.duration - 0.4) < 0.001;
    $('v-converted').click();
    const painted = ['a', 'b'].every(id => {
      const canvas = $('v-wave-' + id);
      return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(n => n > 0);
    });
    verify('双波形与 A/B 按相对进度切换', ready && matched && painted && a.hidden && !b.hidden &&
      Math.abs(b.currentTime - 2) < 0.001, { ready, matched, painted, a: a.currentTime, b: b.currentTime });
    const fields = $('v-master').querySelectorAll('select');
    fields[0].value = 'audiobook';
    fields[0].dispatchEvent(new Event('change'));
    fields[1].value = 'warm';
    $('v-master').querySelector('.master-deesser').checked = true;
    await $('v-save').onclick();
    const reading = $('v-master').querySelector('.master-meter').textContent;
    verify('去齿音与温暖近讲另存并显示实测响度和峰值', /-18\.0 LUFS.*dBTP/.test(reading) &&
      await count() === prior + 4, reading);

    switchTab('chapter');
    await choose($('chapter-book-file'), [new File(['第一章 雨停了\n书店亮了灯。\n第二章 来客\n门铃响了。'], '书店.txt')]);
    const book = $('chapter-book-dialog');
    const two = book.open && $('chapter-book-list').children.length === 2;
    book.querySelector('[data-flip]').click();
    const none = !book.querySelector('.book-choices input:checked');
    book.querySelector('[data-range-input]').value = '2';
    book.querySelector('[data-range]').click();
    const checks = [...book.querySelectorAll('.book-choices input:checked')].map(box => box.value);
    await $('chapter-book-drafts').onclick();
    const chapters = await api('/api/v1/jobs');
    verify('整本拆章弹窗反选、按范围只存第二章草稿', two && none && checks.join() === '1' &&
      chapters.some(job => job.state === 'draft' && job.title.includes('来客')) &&
      !chapters.some(job => job.title.includes('第一章 雨停了')), { two, none, checks, jobs: chapters.map(j => [j.title, j.state]) });
  } catch (error) { verify('音色库、变声与拆章', false, error.stack); }
  finally {
    window.fetch = original;
    HTMLMediaElement.prototype.play = play;
    if (media) Object.defineProperty(navigator, 'mediaDevices', media);
    else delete navigator.mediaDevices;
    $('lib-search').value = $('lib-sample').value = '';
    $('lib-fav').checked = false;
    switchTab('outputs');
    await loadVoices();
    await VoiceTrackOutputs.load();
  }
  return results;
}

async function checkRenderer(w, check, dataRoot, hasDirector) {
  const js = source => w.webContents.executeJavaScript(source);
  await js(`(() => {
    document.getElementById('boot').hidden = true;
    document.getElementById('app').hidden = false;
    document.getElementById('onboard-bar').hidden = true;
    window.studioPageErrors = [];
    window.addEventListener('error', event => studioPageErrors.push(event.message));
    window.addEventListener('unhandledrejection', event => studioPageErrors.push(String(event.reason)));
  })()`);
  if (hasDirector) await js(`(async () => {
    const api = VoiceTrackCore.api.json;
    const { installed } = await api('/local/plugins?catalog=0');
    for (const id of ['english-listening-studio', 'text-normalizer', 'voice-director-pro', 'soundscape-mixer', 'video-dubbing-studio']) {
      if (!installed.some(item => item.id === id)) await api('/local/plugins/install', { method: 'POST', json: { id } });
    }
    await VoiceTrackPlugins.refreshPlugins(false);
  })()`);
  for (const [width, height] of [[1024, 700], [1440, 860], [1920, 1080]]) {
    await awaitViewport(w, width, height);
    const result = await js(`(async () => {
      const pages = ['chapter', 'longform', 'design', 'clone', 'direct', 'library', 'outputs', 'convert'];
      if (${hasDirector}) pages.push('plugin:ai-director', 'plugin:english-listening-studio', 'plugin:text-normalizer',
        'plugin:voice-director-pro', 'plugin:soundscape-mixer', 'plugin:video-dubbing-studio');
      const issues = [];
      let total = 0;
      for (const theme of ['paper', 'dark']) {
        VoiceTrackTheme.set(theme);
        for (const page of pages) {
          switchTab(page);
          await new Promise(resolve => {
            const timer = setTimeout(resolve, 25);
            requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
          });
          const panel = document.querySelector('[data-panel="' + page + '"]');
          const main = document.querySelector('.main');
          const unnamed = [...document.querySelectorAll('button:has(svg)')].filter(button =>
            !button.textContent.trim() && button.getClientRects().length && (!button.title || !button.getAttribute('aria-label')));
          if (unnamed.length) issues.push({ page, theme, icons: unnamed.map(button => button.id || button.className) });
          if (!panel || panel.hidden || document.documentElement.dataset.theme !== theme ||
              document.documentElement.scrollWidth > innerWidth + 1 || main.scrollWidth > main.clientWidth + 1) {
            issues.push({ page, theme, width: document.documentElement.scrollWidth, main: [main.clientWidth, main.scrollWidth] });
          }
          total++;
        }
      }
      return { width: innerWidth, height: innerHeight, total, issues };
    })()`);
    check(width + '×' + height + ' 双主题全部工作模式与插件无横向溢出，图标按钮具名',
      result.total === (hasDirector ? 28 : 16) && !result.issues.length && result.width === width && result.height === height, JSON.stringify(result));
  }

  await js(`VoiceTrackTheme.set('paper'); document.querySelector('[data-tab="chapter"]').click();`);
  const shortcut = await js(`(async () => {
    const dialog = document.getElementById('command-dialog');
    const search = document.getElementById('command-search');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
    if (!dialog.open || document.activeElement !== search) return false;
    search.value = 'chengpinku';
    search.dispatchEvent(new Event('input'));
    const rows = [...document.querySelectorAll('#command-results button')];
    if (rows.length !== 1 || rows[0].textContent !== '成品库') return false;
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 40));
    return !dialog.open && !document.querySelector('[data-panel="outputs"]').hidden;
  })()`);
  check('Ctrl+K 打开、拼音过滤、Enter 跳转', shortcut);
  const commands = await js(`(() => {
    $('command-open').click();
    const names = [...$('command-results').querySelectorAll('button')].map(button => button.textContent);
    $('command-close').click();
    return ['导出工作室配置备份', '导入工作室配置备份', '变声直录', '柔和去齿音', '整本拆章', '挖空听写', '跟读留白', '2×2',
      '场景混音台', '视频对轨配音', '自动化热文件夹']
      .filter(title => !names.some(name => name.includes(title)));
  })()`);
  check('Ctrl+K 收录配置迁移与创作流程', !commands.length, JSON.stringify(commands));
  const wave = await js(`(() => {
    const canvas = document.getElementById('out-wave');
    const frame = () => new Promise(resolve => {
      const timer = setTimeout(resolve, 40);
      requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
    });
    return (async () => {
      if (!canvas.clientWidth || document.getElementById('out-player-box').hidden) return false;
      const pixels = () => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      VoiceTrackTheme.set('paper');
      await frame();
      const light = pixels();
      VoiceTrackTheme.set('dark');
      await frame();
      const dark = pixels();
      VoiceTrackTheme.set('paper');
      return light.length > 4 && light.some((value, i) => value !== dark[i]);
    })();
  })()`);
  check('成品波形随主题重绘', wave);
  const dialogs = [
    ['lexicon-open', 'lexicon-dialog'], ['plugins-open', 'plugin-modal'], ['model-open', 'model-modal'],
    ['api-open', 'api-modal'], ['diagnostics-open', 'diagnostics-modal'], ['watch-open', 'watch-modal'], ['output edit', 'out-edit']
  ];
  for (const [trigger, dialog] of dialogs) {
    const opened = await js(`(() => {
      const button = ${trigger === 'output edit' ?
        "[...document.querySelectorAll('.out-row button')].find(button => button.textContent === '标题与标签')" :
        'document.getElementById(' + JSON.stringify(trigger) + ')'};
      if (!button) return false;
      if (button.getClientRects().length) button.focus();
      else document.getElementById('help-open').focus();
      window.studioPreviousFocus = document.activeElement;
      if (button.id === 'watch-open') document.getElementById('help-open').click();
      button.click();
      return document.getElementById('${dialog}').open;
    })()`);
    w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await delay(110);
    const state = await js(`({
      closed: !document.getElementById('${dialog}').open, focus: document.activeElement === studioPreviousFocus
    })`);
    check(dialog + ' 打开、Esc 关闭并恢复焦点', opened && state.closed && state.focus, JSON.stringify(state));
    if (!state.closed) await js(`VoiceTrackCore.modal.close(document.getElementById('${dialog}'))`);
  }

  const studio = await js('(' + exerciseStudio.toString() + ')()');
  for (const result of studio) check(...result);

  const outDir = path.join(dataRoot, 'outputs');
  const indexFile = path.join(outDir, 'index.json');
  const present = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  const fixture = require('./audio-export').wavFromPcm(Buffer.alloc(480));
  const rows = Array.from({ length: 200 }, (_, i) => {
    const id = randomUUID();
    const row = {
      ...present[0], id, bytes: fixture.length, audioFile: id + '.wav', srtFile: '', title: '录音 ' + i,
      favorite: i % 2 === 0, source: i % 3 ? '旁白' : '章节', tags: i < 99 ? ['样本'] : ['交付']
    };
    if (i === 120) {
      const clip = require('./audio-export').wavFromPcm(Buffer.alloc(48000));
      Object.assign(row, { bytes: clip.length, durationSec: 1, format: 'wav', srtFile: id + '.srt' });
      fs.writeFileSync(path.join(outDir, row.audioFile), clip);
      fs.writeFileSync(path.join(outDir, row.srtFile), '1\n00:00:00,000 --> 00:00:01,000\n命中字幕');
    } else {
      fs.writeFileSync(path.join(outDir, row.audioFile), fixture);
    }
    return row;
  });
  fs.writeFileSync(indexFile, JSON.stringify([...present, ...rows]));
  const outputMetrics = await js(`(async () => {
    const el = id => document.getElementById('out-' + id);
    const list = el('list');
    const search = el('search');
    const time = performance.now();
    await VoiceTrackOutputs.load();
    const mountMs = performance.now() - time;
    const initial = list.children.length;
    const kept = [...list.children].find(row => row.textContent.includes('录音 120'));
    el('filter').value = '章节';
    el('favorites').checked = true;
    search.value = '交付 录音';
    const timeFilter = performance.now();
    el('filter').dispatchEvent(new Event('change'));
    const height = list.offsetHeight;
    const filterMs = Math.round(performance.now() - timeFilter);
    const count = list.children.length;
    const same = !!kept && list.contains(kept);

    // A hidden Chromium window may coalesce timers. Measure filtering
    // separately, and wait for the real debounced input to update the DOM.
    const typedAt = performance.now();
    const debounced = await new Promise(resolve => {
      const observer = new MutationObserver(() => finish(list.children.length === 1 && list.firstElementChild === kept));
      const timeout = setTimeout(() => finish(false), 5000);
      function finish(ok) {
        clearTimeout(timeout);
        observer.disconnect();
        resolve(ok);
      }
      observer.observe(list, { childList: true });
      search.value = '不存在的关键词';
      search.dispatchEvent(new Event('input'));
      search.value = '交付 录音 120';
      search.dispatchEvent(new Event('input'));
      if (list.children.length !== count) finish(false);
    });
    return { initial, count, mountMs: Math.round(mountMs), filterMs,
      same, height, debounced, inputMs: Math.round(performance.now() - typedAt) };
  })()`);
  check('200 条成品加载与组合筛选，保留命中节点',
    outputMetrics.initial === present.length + rows.length && outputMetrics.count === 17 && outputMetrics.same &&
    outputMetrics.height > 0 && outputMetrics.mountMs < 1500 && outputMetrics.filterMs < 500 &&
    outputMetrics.debounced, JSON.stringify(outputMetrics));
  const selectedPlayback = await js(`(async () => {
    const row = document.querySelector('#out-list .out-row');
    if (row?.dataset.id !== '${rows[120].id}') return false;
    row.querySelector('.out-play-btn').click();
    const audio = document.getElementById('out-player');
    const captions = document.getElementById('out-subtitles');
    const status = document.getElementById('out-wave-status');
    for (let i = 0; i < 30; i++) {
      if (audio.duration === 1 && captions.textContent === '命中字幕' && !status.textContent) {
        audio.pause();
        return audio.currentSrc.endsWith('/local/outputs/' + row.dataset.id + '/audio');
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
  })()`);
  check('成品库筛选后播放命中音频、字幕与波形', selectedPlayback);
  // The 200-item benchmark should not make every later plugin archive scan its dummy files.
  fs.writeFileSync(indexFile, JSON.stringify(present));
  for (const row of rows) {
    fs.unlinkSync(path.join(outDir, row.audioFile));
    if (row.srtFile) fs.rmSync(path.join(outDir, row.srtFile), { force: true });
  }
  const recovered = await js(`(async () => {
    const recovery = document.getElementById('backend-recovery');
    const original = fetch;
    let cpu = false;
    try {
      window.fetch = (url, options) => {
        if (url !== '/local/runtime') return original(url, options);
        const parsed = JSON.parse(options.body);
        cpu = parsed.device === 'cpu' && parsed.restart === true;
        return Promise.resolve(Response.json({ ok: true, restarted: true }));
      };
      showBackendRecovery(recovery, { exitCode: 9, exitReason: 'vulkan' }, () => {});
      if (recovery.hidden || !recovery.textContent.includes('Vulkan') || !recovery.textContent.includes('退出码 9')) return false;
      recovery.querySelectorAll('button')[1].click();
      await new Promise(resolve => setTimeout(resolve, 35));
      return cpu && recovery.querySelectorAll('button').length === 0;
    } finally { window.fetch = original; recovery.hidden = true; }
  })()`);
  check('推理进程退出显示原因并可请求仅 CPU 重启', recovered);
  const pageErrors = await js('window.studioPageErrors');
  check('渲染器无未捕获异常', pageErrors.length === 0, pageErrors.join(' | '));
}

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
  const invoke = id => $(id).onclick();
  const api = VoiceTrackCore.api.json;
  const ids = ['ai-director', 'english-listening-studio', 'text-normalizer', 'voice-director-pro', 'soundscape-mixer', 'video-dubbing-studio'];
  try {
    const sentVoices = [];
    if (offline) window.fetch = (url, options) => {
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
      $('help-open').click();
      document.querySelector('[data-guide="' + id + '"]').click();
      const count = $('guide-steps').children.length;
      let ok = $('plugin-guide-modal').open && !$('guide-tour').hidden && count >= 4;
      $('guide-tour').click();
      for (let i = 0; i < count; i++) {
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 80);
          requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
        });
        ok &&= VoiceTrackTour.isActive() && parseFloat($('tour-ring').style.width) > 0;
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
    $('aid-projects').value = sampleId;
    await $('aid-projects').onchange();
    $('aid-projects').value = id;
    await $('aid-projects').onchange();
    verify('切换历史工程恢复原稿和音频', $('aid-project-title').value === '测试短片' && !$('aid-result').hidden);

    open('voice-director-pro');
    $('vdp-text').value = '今天的天气很适合去散步。';
    await invoke('vdp-run');
    const samples = document.querySelectorAll('#vdp-results audio');
    verify('声音实验室生成三版试音', samples.length === 3 && [...samples].every(audio => audio.src), $('vdp-status').textContent);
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
      await invoke('els-go');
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
      $('scm-export').click();
      await wait(() => !$('scm-desk').disabled, 'scm-status');
      const mixId = $('scm-status').dataset.outputId;
      verify('混音 Worker 完成立体声归档', !!mixId, $('scm-status').textContent);
      if (mixId) {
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
      await invoke('vd-run');
      const states = Array.from($('vd-list').children, row => row.dataset.state);
      verify('逐句配音、Worker 不变调微缩及自动对齐', states.join(',') === 'shrunk,fit' &&
        $('vd-review').src.startsWith('blob:') && !$('vd-export').disabled, states.join(',') + ': ' + $('vd-status').textContent);
      if (!$('vd-export').disabled) {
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
      }
      open('text-normalizer');
      verify('切换工作台立即释放视频与配音地址', !video.hasAttribute('src') && !$('vd-review').hasAttribute('src'));
    } else open('text-normalizer');
    for (const [mode, input] of [['zh', '增长 18.5%'], ['en', 'Room 304']]) {
      $('tn-mode').value = mode;
      $('tn-in').value = input;
      await invoke('tn-run');
      verify('读音规范化 ' + mode, $('tn-out').value && $('tn-out').value !== input && !/\d/.test($('tn-out').value), $('tn-out').value);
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

/* ---------------- 自测：不需要显示器也能跑 ---------------- */
async function selftest({ app, backend, uiServer, runtimeDir, dataRoot, uiDir, repoPluginsDir,
  desktopToken, safeStorage, installDefaultVoices, openWindow, PRODUCT_NAME, OFFLINE_SELFTEST }) {
  const out = [];
  const check = (name, ok, extra) => out.push((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + extra : ''));
  try {
    fs.mkdirSync(dataRoot(), { recursive: true });
    const srvPort = await backend.findFreePortPair(18099);
    const startup = performance.now();
    const paths = backend.init({ runtime: runtimeDir(), dataRoot: dataRoot(), srvPort });
    installDefaultVoices(paths);
    check('路径解析', !!paths.modelPath, paths.modelPath);
    if (OFFLINE_SELFTEST) {
      check('首启模型路径', !backend.modelPresent() &&
        paths.modelPath === path.join(paths.modelsDir, backend.DEFAULT_FILE), paths.modelPath);
      check('首启数据目录', [paths.modelsDir, paths.voicesDir, paths.logsDir, paths.cacheDir]
        .every(dir => fs.existsSync(dir)));
      const { defaultVoices } = require(path.join(uiDir(), 'chapter.js'));
      check('四种默认音色', defaultVoices.every(id => fs.existsSync(path.join(paths.voicesDir, id + '.breeze'))));
      const chapterAi = require('./chapter-ai');
      check('AI 接入模块', typeof chapterAi.createChapterAI === 'function' && typeof chapterAi.callChatCompletions === 'function');
    } else {
      check('模型存在', backend.modelPresent(), fs.existsSync(paths.modelPath) ? (fs.statSync(paths.modelPath).size / 1e9).toFixed(2) + ' GB' : 'missing');
    }
    const localDirector = OFFLINE_SELFTEST && fs.existsSync(path.join(repoPluginsDir(), 'registry.json'));
    const testPlugins = !OFFLINE_SELFTEST && process.env.VOICETRACK_PLUGIN_SMOKE === '1' && !!process.env.BREEZE_DATA;
    const updateTest = OFFLINE_SELFTEST && offlineUpdate(paths.dataRoot);
    const bound = await uiServer.start({
      uiDir: uiDir(), port: 18080, srvPort: paths.srvPort, backend, desktopToken, secureStorage: safeStorage, hooks: {},
      repoPluginsDir: repoPluginsDir(), pluginRegistryBases: localDirector || testPlugins ? [] : undefined,
      ...updateTest.options
    });
    const uiPort = bound.port;
    check('本地服务启动', uiPort > 0, 'port ' + uiPort);

    const desktopHeaders = { 'X-VoiceTrack-Desktop': desktopToken };
    const unauthLocal = await fetch('http://127.0.0.1:' + uiPort + '/local/status');
    check('/local 未携带桌面令牌被拒绝', unauthLocal.status === 403, 'status=' + unauthLocal.status);

    const st = await (await fetch('http://127.0.0.1:' + uiPort + '/local/status', { headers: desktopHeaders })).json();
    check('/local/status 字段完整', ['modelPresent', 'serverReady', 'version', 'serverPort'].every(k => k in st),
      'version=' + st.version + ' model=' + st.modelPresent);

    const md = await (await fetch('http://127.0.0.1:' + uiPort + '/local/models', { headers: desktopHeaders })).json();
    check('模型列表接口', Array.isArray(md.models) && (OFFLINE_SELFTEST ? md.models.length === 0 : md.models.length > 0),
      'models=' + md.models.length + ' active=' + String(md.active || '').split(/[\\/]/).pop());
    check('下载档位目录', Array.isArray(md.catalog) && md.catalog.length === 7, 'catalog=' + (md.catalog || []).length);
    check('下载源列表', Array.isArray(md.mirrors) && md.mirrors.length >= 2, (md.mirrors || []).join('/'));
    const bad = await (await fetch('http://127.0.0.1:' + uiPort + '/local/model-use', {
      method: 'POST', headers: { ...desktopHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify({ file: 'no-such.gguf' })
    })).json();
    check('切换不存在文件被拒绝', bad.ok === false, bad.error || '');

    const idx = await fetch('http://127.0.0.1:' + uiPort + '/');
    check('静态页面可达', idx.ok, (await idx.text()).length + ' bytes');
    const js = await fetch('http://127.0.0.1:' + uiPort + '/audio.js');
    check('audio.js 可达', js.ok);

    if (OFFLINE_SELFTEST) {
      const { encodeMp3FromTimeline, encodeStereoMp3, wavFromStereoPcm, wavFromPcm, pcm24kWav } = require('./audio-export');
      const source = wavFromPcm(Buffer.alloc(48000, 2));
      const exportForm = new FormData();
      exportForm.set('format', 'wav');
      exportForm.set('options', JSON.stringify({ preset: 'audiobook' }));
      exportForm.set('voice', new Blob([source]), 'offline.wav');
      const mastered = await fetch('http://127.0.0.1:' + uiPort + '/local/audio-export', {
        method: 'POST', headers: desktopHeaders, body: exportForm
      });
      const validMaster = mastered.ok && pcm24kWav(Buffer.from(await mastered.arrayBuffer())).length === 48000;
      check('母带工作线程输出合法 WAV', validMaster, mastered.ok ? '' : await mastered.text());
      const w = openWindow(uiPort);
      const rendererErrors = [];
      w.webContents.on('console-message', event => {
        if (event.level === 'error') rendererErrors.push(event.message);
      });
      w.webContents.on('render-process-gone', (_event, details) => rendererErrors.push(details.reason));
      let firstRunReady = false;
      for (let i = 0; i < 30; i++) {
        firstRunReady = await w.webContents.executeJavaScript(
          '!document.getElementById("boot").hidden && document.querySelectorAll("#bootHint button.boot-pick").length === 2');
        if (firstRunReady) break;
        await new Promise(r => setTimeout(r, 200));
      }
      check('首启显示下载和选择本地模型入口', firstRunReady);
      const bootMs = Math.round(performance.now() - startup);
      check('首屏可操作耗时', firstRunReady && bootMs < 5000, bootMs + ' ms');
      check('窗口标题显示产品名称', w.webContents.getTitle() === PRODUCT_NAME);
      const probeSamples = 23681;
      const probe = Buffer.alloc(probeSamples * 2);
      for (let i = 768; i < probeSamples - 512; i++) {
        const t = i / 24000;
        const signal = (0.7 + 0.3 * Math.sin(2 * Math.PI * 4 * t)) *
          (0.2 * Math.sin(2 * Math.PI * (237 + 160 * t) * t) + 0.1 * Math.sin(2 * Math.PI * 870 * t));
        probe.writeInt16LE(Math.round(signal * 32768), i * 2);
      }
      const mp3 = await encodeMp3FromTimeline([{ chunks: [probe], samples: probeSamples }], 0);
      const gapless = await w.webContents.executeJavaScript(`(async () => {
        const bytes = Uint8Array.from(atob('${mp3.toString('base64')}'), char => char.charCodeAt(0));
        const decoded = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(bytes.buffer);
        const pcm = Uint8Array.from(atob('${probe.toString('base64')}'), char => char.charCodeAt(0));
        const input = new DataView(pcm.buffer);
        const output = decoded.getChannelData(0);
        let dot = 0, refPower = 0, decodedPower = 0;
        for (let i = 0; i < Math.min(output.length, ${probeSamples}); i++) {
          const a = input.getInt16(i * 2, true) / 32768;
          const b = output[i];
          dot += a * b;
          refPower += a * a;
          decodedPower += b * b;
        }
        return { samples: output.length, correlation: dot / Math.sqrt(refPower * decodedPower) };
      })()`);
      check('Electron 解码 MP3 与 PCM 样本数相同且无起始偏移',
        gapless.samples === probeSamples && gapless.correlation > 0.995, JSON.stringify(gapless));
      // Distinct low-frequency sweeps, with smooth ends to avoid broadband edge transients.
      const chirp = (start, sweep) => Int16Array.from({ length: probeSamples }, (_, i) => {
        const t = i / 24000;
        const envelope = Math.sin(Math.PI * i / probeSamples) ** 2;
        return Math.round(12000 * envelope * Math.sin(2 * Math.PI * (start + sweep * t) * t));
      });
      const left = chirp(122, 65);
      const right = chirp(320, 95);
      const stereo = {
        WAV: wavFromStereoPcm(left, right),
        MP3: await encodeStereoMp3(left, right)
      };
      for (const [format, encoded] of Object.entries(stereo)) {
        const decoded = await w.webContents.executeJavaScript(`(async () => {
          const bytes = data => Uint8Array.from(atob(data), char => char.charCodeAt(0)).buffer;
          const audio = await new OfflineAudioContext(2, 1, 24000).decodeAudioData(bytes('${encoded.toString('base64')}'));
          const input = new Int16Array(bytes('${stereo.WAV.subarray(44).toString('base64')}'));
          const correlations = Array.from({ length: audio.numberOfChannels }, (_, ch) => {
            const samples = audio.getChannelData(ch);
            let dot = 0, ref = 0, power = 0;
            for (let i = 0; i < samples.length; i++) {
              const a = input[i * 2 + ch];
              dot += a * samples[i];
              ref += a * a;
              power += samples[i] ** 2;
            }
            return dot / Math.sqrt(ref * power);
          });
          return { samples: audio.length, rate: audio.sampleRate, correlations };
        })()`);
        check('Electron 解码立体声 ' + format + ' 左右独立、样本数相同且无起始偏移',
          decoded.samples === probeSamples && decoded.rate === 24000 &&
          decoded.correlations.length === 2 && decoded.correlations.every(r => r > 0.995), JSON.stringify(decoded));
      }
      const groupedNavigation = await w.webContents.executeJavaScript(`(() => {
        const groups = Array.from(document.querySelectorAll('.nav-group'));
        if (groups.length !== 3 || document.querySelector('.nav-idx')) return false;
        const expected = [
          ['配音创作', 'chapter', 'design'],
          ['素材成品', 'library', 'outputs'],
          ['音频工具', 'convert']
        ];
        return groups.every((group, index) => {
          const buttons = [...group.querySelectorAll('button[data-tab]')];
          const summary = [group.querySelector('h2').textContent, ...buttons.map(button => button.dataset.tab)];
          return JSON.stringify(summary) === JSON.stringify(expected[index]) && buttons.every(button => {
            button.click();
            const visible = [...document.querySelectorAll('[data-panel]')].filter(panel => !panel.hidden);
            return visible.length === 1 && visible[0].dataset.panel === button.dataset.tab &&
              document.querySelector('.nav button[aria-current="page"]') === button;
          });
        });
      })()`);
      check('侧栏三组功能均可打开对应页面', groupedNavigation);
      const longformReady = await w.webContents.executeJavaScript(`(() => {
        const fullTab = document.querySelector('[data-tab="chapter"]');
        if (!fullTab || typeof BreezeLongform === 'undefined') return false;
        fullTab.click();
        const sub = document.querySelector('#subtabs [data-subtab="longform"]');
        if (!sub) return false;
        sub.click();
        const script = document.getElementById('b-text');
        script.value = '第一段\\n第二段';
        script.dispatchEvent(new Event('input'));
        return !document.querySelector('[data-panel="longform"]').hidden &&
          !document.getElementById('b-go').disabled && document.getElementById('b-plan').textContent.includes('2 段');
      })()`);
      check('长文配音页加载与分段预览', longformReady);
      const chapterReady = await w.webContents.executeJavaScript(`(() => {
        const tab = document.querySelector('[data-tab="chapter"]');
        if (!tab || typeof VoiceTrackChapter === 'undefined') return false;
        tab.click();
        const input = document.getElementById('chapter-source');
        input.value = '雨声渐远。林夏说：“门开了。”\\n\\n“等等。”她低声说。';
        document.getElementById('chapter-parse').click();
        return !document.getElementById('chapter-review').hidden &&
          document.getElementById('chapter-document').textContent === input.value &&
          document.querySelector('#chapter-document [title="林夏"]').textContent === '门开了。' &&
          document.querySelector('#chapter-document .is-unassigned').textContent === '等等。';
      })()`);
      check('正文保留原排版并自动标记对白', chapterReady);
      const chapterAIControls = await w.webContents.executeJavaScript(`(async () => {
        const el = name => document.getElementById('chapter-' + name);
        el('voice-defaults').closest('details').open = true;
        if (el('voice-defaults').textContent !== '一键配音色' || !el('ai').hidden) return false;
        await el('ai-toggle').onclick();
        const settings = await fetch('/api/v1/chapter-ai/settings').then(r => r.json());
        const ready = !el('ai').hidden && el('ai-settings').open && settings.hasKey === false;
        await el('ai-toggle').onclick();
        return ready && el('ai').hidden;
      })()`);
      check('一键配音色与 AI 接入设置', chapterAIControls);
      const assignedSelection = await w.webContents.executeJavaScript(`(() => {
        const el = name => document.getElementById('chapter-' + name);
        const before = el('document').textContent;
        const first = el('document').querySelector('[data-index="0"]').firstChild;
        const selection = document.createRange();
        selection.setStart(first, 0);
        selection.setEnd(first, 2);
        getSelection().removeAllRanges();
        getSelection().addRange(selection);
        el('document').dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        if (el('selection-tools').hidden) return false;
        el('use-voice').click();
        el('speaker-choice').value = 'role:role-1';
        el('speaker-choice').dispatchEvent(new Event('change'));
        el('apply-voice').click();
        const mark = el('document').querySelector('[data-index="0"]');
        return el('document').textContent === before && mark.textContent === '雨声' &&
          mark.title === '林夏' && getComputedStyle(mark).textDecorationLine === 'underline';
      })()`);
      check('选中文字分配角色并仅在原文中加下划线', assignedSelection);
      const storedChapter = await w.webContents.executeJavaScript(`(async () => {
        const el = name => document.getElementById('chapter-' + name);
        el('title').value = '离线章节自测';
        el('save').click();
        for (let i = 0; i < 30 && !el('status').textContent.includes('草稿已保存'); i++) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        const selected = el('history').value;
        if (!selected) return el('status').textContent;
        el('new').click();
        el('history').value = selected;
        el('history').dispatchEvent(new Event('change'));
        el('open-history').click();
        for (let i = 0; i < 30 && (el('title').value !== '离线章节自测' || el('editor').disabled); i++) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        const mark = el('document').querySelector('[data-index="0"]');
        return el('title').value === '离线章节自测' && el('document').textContent === el('source').value &&
          mark?.textContent === '雨声' && mark.title === '林夏';
      })()`);
      check('桌面无 Agent 令牌时保存草稿并从历史打开', storedChapter === true, String(storedChapter));
      const outputPlayback = await w.webContents.executeJavaScript(`(async () => {
        const item = await VoiceTrackOutputs.save({
          title: '离线精听自测', source: '自测', durationSec: 4,
          audioBlob: BreezeAudio.encodeWav(Float32Array.from({length: 96000}, (_, i) => 0.1 * Math.sin(i / 6))),
          srtText: '1\\n00:00:00,000 --> 00:00:01,000\\n第一句\\n\\n2\\n00:00:02,250 --> 00:00:04,000\\n<原始字幕>'
        });
        if (!item) return '归档未成功';
        document.querySelector('[data-tab="outputs"]').click();
        await VoiceTrackOutputs.load();
        document.querySelector('.out-play-btn').click();
        const player = document.getElementById('out-player');
        const status = document.getElementById('out-wave-status');
        const subtitles = document.getElementById('out-subtitles');
        for (let i = 0; i < 30 && (!Number.isFinite(player.duration) || subtitles.children.length !== 2 || status.textContent); i++) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        const cue = subtitles.children[1];
        if (!cue || player.duration !== 4 || status.textContent) {
          return JSON.stringify({ duration: player.duration, status: status.textContent, mediaError: player.error?.message });
        }
        cue.click();
        player.pause();
        return cue.textContent === '<原始字幕>' && player.currentTime >= 2.25 && player.currentTime < 2.5 &&
          cue.getAttribute('aria-current') === 'true';
      })()`);
      check('成品库解码波形与点击字幕精准跳转', outputPlayback === true, String(outputPlayback));
      if (localDirector) {
        const installed = await fetch('http://127.0.0.1:' + uiPort + '/local/plugins/install', {
          method: 'POST', headers: { ...desktopHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'ai-director' })
        });
        const director = installed.ok && await w.webContents.executeJavaScript(`(async () => {
          const originalFetch = window.fetch;
          window.fetch = (url, options) => url === '/api/speech'
            ? Promise.resolve(new Response(new Uint8Array(96000), { headers: { 'Content-Type': 'audio/pcm' } }))
            : originalFetch(url, options);
          try {
            await VoiceTrackPlugins.refreshPlugins(false);
            document.querySelector('[data-tab="plugin:ai-director"]').click();
            const el = name => document.getElementById('aid-' + name);
            for (let i = 0; i < 30 && el('project-new').disabled; i++) {
              await new Promise(resolve => setTimeout(resolve, 100));
            }
            await el('project-new').onclick();
            const id = el('projects').value;
            el('article').value = '门开了。';
            el('article').dispatchEvent(new Event('input'));
            await el('plan-local').onclick();
            await el('synth-all').onclick();
            if (el('result').hidden) return '单镜成片不可用：' + el('status').textContent;
            el('article').value += '\\n门外是旧书店。';
            el('article').dispatchEvent(new Event('input'));
            await el('critic').onclick();
            if (el('review').hidden || el('review-apply').hidden) return '缺漏质检未显示：' + el('review-summary').textContent;
            await el('review-apply').onclick();
            if (el('shots').children.length !== 2) return '应用质检后镜头数量不符';
            await el('review-undo').onclick();
            await el('project-new').onclick();
            el('projects').value = id;
            await el('projects').onchange();
            return el('shots').children.length === 1 && !el('result').hidden && el('article').value.includes('旧书店');
          } finally {
            window.fetch = originalFetch;
          }
        })()`);
        check('AI 导演工程重开保留录音，质检可应用和撤销', director === true, String(director));
      }
      if (process.env.VOICETRACK_SELFTEST_SCREENSHOT) {
        w.showInactive();
        await w.webContents.executeJavaScript(`(async () => {
          const el = name => document.getElementById(name);
          el('boot').remove();
          el('app').hidden = false;
          el('chapter-new').click();
          el('chapter-title').value = '雨后的末班车';
          el('chapter-source').value = [
            '雨停后，车站只剩下一盏灯。林夏问：“周明，你听见刚才的广播了吗？”周明答道：“听见了，说去镇上的末班车晚点。”',
            '值班员喊道：“两位是等末班车吗？去三号站台吧。”林夏问：“我们还有时间买瓶水吗？”',
            '“有。车到了，我用广播喊你们。”值班员说。',
            '林夏收好车票，和周明一起走向三号站台。'
          ].join('\\n\\n');
          el('chapter-parse').click();
          document.querySelector('.chapter-paper').scrollIntoView({ block: 'center' });
          const dialog = el('chapter-document').querySelector('[title="值班员"]');
          const selection = document.createRange();
          selection.selectNodeContents(dialog);
          getSelection().removeAllRanges();
          getSelection().addRange(selection);
          dialog.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
          await new Promise(resolve => {
        const timer = setTimeout(resolve, 100);
        requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
      });
          if (document.querySelector('[data-panel="chapter"]').hidden || el('chapter-selection-tools').hidden) {
            throw new Error('章节工作台演示页未渲染。');
          }
        })()`);
        await new Promise(resolve => setTimeout(resolve, 400));
        const preview = await w.webContents.capturePage();
        if (preview.isEmpty()) throw new Error('章节工作台截图为空。');
        fs.writeFileSync(process.env.VOICETRACK_SELFTEST_SCREENSHOT, preview.toPNG());
      }
      const largeChapter = await w.webContents.executeJavaScript(`(async () => {
        document.querySelector('[data-tab="chapter"]').click();
        const el = name => document.getElementById('chapter-' + name);
        const pendingNew = el('new').onclick();
        await Promise.resolve();
        document.querySelector('.core-dialog button[value=confirm]')?.click();
        await pendingNew;
        el('mode').value = 'script';
        el('source').value = Array.from({ length: 1000 }, (_, i) =>
          (i % 2 ? '林夏' : '周明') + '：第 ' + i + ' 句，她打开窗户，听见楼下的人在说话。').join('\\n');
        const before = performance.now();
        el('parse').click();
        const parseMs = performance.now() - before;
        const paper = el('document');
        const lines = paper.querySelectorAll('[data-index]');
        if (lines.length !== 1000) return { ok: false, lines: lines.length, status: el('status').textContent };
        const watch = new MutationObserver(() => {});
        watch.observe(paper, { subtree: true, attributes: true, childList: true, characterData: true });
        const target = lines[499];
        getSelection().removeAllRanges();
        const editing = performance.now();
        target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        el('use-voice').click();
        el('speaker-choice').value = 'role:role-1';
        el('speaker-choice').dispatchEvent(new Event('change'));
        el('apply-voice').click();
        const roleChanges = watch.takeRecords();
        const editMs = performance.now() - editing;
        target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        el('line-inst').click();
        el('line-inst-input').value = '语速稍慢';
        el('inst-form').requestSubmit();
        const instructionChanges = watch.takeRecords();
        watch.disconnect();
        return { ok: target.title === '周明' && roleChanges.length > 0 &&
          roleChanges.every(change => change.type === 'attributes' && change.target === target) &&
          instructionChanges.length === 0 && paper.querySelector('[data-index="999"]') === lines[999],
          lines: lines.length, parseMs: Math.round(parseMs), editMs: Math.round(editMs),
          roleChanges: roleChanges.length, instructionChanges: instructionChanges.length };
      })()`);
      check('1000 句正文单句换角色只更新目标节点，改语气不重绘正文',
        largeChapter.ok && largeChapter.parseMs < 300 && largeChapter.editMs < 125, JSON.stringify(largeChapter));
      if (!process.env.VOICETRACK_SELFTEST_SCREENSHOT) await checkRenderer(w, check, paths.dataRoot, localDirector);
      if (localDirector) await checkPluginWorkflows(w, check, true);
      await updateTest.run(w, check);
      check('Electron 控制台无 Error', rendererErrors.length === 0, rendererErrors.join(' | '));
    } else if (backend.modelPresent()) {
      backend.start();
      const t0 = Date.now();
      while (Date.now() - t0 < 180000) {
        const s = backend.status();
        if (s.serverReady) break;
        await new Promise(r => setTimeout(r, 700));
      }
      const s2 = backend.status();
      check('后端就绪', s2.serverReady, 'backend=' + (s2.backend || '?'));
      if (s2.serverReady) {
        const v = await (await fetch('http://127.0.0.1:' + uiPort + '/api/voices')).json();
        check('反代 /api 可用', Array.isArray(v), 'voices=' + v.length);
      }
      const w = openWindow(uiPort);
      await new Promise(r => w.webContents.once('did-finish-load', r));
      let booted = false;
      for (let i = 0; i < 60; i++) {
        booted = await w.webContents.executeJavaScript('!!document.getElementById("boot") && document.getElementById("boot").hidden === true');
        if (booted) break;
        await new Promise(r => setTimeout(r, 500));
      }
      check('界面完成启动进入主视图', booted === true);
      const info = await w.webContents.executeJavaScript(
        'JSON.stringify({api:document.getElementById("api-base").textContent, imp:!!document.getElementById("imp-drop"), count:document.getElementById("libCount").textContent})');
      const o = JSON.parse(info);
      check('API 地址已注入', o.api === ('http://127.0.0.1:' + uiPort + '/api'), o.api);
      check('导入音色区存在', o.imp === true);
      check('音色列表已渲染', typeof o.count === 'string', 'count=' + o.count);
      const mjson = await w.webContents.executeJavaScript(
        '(function(){var mo=document.getElementById("model-modal");if(mo.hidden)document.getElementById("model-open").click();' +
        'return new Promise(function(res){var n=0,t=setInterval(function(){' +
        'var l=document.querySelectorAll("#model-list .md-row").length;' +
        'var c=document.querySelectorAll("#model-catalog .md-row").length;' +
        'if((l>0&&c>0)||++n>25){clearInterval(t);' +
        'res(JSON.stringify({list:l,catalog:c,active:document.getElementById("model-active").textContent}));}},200);});})()');
      const mo = JSON.parse(mjson);
      check('模型弹窗列出本地模型', mo.list > 0, 'rows=' + mo.list + ' active=' + mo.active);
      check('模型弹窗列出下载档位', mo.catalog === 7, 'catalog=' + mo.catalog);
      if (testPlugins && booted) await checkPluginWorkflows(w, check, false);
      await backend.stop();
    }
  } catch (e) {
    await backend.stop();
    check('自测异常', false, (e && e.message) || String(e));
  }
  console.log('\n=== SELFTEST ===\n' + out.join('\n'));
  app.exit(out.some(l => l.startsWith('FAIL')) ? 1 : 0);
}

module.exports = { selftest };
