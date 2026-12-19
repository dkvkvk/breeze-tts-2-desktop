'use strict';

// Windows-only acceptance runner. Only the data-protection sections run.
// Never execute a product installer, invoke an uninstaller or use the registry.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const shell = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(file, 'utf8');
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value, { flag: 'wx' });
};

function guard(root) {
  assert.match(path.basename(root), /^\.qa-nsis-[a-zA-Z0-9]{6}$/);
  assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(shell));
  assert.equal(read(path.join(root, '.isolated-qa')), path.basename(root));
  assert.ok(!fs.lstatSync(root).isSymbolicLink());
}

function compile(root, mode) {
  guard(root);
  const dir = path.join(root, mode);
  fs.mkdirSync(dir);
  const original = read(path.join(shell, 'build/installer.nsh')).replace(/^\uFEFF/, '');
  // Redirect both registry reads and the default drive to the test directory.
  const include = original.replace(/ReadRegStr (\$\w+) SHELL_CONTEXT [^\r\n]+/g, 'StrCpy $1 "$EXEDIR\\application"')
    .replaceAll('D:\\BreezeTTS2', '$EXEDIR\\application');
  assert.doesNotMatch(include, /\b(?:ReadReg\w+|WriteReg\w+|DeleteReg\w+|Exec\w*|RMDir\s+\/r)\b/i);
  assert.match(include, /StrCpy \$UpgradeSource "\$EXEDIR\\application"/);
  write(path.join(dir, 'isolated.nsh'), '\ufeff' + include);
  const failure = mode === 'abort' ? 'Abort' :
    mode === 'quit' ? 'IfFileExists "$EXEDIR\\retry" +3 0\nSetErrorLevel 4\nQuit' :
    mode === 'uninstall' ? 'ClearErrors\nStrCpy $R0 3\n!insertmacro customUnInstallCheck' : '';
  const script = [
    'Unicode true', 'RequestExecutionLevel user', 'SilentInstall silent',
    'OutFile "check.exe"', 'Name "VoiceTrack isolated migration test"',
    '!define APP_FILENAME Fixture', '!include "isolated.nsh"',
    '!define APP_EXECUTABLE_FILENAME "VoiceTrackStudio.exe"',
    '!macro fixtureProcess file output', 'StrCpy ${output} ' + (mode === 'running' ? '0' : '1'), '!macroend',
    '!define nsProcess::FindProcess "!insertmacro fixtureProcess"',
    'Function .onInit',
    'StrCpy $INSTDIR "$EXEDIR\\application"',
    'IfFileExists "$EXEDIR\\.fixture" +2 0', 'Abort',
    mode === 'locked' ? 'FileOpen $9 "$INSTDIR\\voices-meta.json" r' : '',
    'FunctionEnd', '!insertmacro customHeader', 'Section "fixture"',
    failure,
    // Simulate removal by parking the old tree, without deleting its contents.
    'ClearErrors', 'Rename "$INSTDIR" "$EXEDIR\\retired"', 'IfErrors 0 +2', 'Abort',
    'CreateDirectory "$INSTDIR"',
    mode === 'interrupted' ? 'IfFileExists "$EXEDIR\\retry" +3 0\nSetErrorLevel 4\nQuit' : '',
    mode === 'restore-lock' ? 'FileOpen $9 "$UpgradeBackup\\voices-meta.json" r' : '',
    mode === 'conflict' ? 'CreateDirectory "$INSTDIR\\outputs"\nFileOpen $9 "$INSTDIR\\outputs\\new" w\nFileClose $9' : '',
    '!insertmacro customInstall', 'SectionEnd'
  ].join('\n');
  write(path.join(dir, 'check.nsi'), '\ufeff' + script);
  const result = spawnSync(process.env.MAKENSIS, ['/V2', 'check.nsi'], { cwd: dir, windowsHide: true, encoding: 'utf8' });
  assert.equal(result.status, 0, result.error?.message || result.stdout + result.stderr);
  write(path.join(dir, '.fixture'), mode);
  const app = path.join(dir, 'application');
  for (const name of ['VoiceTrackStudio.exe', 'models/example', 'voices/test.breeze', 'voices-meta.json',
    'plugin-data/ai-director/test.wav', 'chapter-jobs/demo/job.json', 'cache/test-marker', 'logs/test.log']) {
    write(path.join(app, name), mode + name);
  }
  const store = require('../outputs').createOutputsStore({ dataRoot: app });
  const item = store.save({ title: '已保存', audioBuffer: Buffer.from('first'), srtText: '原字幕' });
  store.update(item.id, { favorite: true });
  store.save({ title: '只存音频', audioBuffer: Buffer.alloc(180000, 42) });
  return { app, dir, backup: app + '.voicetrack-backup' };
}

