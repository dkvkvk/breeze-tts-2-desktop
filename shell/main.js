'use strict';
/* Breeze TTS 2 桌面端主进程：窗口 / 托盘 / 菜单 / 单实例 / 后端生命周期 */
const { app, BrowserWindow, Tray, Menu, shell, dialog, nativeImage, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { randomBytes } = require('node:crypto');
const backend = require('./backend');
const uiServer = require('./server');
const updater = require('./updater');
const PRODUCT_NAME = require('./package.json').productName;
const desktopToken = randomBytes(32).toString('hex');

const OFFLINE_SELFTEST = process.argv.includes('--selftest-offline');
const SELFTEST = OFFLINE_SELFTEST || process.argv.includes('--selftest');
const DEV = !app.isPackaged;

let win = null;
let tray = null;
let uiPort = 0;
let uiIsBusy = null;
let paths = null;
let quitting = false;

function runtimeDir() {
  if (!DEV) return path.join(process.resourcesPath, 'runtime');
  return process.env.BREEZE_RUNTIME || 'D:\\Breeze TTS 2\\resources\\runtime';
}

function uiDir() {
  const packed = path.join(__dirname, 'ui');
  return fs.existsSync(packed) ? packed : path.join(__dirname, '..', 'src', 'ui');
}

function repoPluginsDir() {
  return DEV ? path.resolve(__dirname, '..', 'plugins') : path.join(process.resourcesPath, 'bundled-plugins');
}

function installDefaultVoices() {
  const source = path.join(DEV ? __dirname : process.resourcesPath, 'presets');
  const { defaultVoices } = require(path.join(uiDir(), 'chapter.js'));
  for (const id of defaultVoices) {
    const file = id + '.breeze';
    try {
      fs.copyFileSync(path.join(source, file), path.join(paths.voicesDir, file), fs.constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code !== 'EEXIST') backend.log('无法安装默认音色 ' + id + '：' + error.message);
    }
  }
}

function iconPath() {
  const cands = [path.join(__dirname, 'assets', 'icon.ico'), path.join(__dirname, '..', 'assets', 'icon.ico')];
  return cands.find(p => fs.existsSync(p));
}

/* 所有数据只放安装目录：模型 / 音色 / 日志 / Chromium 缓存都不落 C 盘用户目录 */
function dataRoot() {
  if (process.env.BREEZE_DATA) return process.env.BREEZE_DATA;
  return app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..', '.data');
}

/* 把旧版（C# 外壳、数据在 %LOCALAPPDATA%）的音色与模型路径带过来 */
function migrateLegacy(root) {
  const legacy = path.join(process.env.LOCALAPPDATA || '', 'BreezeTTS2');
  if (!legacy || !fs.existsSync(legacy)) return;
  try {
    const src = path.join(legacy, 'voices');
    const dst = path.join(root, 'voices');
    if (fs.existsSync(src)) {
      const files = fs.readdirSync(src);
      const empty = !fs.existsSync(dst) || fs.readdirSync(dst).length === 0;
      if (empty && files.length) {
        fs.mkdirSync(dst, { recursive: true });
        for (const f of files) fs.copyFileSync(path.join(src, f), path.join(dst, f));
        backend.log('已迁移 ' + files.length + ' 个音色到 ' + dst);
      }
    }
    const oldMarker = path.join(legacy, 'model-path.txt');
    const newMarker = path.join(root, 'model-path.txt');
    if (fs.existsSync(oldMarker) && !fs.existsSync(newMarker)) {
      const target = fs.readFileSync(oldMarker, 'utf8').split(/\r?\n/)[0].trim();
      if (target && fs.existsSync(target)) {
        fs.writeFileSync(newMarker, target + '\r\n', 'utf8');
        backend.log('已接管旧模型路径 ' + target);
      }
    }
  } catch (e) { backend.log('迁移旧数据失败: ' + e.message); }
}

/* 让用户直接选本地 gguf，不必把 2.4 GB 挪来挪去 */
async function pickModel() {
  const r = await dialog.showOpenDialog(win, {
    title: '选择本地模型文件（.gguf）',
    properties: ['openFile'],
    defaultPath: paths ? paths.modelsDir : undefined,
    filters: [{ name: 'GGUF 模型', extensions: ['gguf'] }]
  });
  if (r.canceled || !r.filePaths.length) return false;
  return backend.useModel(r.filePaths[0]).ok;
}

/* Chromium 的缓存/GPUCache 也改到安装目录，别写 C 盘 */
try {
  const cache = path.join(dataRoot(), 'cache');
  fs.mkdirSync(cache, { recursive: true });
  app.setPath('userData', cache);
} catch (e) { }

/* ---------------- 单实例 ---------------- */
const gotLock = SELFTEST ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else if (!SELFTEST) {
  app.on('second-instance', () => showWindow());
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function buildMenu() {
  return Menu.buildFromTemplate([
    {
      label: '文件',
      submenu: [
        { label: '打开音色目录', click: () => shell.openPath(paths.voicesDir) },
        { label: '打开日志目录', click: () => shell.openPath(paths.logsDir) },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', click: () => { quitting = true; app.quit(); } }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', accelerator: 'Ctrl+R', click: () => {
          const current = win;
          if (current) current.webContents.executeJavaScript('window.VoiceTrackPlugins?.flush()')
            .then(() => current.reload()).catch(error => dialog.showErrorBox('工程保存失败', error.message));
        } },
        { label: '开发者工具', accelerator: 'Ctrl+Shift+I', click: () => win && win.webContents.toggleDevTools() },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' }
      ]
    },
    {
      label: '帮助',
      submenu: [
        { label: '使用帮助 / 新手教程', accelerator: 'F1', click: () => { showWindow(); win && win.webContents.executeJavaScript("document.getElementById('help-open').click()"); } },
        { label: '接口说明', click: () => { showWindow(); win && win.webContents.executeJavaScript("document.getElementById('api-open').click()"); } },
        { label: '检查更新', click: async () => {
            try {
              const info = await updater.checkForUpdates(backend.VERSION, undefined, { force: true });
              if (info.hasUpdate) {
                const r = await dialog.showMessageBox(win, {
                  type: 'info',
                  title: PRODUCT_NAME + ' 更新提示',
                  message: '发现新版本 v' + info.latestVersion + '（当前 v' + info.currentVersion + '）',
                  detail: info.notes || '可前往 GitHub Releases 下载新版安装包（升级自动保留模型与音色）。',
                  buttons: ['打开下载页', '稍后再说'],
                  defaultId: 0,
                  cancelId: 1
                });
                if (r.response === 0) shell.openExternal(info.releaseUrl);
              } else {
                dialog.showMessageBox(win, {
                  type: 'info',
                  title: PRODUCT_NAME,
                  message: '当前已是最新版本（v' + info.currentVersion + '）'
                });
              }
            } catch (e) {
              dialog.showMessageBox(win, {
                type: 'warning',
                title: PRODUCT_NAME,
                message: '检查更新失败',
                detail: (e && e.message) || String(e)
              });
            }
          } },
        { label: '版本信息', click: () => {
            const st = backend.status();
            dialog.showMessageBox(win, {
              type: 'info', title: PRODUCT_NAME, message: PRODUCT_NAME + ' ' + backend.VERSION,
              detail: 'Electron ' + process.versions.electron + ' / Chromium ' + process.versions.chrome +
                '\n模型：' + (st.modelFile || backend.DEFAULT_FILE) + '\n后端端口：' + (paths ? paths.srvPort : '?') +
                '　界面端口：' + uiPort + '\n\n权重仅限研究与非商业用途。'
            });
          } }
      ]
    }
  ]);
}

function buildTray() {
  const icon = iconPath();
  if (!icon) return;
  tray = new Tray(nativeImage.createFromPath(icon));
  tray.setToolTip(PRODUCT_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => showWindow() },
    { type: 'separator' },
    { label: '打开音色目录', click: () => shell.openPath(paths.voicesDir) },
    { label: '打开日志目录', click: () => shell.openPath(paths.logsDir) },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('double-click', () => showWindow());
}

function createWindow(show) {
  win = new BrowserWindow({
    width: 1280, height: 880, minWidth: 960, minHeight: 640,
    show: false, backgroundColor: '#ffffff',
    title: PRODUCT_NAME,
    icon: iconPath(),
    webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false }
  });
  win.once('ready-to-show', () => { if (show) win.show(); });
  let flushed = false;
  let flushing = false;
  win.on('close', (e) => {
    if (!quitting && !SELFTEST && uiIsBusy && uiIsBusy()) {
      e.preventDefault();
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: ['继续运行', '强制退出'],
        defaultId: 0,
        cancelId: 0,
        title: PRODUCT_NAME,
        message: '当前有配音或下载任务正在进行',
        detail: '现在退出会中断当前任务（已完成的配音片段与已下载的模型分片会保留）。确定退出吗？'
      });
      if (choice === 1) {
        quitting = true;
        win.close();
      }
      return;
    }
    if (SELFTEST || flushed) return;
    e.preventDefault();
    if (flushing) return;
    flushing = true;
    const current = win;
    current.webContents.executeJavaScript('window.VoiceTrackPlugins?.flush()')
      .then(() => {
        flushed = true;
        if (quitting) app.quit();
        else current.close();
      })
      .catch(error => {
        quitting = false;
        dialog.showErrorBox('工程保存失败', error.message);
      })
      .finally(() => { flushing = false; });
  });
  win.on('closed', () => { win = null; });
  const origin = 'http://127.0.0.1:' + uiPort;
  const webContentsId = win.webContents.id;
  win.webContents.session.webRequest.onBeforeSendHeaders({ urls: [origin + '/api/v1/*', origin + '/local/*', origin + '/plugins/*'] }, (details, callback) => {
    if (details.webContentsId === webContentsId && details.initiatorOrigin === origin) {
      callback({ requestHeaders: { ...details.requestHeaders, 'X-VoiceTrack-Desktop': desktopToken } });
    } else callback({});
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin !== origin) { e.preventDefault(); shell.openExternal(url); }
  });
  win.loadURL(origin + '/');
  return win;
}

