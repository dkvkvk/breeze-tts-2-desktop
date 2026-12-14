'use strict';

const fs = require('node:fs');
const path = require('node:path');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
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
    // Flush the compositor's previous frame on hidden Windows surfaces before reading the real capture.
    await w.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    await delay(140);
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

module.exports = { awaitViewport, captureStudioScreenshots };
