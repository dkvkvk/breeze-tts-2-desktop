'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { checkRenderer } = require('./studio-checks');
const { checkPluginWorkflows } = require('./plugin-checks');
function offlineUpdate(root) {
  const { checkForUpdates, createUpdateManager } = require('../updater');
  const directory = path.join(root, 'update-test-' + randomUUID());
  const file = 'VoiceTrackStudio-Setup-999.0.0.exe';
  const bytes = Buffer.from('MZtest');
  const hash = createHash('sha256').update(bytes).digest('hex');
  let finish, installed, currentOnly = true;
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
      checkForUpdates: ver => currentOnly ? { ok: true, currentVersion: ver, latestVersion: ver, hasUpdate: false } :
        checkForUpdates(ver, async () => Response.json({ tag_name: 'v999.0.0' })),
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
        await js("$('settings-open').click(); $('update-check-btn').click()");
        await waitFor("$('update-modal').open && $('update-hint').textContent === '已是最新版'");
        await js("$('upd-close').click()");
        await delay(100);
        const aligned = await js(`(() => {
          const box = document.querySelector('.help-update-box');
          const rect = id => $(id).getBoundingClientRect();
          const text = box.innerText;
          const v = $('help-version').textContent.split('：').pop();
          return v && text.split(v).length === 2 && text.split('已是最新版').length === 2 &&
            Math.abs(rect('update-check-btn').top - rect('diagnostics-open').top) < 2 &&
            Math.abs(rect('update-check-btn').left - rect('help-version').left) < 2 &&
            $('help-update-status').hidden;
        })()`);
        check('更新与诊断只显示一次版本和最新状态，两个操作左对齐并排', aligned);
        await js("$('settings-close').click()");
        currentOnly = false;
        await js("$('update-check-btn').click()");
        await waitFor("$('update-modal').open && !$('upd-download').hidden && $('upd-download').textContent === '立即下载更新'");
        await js("$('upd-download').click()");
        await waitFor("$('upd-bar').value === 50 && $('upd-download').textContent === '后台下载'");
        await js("$('upd-download').click()");
        check('更新弹窗关闭后设置页显示下载进度', await js("!$('update-modal').open && $('update-check-btn').textContent === '下载更新 50%'"));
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
/* ---------------- 自测：不需要显示器也能跑 ---------------- */
async function offlineCache(uiServer, uiDir, desktopToken, dataRoot, check) {
  // Separate disposable workspace: an offline diagnostic must never clear real user audio.
  const root = fs.mkdtempSync(path.join(dataRoot, 'selftest-cache-'));
  const modelPath = path.join(root, 'fixture.gguf');
  let calls = 0, local;
  const engine = require('node:http').createServer((req, res) => {
    req.resume();
    req.on('end', () => res.writeHead(200, { 'Content-Type': 'audio/pcm' }).end(Buffer.alloc(4800, ++calls)));
  });
  try {
    fs.writeFileSync(modelPath, 'offline fixture');
    engine.listen(0, '127.0.0.1');
    await require('node:events').once(engine, 'listening');
    const paths = { dataRoot: root, modelPath, srvPort: engine.address().port };
    local = await uiServer.start({ uiDir, port: 0, desktopToken, backend: { getPaths: () => paths } });
    const base = 'http://127.0.0.1:' + local.port;
    const input = new FormData();
    input.set('text', '测试'); input.set('seed', '17');
    const speak = () => fetch(base + '/api/speech', { method: 'POST', body: input });
    const first = await (await speak()).arrayBuffer();
    const hit = await speak();
    check('固定种子经 HTTP 复用 PCM', hit.headers.get('X-VoiceTrack-Cache') === 'hit' && calls === 1 &&
      Buffer.from(first).equals(Buffer.from(await hit.arrayBuffer())));
    const status = await (await fetch(base + '/local/cache/synth', { method: 'DELETE',
      headers: { 'X-VoiceTrack-Desktop': desktopToken } })).json();
    check('清空缓存后重新推理', !status.bytes && !(await speak()).headers.has('X-VoiceTrack-Cache') && calls === 2);
  } finally {
    local?.server.close();
    engine.close();
    if (path.dirname(root) === dataRoot && /^selftest-cache-[a-z0-9]{6}$/i.test(path.basename(root))) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
}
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
      const chapterAi = require('../chapter-ai');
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

    if (OFFLINE_SELFTEST) await offlineCache(uiServer, uiDir(), desktopToken, paths.dataRoot, check);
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
      const { encodeMp3FromTimeline, encodeStereoMp3, wavFromStereoPcm, wavFromPcm, pcm24kWav } = require('../audio-export');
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
        const buttons = [...document.querySelectorAll('.nav-group button[data-tab]')];
        if (buttons.map(b => b.dataset.tab).join() !== 'design,chapter,library,outputs,tools') return false;
        if (!buttons.every(button => {
          button.click();
          const visible = [...document.querySelectorAll('[data-panel]')].filter(panel => !panel.hidden);
          return visible.length === 1 && visible[0].dataset.panel === button.dataset.tab &&
            document.querySelector('.nav button[aria-current="page"]') === button;
        })) return false;
        const convert = document.querySelector('[data-tool="convert"] .tool-open');
        convert?.click();
        return !!convert && !document.querySelector('[data-panel="convert"]').hidden;
      })()`);
      check('五个主入口与工具箱中的变声转换均可打开对应页面', groupedNavigation);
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
      if (localDirector && !process.env.VOICETRACK_SELFTEST_SCREENSHOT) {
        const loaded = new Promise(resolve => w.webContents.once('did-finish-load', resolve));
        w.webContents.reload();
        await loaded;
        const recovery = await w.webContents.executeJavaScript('(' + checkPendingDownloads.toString() + ')()');
        for (const result of recovery) check(...result);
      }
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

// Runs in a freshly loaded renderer, with the same isolated storage partition.
async function checkPendingDownloads() {
  const results = [];
  const list = $('out-pending-list');
  const wait = async ready => {
    for (let i = 0; i < 100 && !ready(); i++) await new Promise(resolve => setTimeout(resolve, 30));
    return ready();
  };
  const oldDownload = downloadBlob;
  const oldAdd = IDBObjectStore.prototype.add;
  const oldFetch = window.fetch;
  const downloads = [];
  try {
    downloadBlob = (blob, name) => downloads.push({ blob, name });
    const find = label => [...list.children].find(row => row.textContent.includes(label));
    await wait(() => find('英语听力'));
    const getPair = row => {
      const buttons = row.querySelectorAll('button');
      buttons[0].click();
      buttons[1].click();
      return downloads.splice(0);
    };
    const stored = find('英语听力');
    const pair = stored ? getPair(stored) : [];
    results.push(['重新加载窗口后从暂存取回音频和对应字幕',
      !!stored && !stored.textContent.includes('仅在当前窗口') &&
      (await pair[0].blob.arrayBuffer()).byteLength === 384044 && (await pair[1].blob.text()).includes('Room 304.')]);

    IDBObjectStore.prototype.add = function () { throw new DOMException('fixture', 'QuotaExceededError'); };
    window.fetch = (url, opts) => url === '/local/outputs' && opts?.method === 'POST'
      ? Promise.resolve(Response.json({ error: '磁盘写入失败' }, { status: 400 })) : oldFetch(url, opts);
    const srt = '1\n00:00:00,000 --> 00:00:00,500\n暂存测试';
    const wav = BreezeLongform.wav([{ start: 0, samples: 12000, chunks: [new Uint8Array(24000)] }], 0);
    const result = await VoiceTrackOutputs.save({ title: '双重写入失败', audioBlob: wav, srtText: srt });
    const memory = find('双重写入失败');
    const fallback = memory ? getPair(memory) : [];
    results.push(['成品库和暂存同时失败，窗口内仍可下载且明确提示',
      !result && !!memory && memory.textContent.includes('仅在当前窗口') &&
      fallback[0].blob === wav && await fallback[1].blob.text() === srt]);

    const count = list.childElementCount;
    const originalRow = [...list.children].find(row => row.textContent.includes('英语听力') &&
      row.querySelector('.out-retry')?.textContent === '只重试字幕');
    let audioPosts = 0, srtPosts = 0, failSubtitle = false;
    window.fetch = (url, opts) => {
      if (opts?.method === 'POST' && url === '/local/outputs') audioPosts++;
      if (opts?.method === 'POST' && String(url).endsWith('/srt')) {
        srtPosts++;
        if (failSubtitle) return Promise.resolve(Response.json({ error: 'disk full' }, { status: 400 }));
      }
      return oldFetch(url, opts);
    };
    originalRow?.querySelector('.out-retry').click();
    await wait(() => list.childElementCount === count - 1);
    await VoiceTrackPending.restore();
    results.push(['刷新后只重试字幕，不再上传音频，成功后移除暂存',
      !!originalRow && audioPosts === 0 && srtPosts === 1 && list.childElementCount === count - 1]);

    const retryMemory = () => find('双重写入失败')?.querySelector('.out-retry');
    const retryTwice = async () => {
      const button = retryMemory();
      button.click();
      button.click();
      await wait(() => !retryMemory()?.disabled);
    };

    audioPosts = srtPosts = 0;
    failSubtitle = true;
    await retryTwice();
    results.push(['双击只上传一次，重试时字幕写入失败转为仅补字幕',
      audioPosts === 1 && srtPosts === 1 && retryMemory()?.textContent === '只重试字幕' &&
      list.childElementCount === count - 1]);
    failSubtitle = false;
    await retryTwice();
    const rows = (await VoiceTrackCore.api.json('/local/outputs')).items.filter(item => item.title === '双重写入失败');
    results.push(['再次补字幕后只留一条成品，原始音频与字幕配套',
      !retryMemory() && audioPosts === 1 && srtPosts === 2 && rows.length === 1 && rows[0].bytes === wav.size &&
      (await (await oldFetch('/local/outputs/' + rows[0].id + '/srt')).text()) === srt]);
  } finally {
    window.fetch = oldFetch;
    IDBObjectStore.prototype.add = oldAdd;
    downloadBlob = oldDownload;
  }
  return results;
}

module.exports = { selftest };