function run(dir, command, args = []) {
  const result = spawnSync(command, args, { cwd: dir, windowsHide: true, timeout: 60000, encoding: 'utf8',
    env: { ...process.env, TEMP: dir, TMP: dir, ELECTRON_RUN_AS_NODE: undefined } });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function hashes(app) {
  return Object.fromEntries(fs.readdirSync(app, { recursive: true })
    .filter(file => file !== 'VoiceTrackStudio.exe' && fs.lstatSync(path.join(app, file)).isFile())
    .map(file => [file, createHash('sha256').update(fs.readFileSync(path.join(app, file))).digest('hex')]));
}

function renderer(dir, operation) {
  const result = run(dir, require('electron'), [__filename, '--disable-background-networking', operation]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /PENDING OK/);
}

async function desktop() {
  const { app, BrowserWindow } = require('electron');
  const dir = process.cwd();
  guard(path.dirname(dir));
  assert.equal(read(path.join(dir, '.fixture')), path.basename(dir));
  const dataRoot = path.join(dir, 'application');
  const cache = path.join(dataRoot, 'cache');
  const uiDir = path.join(dir, 'ui');
  const seed = process.argv.includes('seed');
  if (seed) write(path.join(uiDir, 'index.html'), '<section id="out-pending"><div id="out-pending-list"></div></section>');
  app.setPath('userData', cache);
  await app.whenReady();
  const token = randomUUID();
  const portFile = path.join(dir, 'port');
  const { server, port } = await require('../server').start({ port: seed ? 0 : Number(read(portFile)),
    desktopToken: token, uiDir, backend: { getPaths: () => ({ dataRoot }) } });
  if (seed) write(portFile, String(port));
  assert.equal(port, Number(read(portFile)));
  const w = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await w.loadURL('http://127.0.0.1:' + port + '/');
  const inject = code => w.webContents.executeJavaScript(code);
  await inject('window.testToken = ' + JSON.stringify(token));
  await inject('(' + setupPage.toString() + ')()');
  for (const file of ['pending-outputs.js', 'outputs-ui.js']) {
    await inject(read(path.resolve(shell, '../src/ui', file)));
  }
  const damaged = process.argv.includes('damaged');
  const changed = process.argv.includes('changed');
  const result = await inject('(' + exercisePage.toString() + ')(' + seed + ',' + damaged + ',' + changed + ')');
  assert.deepEqual(result, seed || changed ? [2, 0] : [damaged ? 1 : 0, 1]);
  server.close();
  console.log('PENDING OK');
  app.quit();
}

function setupPage() {
  window.VoiceTrackCore = {
    bus: { emit() {} }, toast() {},
    el(tag, attrs, ...children) {
      const node = Object.assign(document.createElement(tag), attrs);
      if (attrs.class) node.className = attrs.class;
      node.append(...children.filter(Boolean));
      return node;
    }
  };
  const api = window.fetch.bind(window);
  window.posts = 0;
  window.fetch = (url, options = {}) => {
    if (url === '/local/outputs' && options.method === 'POST') window.posts++;
    return api(url, { ...options, headers: { ...options.headers, 'X-VoiceTrack-Desktop': window.testToken } });
  };
}

async function exercisePage(seed, damaged, changed) {
  const list = document.getElementById('out-pending-list');
  if (seed) {
    const existing = await (await fetch('/local/outputs')).json();
    for (const onlySrt of [false, true]) {
      await VoiceTrackPending.keep({ title: onlySrt ? '补字幕' : '新作品', source: '隔离测试',
        audioBlob: new Blob([new Uint8Array(180000).fill(42)], { type: 'audio/wav' }),
        srtText: onlySrt ? '补存字幕' : '完整字幕', outputId: onlySrt ? existing.items.find(row => !row.srtFile).id : undefined
      }, '写入失败');
    }
    if (list.textContent.includes('仅在当前窗口')) throw Error('IndexedDB write failed');
  } else {
    if (damaged) {
      await new Promise((resolve, reject) => {
        const open = indexedDB.open('voicetrack-pending-outputs', 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('takes', 'readwrite');
          tx.objectStore('takes').put({ id: crypto.randomUUID(), srtText: '残存的字幕' });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => reject(tx.error);
        };
      });
    }
    await VoiceTrackPending.restore();
    if (list.querySelectorAll('.out-retry').length !== 2) throw Error('pending rows lost after upgrade');
    if (changed) {
      const find = () => [...list.children].find(row => row.querySelector('strong').textContent === '补字幕');
      find().querySelector('.out-retry').click();
      for (let i = 0; i < 150 && find()?.querySelector('.out-retry')?.disabled; i++) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      if (!find()?.textContent.includes('不一致')) throw Error('mismatched audio accepted');
      let original;
      window.downloadBlob = blob => { original = blob; };
      [...find().querySelectorAll('button')].find(b => b.textContent === '下载 WAV').click();
      const bytes = new Uint8Array(await original.arrayBuffer());
      if (bytes.length !== 180000 || !bytes.every(b => b === 42)) throw Error('original pending audio lost');
      return [list.childElementCount, window.posts];
    }
    for (const count of damaged ? [3, 2] : [2, 1]) {
      list.querySelector('.out-retry').click();
      for (let i = 0; i < 150 && list.childElementCount === count; i++) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      if (list.childElementCount !== count - 1) throw Error(list.textContent);
    }
    if (damaged) {
      if (list.querySelector('.out-retry') || !list.textContent.includes('下载 SRT')) throw Error('unsafe recovery');
      let saved;
      window.downloadBlob = blob => { saved = blob; };
      [...list.querySelectorAll('button')].find(b => b.textContent === '下载 SRT').click();
      if (await saved.text() !== '残存的字幕') throw Error('lost remaining SRT');
    }
  }
  return [list.childElementCount, window.posts];
}

if (process.versions.electron) {
  desktop().catch(err => { console.error(err); require('electron').app.exit(1); });
} else {
  const { test } = require('node:test');
  for (const mode of ['upgrade', 'locked', 'abort', 'uninstall', 'quit', 'interrupted', 'conflict', 'restore-lock', 'foreign', 'running']) {
    test('isolated NSIS: ' + mode, t => {
      assert.ok(process.env.MAKENSIS && path.isAbsolute(process.env.MAKENSIS), 'Set MAKENSIS to an offline makensis.exe');
      const root = fs.mkdtempSync(path.join(shell, '.qa-nsis-'));
      write(path.join(root, '.isolated-qa'), path.basename(root));
      t.after(() => {
        guard(root);
        fs.rmSync(root, { recursive: true, maxRetries: 4 });
      });
      const { app, dir, backup } = compile(root, mode);
      if (mode === 'foreign') write(path.join(backup, 'other'), 'do not change');
      const useDesktop = ['upgrade', 'abort', 'interrupted'].includes(mode);
      if (useDesktop) renderer(dir, 'seed');
      const before = hashes(app);
      const result = run(dir, path.join(dir, 'check.exe'));
      if (mode === 'upgrade') {
        assert.equal(result.status, 0);
        assert.deepEqual(hashes(app), before);
        assert.ok(!fs.existsSync(backup));
      } else if (mode === 'foreign') {
        assert.notEqual(result.status, 0);
        assert.deepEqual(hashes(app), before);
        assert.deepEqual(fs.readdirSync(backup), ['other']);
        assert.equal(read(path.join(backup, 'other')), 'do not change');
      } else if (mode === 'conflict' || mode === 'restore-lock') {
        assert.notEqual(result.status, 0);
        if (mode === 'conflict') assert.ok(fs.existsSync(path.join(app, 'outputs/new')));
        else assert.deepEqual(fs.readdirSync(app), []);
        const saved = hashes(backup);
        delete saved['.voicetrack-upgrade'];
        assert.deepEqual(saved, before);
      } else if (mode === 'quit' || mode === 'interrupted') {
        // Abrupt exit cannot run callbacks. A second run must resume safely.
        assert.equal(result.status, 4);
        assert.ok(fs.existsSync(path.join(backup, '.voicetrack-upgrade')));
        if (mode === 'interrupted') {
          // Keep the parked old tree and let the second run park the empty one.
          fs.renameSync(path.join(dir, 'retired'), path.join(dir, 'first-retired'));
          assert.deepEqual(fs.readdirSync(app), []);
        }
        write(path.join(dir, 'retry'), 'yes');
        assert.equal(run(dir, path.join(dir, 'check.exe')).status, 0);
        assert.deepEqual(hashes(app), before);
        assert.ok(!fs.existsSync(backup));
      } else {
        assert.notEqual(result.status, 0);
        assert.deepEqual(hashes(app), before);
        assert.ok(!fs.existsSync(backup));
      }
      if (useDesktop) {
        const store = require('../outputs').createOutputsStore({ dataRoot: app });
        if (mode === 'interrupted') {
          const id = store.list().items.find(row => row.title === '只存音频').id;
          const file = store.resolveAudio(id).filePath;
          const replacement = Buffer.alloc(180000, 42);
          replacement[replacement.length - 1] = 0;
          fs.writeFileSync(file, replacement);
          renderer(dir, 'changed');
          assert.deepEqual(fs.readFileSync(file), replacement);
          assert.equal(store.resolveSrt(id), null);
          fs.writeFileSync(file, Buffer.alloc(180000, 42));
        }
        renderer(dir, mode === 'abort' ? 'damaged' : 'restore');
        const rows = store.list().items;
        assert.equal(rows.length, 3);
        const item = rows.find(row => row.title === '新作品');
        assert.deepEqual(fs.readFileSync(store.resolveAudio(item.id).filePath), Buffer.alloc(180000, 42));
        assert.equal(read(store.resolveSrt(item.id).filePath), '完整字幕');
        assert.equal(read(store.resolveSrt(rows.find(row => row.title === '只存音频').id).filePath), '补存字幕');
        assert.ok(rows.find(row => row.title === '已保存').favorite);
      }
    });
  }
}
