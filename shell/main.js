'use strict';
/* Breeze TTS 2 桌面端主进程：窗口 / 托盘 / 菜单 / 单实例 / 后端生命周期 */
const { app, BrowserWindow, Tray, Menu, shell, dialog, nativeImage, safeStorage, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const backend = require('./backend');
const uiServer = require('./server');
const updater = require('./updater');

const pkg = require('./package.json');
const PRODUCT_NAME = pkg.productName;
// Keep in step with the NSIS Start Menu shortcut's APP_ID when installed.
const APP_ID = pkg.build?.appId || 'ai.breezeblue.breeze-tts-2';
const desktopToken = randomBytes(32).toString('hex');

const OFFLINE_SELFTEST = process.argv.includes('--selftest-offline');
const SELFTEST = OFFLINE_SELFTEST || process.argv.includes('--selftest');
const DEV = !app.isPackaged;

if (OFFLINE_SELFTEST) {
  // Chromium test switches: hidden-window timers/frames must not depend on
  // the user's active Windows window or desktop session.
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  if (process.env.VOICETRACK_DOC_SCREENSHOTS) app.commandLine.appendSwitch('force-device-scale-factor', '1');
}
if (process.platform === 'win32' && !SELFTEST) app.setAppUserModelId(APP_ID);

let win = null;
let tray = null;
let uiPort = 0;
let uiIsBusy = null;
let paths = null;
let quitting = false;
let installerStarted = false;

function runtimeDir() {
  if (!DEV) return path.join(process.resourcesPath, 'runtime');
  return process.env.BREEZE_RUNTIME || path.join(__dirname, 'runtime');
}

function uiDir() {
  const packed = path.join(__dirname, 'ui');
  return fs.existsSync(packed) ? packed : path.join(__dirname, '..', 'src', 'ui');
}

function repoPluginsDir() {
  return DEV ? path.resolve(__dirname, '..', 'plugins') : path.join(process.resourcesPath, 'bundled-plugins');
}

function installDefaultVoices(targetPaths = paths) {
  const source = path.join(DEV ? __dirname : process.resourcesPath, 'presets');
  const { defaultVoices } = require(path.join(uiDir(), 'chapter.js'));
  for (const id of defaultVoices) {
    const file = id + '.breeze';
    try {
      fs.copyFileSync(path.join(source, file), path.join(targetPaths.voicesDir, file), fs.constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code !== 'EEXIST') backend.recordDiagnostic('storage-error', { reason: 'storage' });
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
      }
    }
    const oldMarker = path.join(legacy, 'model-path.txt');
    const newMarker = path.join(root, 'model-path.txt');
    if (fs.existsSync(oldMarker) && !fs.existsSync(newMarker)) {
      const target = fs.readFileSync(oldMarker, 'utf8').split(/\r?\n/)[0].trim();
      if (target && fs.existsSync(target)) {
        fs.writeFileSync(newMarker, target + '\r\n', 'utf8');
      }
    }
  } catch { backend.recordDiagnostic('storage-error', { reason: 'storage' }); }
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

const notifications = new Map();
const taskLabels = { chapter: '多角色章节', longform: '单音色长文', director: 'AI 导演', watch: '热文件夹' };
function notifyTask({ kind, elapsedMs, failed }) {
  const current = win;
  if (SELFTEST || quitting || !current || current.isDestroyed() ||
      (current.isVisible() && !current.isMinimized() && current.isFocused()) ||
      !Notification.isSupported() || !Object.hasOwn(taskLabels, kind) || elapsedMs <= 10000) return false;
  try {
    notifications.get(kind)?.close();
    const notification = new Notification({
      title: PRODUCT_NAME,
      body: taskLabels[kind] + (failed ? '任务中断。点击打开成品库。' : '任务完成。点击打开成品库。'),
      icon: iconPath()
    });
    notifications.set(kind, notification);
    const forget = () => { if (notifications.get(kind) === notification) notifications.delete(kind); };
    notification.once('click', () => {
      forget();
      if (!win || win.isDestroyed()) return;
      showWindow();
      win.webContents.executeJavaScript('document.querySelector(".nav button[data-tab=outputs]")?.click()').catch(() => {});
    });
    notification.once('close', forget);
    notification.once('failed', forget);
    notification.show();
    return true;
  } catch {
    return false;
  }
}

async function installUpdate(installerPath) {
  await win?.webContents.executeJavaScript('window.VoiceTrackPlugins?.flush()');
  if (uiIsBusy?.()) throw new Error('请等待配音、模型下载或切换任务结束后再安装。');
  if (await backend.stop() === false) throw new Error('推理服务未能退出，请稍后重试。');
  try {
    // Use the existing NSIS upgrade wizard, including data migration and runAfterFinish.
    const child = spawn(installerPath, [], {
      cwd: path.dirname(installerPath), detached: true, stdio: 'ignore'
    });
    await once(child, 'spawn');
    child.unref();
  } catch (error) {
    backend.start();
    throw new Error('无法启动更新安装程序：' + error.message);
  }
  installerStarted = true;
  quitting = true;
  setImmediate(() => app.quit());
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
        { label: '检查更新', click: () => {
          showWindow();
          win?.webContents.executeJavaScript("document.getElementById('update-check-btn').click()");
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
    webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: !SELFTEST }
  });
  // The Windows taskbar needs a shell-readable icon outside app.asar.
  if (process.platform === 'win32' && app.isPackaged) {
    win.setAppDetails({
      appId: APP_ID,
      appIconPath: process.execPath,
      appIconIndex: 0,
      relaunchCommand: '"' + process.execPath + '"',
      relaunchDisplayName: PRODUCT_NAME
    });
  }
  win.once('ready-to-show', () => { if (show) win.show(); });
  let flushed = false;
  let flushing = false;
  let confirming = false;
  win.on('close', (e) => {
    const downloadingUpdate = ['downloading', 'verifying'].includes(updater.getStatus().state);
    if (!quitting && !SELFTEST && (uiIsBusy?.() || downloadingUpdate)) {
      e.preventDefault();
      if (confirming) return;
      confirming = true;
      const current = win;
      dialog.showMessageBox(current, {
        type: 'warning',
        buttons: ['继续运行', '强制退出'],
        defaultId: 0,
        cancelId: 0,
        title: PRODUCT_NAME,
        message: '当前有配音或下载任务正在进行',
        detail: '现在退出会中断当前任务（已完成的配音片段与已下载的模型分片会保留）。确定退出吗？'
      }).then(({ response }) => {
        if (response !== 1 || current.isDestroyed()) return;
        quitting = true;
        current.close();
      }).finally(() => { confirming = false; });
      return;
    }
    if (SELFTEST || flushed || installerStarted) return;
    e.preventDefault();
    if (flushing) return;
    flushing = true;
    const current = win;
    current.webContents.executeJavaScript('window.VoiceTrackPlugins?.flush()')
      .then(() => updater.cancelDownload())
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
  win.webContents.on('render-process-gone', (_event, details) => {
    backend.recordDiagnostic('renderer-exit', { reason: details.reason, exitCode: details.exitCode });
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
  const bound = await uiServer.start({
    uiDir: uiDir(), port: 18080, srvPort: paths.srvPort, backend, desktopToken, secureStorage: safeStorage,
    repoPluginsDir: repoPluginsDir(),
    installDir: app.isPackaged ? path.dirname(process.execPath) : path.resolve(__dirname, '..'),
    hooks: {
      installUpdate,
      notifyTask,
      quit: () => { quitting = true; app.quit(); },
      openVoices: () => shell.openPath(paths.voicesDir),
      openLogs: () => shell.openPath(paths.logsDir),
      openOutputs: dir => shell.openPath(dir || path.join(root, 'outputs')),
      revealOutput: file => shell.showItemInFolder(file),
      openExternal: url => shell.openExternal(url),
      pickExportFolder: async () => {
        const result = await dialog.showOpenDialog(win, {
          title: '选择默认快捷导出目录', properties: ['openDirectory', 'createDirectory']
        });
        return result.canceled ? '' : result.filePaths[0] || '';
      },
      pickWatchFolder: async () => {
        const result = await dialog.showOpenDialog(win, { title: '选择热文件夹目录', properties: ['openDirectory', 'createDirectory'] });
        return result.canceled ? '' : result.filePaths[0] || '';
      },
      pickModel: pickModel
    }
  });
  uiPort = bound.port;
  uiIsBusy = bound.isBusy;
  backend.start();
}

if (SELFTEST) {
  const { selftest } = require('./selftest');
  app.whenReady().then(() => selftest({
    app, backend, uiServer, runtimeDir, dataRoot, uiDir, repoPluginsDir, desktopToken, safeStorage,
    installDefaultVoices, PRODUCT_NAME, OFFLINE_SELFTEST,
    openWindow: port => { uiPort = port; return createWindow(false); }
  }));
} else if (gotLock) {
  const started = performance.now();
  process.on('uncaughtExceptionMonitor', () => backend.recordDiagnostic('app-error', { reason: 'uncaught' }));
  app.whenReady().then(async () => {
    try {
      await boot();
      Menu.setApplicationMenu(buildMenu());
      buildTray();
      const window = createWindow(true);
      window.webContents.once('did-finish-load', () => backend.recordDiagnostic('app-ready', {
        version: backend.VERSION, durationMs: Math.round(performance.now() - started),
        uiPort, serverPort: paths.srvPort
      }));
    } catch (e) {
      backend.recordDiagnostic('app-error', { reason: 'startup' });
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