async function boot() {
  const root = dataRoot();
  fs.mkdirSync(root, { recursive: true });
  const srvPort = await backend.findFreePortPair(18099);
  paths = backend.init({ runtime: runtimeDir(), dataRoot: root, srvPort });
  migrateLegacy(root);
  installDefaultVoices();
  backend.log(PRODUCT_NAME + ' ' + backend.VERSION + ' starting, data=' + root + ', runtime=' + paths.runtime);
  const bound = await uiServer.start({
    uiDir: uiDir(), port: 18080, srvPort: paths.srvPort, backend, desktopToken, secureStorage: safeStorage,
    repoPluginsDir: repoPluginsDir(),
    hooks: {
      quit: () => { quitting = true; app.quit(); },
      openVoices: () => shell.openPath(paths.voicesDir),
      openLogs: () => shell.openPath(paths.logsDir),
      openOutputs: dir => shell.openPath(dir || path.join(root, 'outputs')),
      revealOutput: file => shell.showItemInFolder(file),
      openExternal: url => shell.openExternal(url),
      pickModel: pickModel
    }
  });
  uiPort = bound.port;
  uiIsBusy = bound.isBusy;
  backend.log('UI listening on ' + uiPort);
  backend.start();
}

/* ---------------- 自测：不需要显示器也能跑 ---------------- */
async function selftest() {
  const out = [];
  const check = (name, ok, extra) => out.push((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + extra : ''));
  try {
    fs.mkdirSync(dataRoot(), { recursive: true });
    const srvPort = await backend.findFreePortPair(18099);
    paths = backend.init({ runtime: runtimeDir(), dataRoot: dataRoot(), srvPort });
    installDefaultVoices();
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
    const bound = await uiServer.start({
      uiDir: uiDir(), port: 18080, srvPort: paths.srvPort, backend, desktopToken, secureStorage: safeStorage, hooks: {},
      repoPluginsDir: repoPluginsDir(), pluginRegistryBases: localDirector ? [] : undefined
    });
    uiPort = bound.port;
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
      const { wavFromPcm, pcm24kWav } = require('./audio-export');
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
      const w = createWindow(false);
      let firstRunReady = false;
      for (let i = 0; i < 30; i++) {
        firstRunReady = await w.webContents.executeJavaScript(
          '!document.getElementById("boot").hidden && document.querySelectorAll("#bootHint button.boot-pick").length === 2');
        if (firstRunReady) break;
        await new Promise(r => setTimeout(r, 200));
      }
      check('首启显示下载和选择本地模型入口', firstRunReady);
      check('窗口标题显示产品名称', w.webContents.getTitle() === PRODUCT_NAME);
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
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          if (document.querySelector('[data-panel="chapter"]').hidden || el('chapter-selection-tools').hidden) {
            throw new Error('章节工作台演示页未渲染。');
          }
        })()`);
        await new Promise(resolve => setTimeout(resolve, 400));
        const preview = await w.webContents.capturePage();
        if (preview.isEmpty()) throw new Error('章节工作台截图为空。');
        fs.writeFileSync(process.env.VOICETRACK_SELFTEST_SCREENSHOT, preview.toPNG());
      }
      const largeChapter = await w.webContents.executeJavaScript(`(() => {
        document.querySelector('[data-tab="chapter"]').click();
        const el = name => document.getElementById('chapter-' + name);
        const confirm = window.confirm;
        try { window.confirm = () => true; el('new').click(); }
        finally { window.confirm = confirm; }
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
      check('1000 句正文单句换角色只更新目标节点，改语气不重绘正文', largeChapter.ok, JSON.stringify(largeChapter));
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
      createWindow(false);
      const w = win;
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
      backend.stop();
    }
  } catch (e) {
    check('自测异常', false, (e && e.message) || String(e));
  }
  console.log('\n=== SELFTEST ===\n' + out.join('\n'));
  app.exit(out.some(l => l.startsWith('FAIL')) ? 1 : 0);
}

if (SELFTEST) {
  app.whenReady().then(selftest);
} else if (gotLock) {
  app.whenReady().then(async () => {
    try {
      await boot();
      Menu.setApplicationMenu(buildMenu());
      buildTray();
      createWindow(true);
    } catch (e) {
      dialog.showErrorBox(PRODUCT_NAME + ' 启动失败', (e && e.message) || String(e));
      app.quit();
    }
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') { quitting = true; app.quit(); } });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => {
    if (tray) { tray.destroy(); tray = null; }
    if (backend.getPaths() && backend.status().downloading) backend.stopDownload();
    backend.stop();
  });
}
