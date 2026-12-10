'use strict';
/* Breeze TTS 2 — 中文界面逻辑 */
var $ = function (id) { return document.getElementById(id); };
const state = { voices: [] };
const { toast } = VoiceTrackCore;
const voicesUI = createVoicesUI({ $, state, toast, fmtSec, fmtSize, getSpeech: () => QuickSpeech });
const { loadVoices, voiceDisplayName, impStem } = voicesUI;
const modelsUI = createModelsUI({ $, toast, fmtSize, getSpeech: () => QuickSpeech, onBoot: boot });
const modalsUI = createModalsUI({ $, toast, switchTab });
let backendWatchTimer;
const QuickSpeech = createQuickSpeech({ $, toast, fmtSec, setStatus, loadVoices, impStem, activeSource: () => {
  const tab = document.querySelector(".nav-item.is-on")?.dataset.tab;
  return PAGES[tab]?.[0] || "核心合成";
} });

function fmtSec(s) {
  if (!isFinite(s)) return '—';
  if (s < 60) return s.toFixed(2) + ' 秒';
  var m = Math.floor(s / 60);
  return m + ' 分 ' + (s - m * 60).toFixed(1) + ' 秒';
}
function fmtSize(b) {
  if (!b) return '0 MB';
  return (b / 1048576).toFixed(1) + ' MB';
}

/* ---------------- 状态 ---------------- */
function setStatus(kind, text) {
  var s = $('status');
  s.className = 'status ' + (kind === 'busy' ? 'busy' : (kind === 'err' ? 'err' : 'ok'));
  $('statusText').textContent = text;
}

/* ---------------- 页面切换（5 个侧栏入口 + 合并子模式条） ---------------- */
var PAGES = {
  design: ['快速配音', '文字捏声、选音色表演与录音克隆统一入口，单句边算边听。'],
  clone: ['快速配音', '上传 6–15 秒获授权录音，即刻克隆人声并可存入音色库复用。'],
  direct: ['快速配音', '选择音色库中的声音，用自然语言精细指挥语气、语速与情绪。'],
  convert: ['变声转换', '保留原录音的说话节奏，只换掉说话的人。'],
  outputs: ['成品库', '自动保存所有页面与插件生成的音频和字幕，随时回听与导出。'],
  library: ['音色库', '管理已保存的音色，支持批量导入、一键试听与彻底删除。'],
  longform: ['整篇配音', '单音色长文自动分段、断点续跑，导出完整音频与对齐字幕。'],
  chapter: ['整篇配音', '多角色章节自动识别对白、分配音色与单句语气，支持分轨导出。']
};
var SUBTAB_GROUPS = [
  { navTab: 'chapter', tabs: [{ id: 'chapter', label: '多角色章节' }, { id: 'longform', label: '单音色长文' }] },
  { navTab: 'design', tabs: [{ id: 'design', label: '文字捏声' }, { id: 'direct', label: '选音色表演' }, { id: 'clone', label: '录音克隆' }] }
];
function findSubtabGroup(name) {
  for (var i = 0; i < SUBTAB_GROUPS.length; i++) {
    if (SUBTAB_GROUPS[i].tabs.some(function (t) { return t.id === name; })) return SUBTAB_GROUPS[i];
  }
  return null;
}
function renderSubtabs(group, activeName) {
  var bar = $('subtabs');
  if (!bar) return;
  if (!group) { bar.hidden = true; bar.replaceChildren(); return; }
  bar.replaceChildren();
  group.tabs.forEach(function (t) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'subtab-btn' + (t.id === activeName ? ' is-on' : '');
    btn.dataset.subtab = t.id;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', t.id === activeName ? 'true' : 'false');
    btn.textContent = t.label;
    btn.onclick = function () { switchTab(t.id); };
    bar.appendChild(btn);
  });
  bar.hidden = false;
}
function switchTab(name) {
  var group = findSubtabGroup(name);
  var activeNav = group ? group.navTab : name;
  Array.prototype.forEach.call(document.querySelectorAll('.nav-item'), function (b) {
    var active = b.dataset.tab === activeNav;
    b.classList.toggle('is-on', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (p) {
    p.hidden = p.dataset.panel !== name;
  });
  renderSubtabs(group, name);
  $('pageTitle').textContent = PAGES[name][0];
  $('pageDesc').textContent = PAGES[name][1];
  if (name === 'library') loadVoices();
  if (name === 'outputs' && window.VoiceTrackOutputs) VoiceTrackOutputs.load();
  if (name === 'chapter') refreshChapterHistory();
  if (name === 'clone') QuickSpeech.syncCloneMode();
  if (name !== 'library') voicesUI.stopLibPreview();
  VoiceTrackCore.bus.emit('page:changed', name);
}

function updateSideMeta(s) {
  $('sideMeta').replaceChildren('v' + (s.version || '?'), document.createElement('br'),
    (s.backend || '') + (s.serverPort ? ('　端口 ' + s.serverPort) : ''));
}

function ensureRestartButton() {
  var btn = $('side-restart');
  if (btn) return btn;
  btn = document.createElement('button');
  btn.id = 'side-restart';
  btn.type = 'button';
  btn.className = 'btn btn-sm side-restart';
  btn.textContent = '重启推理服务';
  btn.onclick = function () {
    btn.disabled = true;
    btn.textContent = '正在重启…';
    setStatus('busy', '正在重启');
    fetch('/local/restart', { method: 'POST' })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res && res.ok === false) {
          toast(res.error || '无法重启服务');
          btn.disabled = false;
          btn.textContent = '重启推理服务';
        }
      })
      .catch(function (e) {
        toast('重启失败：' + e.message);
        btn.disabled = false;
        btn.textContent = '重启推理服务';
      });
  };
  document.querySelector('.side-foot').appendChild(btn);
  return btn;
}

function startBackendWatch() {
  if (backendWatchTimer) return;
  backendWatchTimer = setInterval(function () {
    fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
      updateSideMeta(s);
      var btn = $('side-restart');
      if (s.crashed && !s.serverReady && !s.starting) {
        setStatus('err', '推理服务已退出');
        var restartBtn = ensureRestartButton();
        restartBtn.hidden = false;
        restartBtn.disabled = false;
        restartBtn.textContent = '重启推理服务';
      } else if (s.starting) {
        if (btn) btn.hidden = true;
        if (!QuickSpeech.busy()) setStatus('busy', '正在加载模型');
      } else if (s.serverReady) {
        if (btn) btn.hidden = true;
        if (!QuickSpeech.busy() && ($('status').classList.contains('err') ||
            $('statusText').textContent === '正在加载模型' ||
            $('statusText').textContent === '正在重启')) {
          setStatus('ok', '就绪');
          loadVoices();
        }
      }
    }).catch(function () {});
  }, 4000);
}

function boot() {
  fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
    updateSideMeta(s);
    if (!s.modelPresent) {
      if (s.downloading) {
        modelsUI.downloadFlow(true);
        return;
      }
      $('bootText').textContent = '尚未安装模型';
      if ($('bootHint').querySelector('.boot-pick')) return;
      modelsUI.renderBootActions('');
      return;
    }
    if (!s.serverReady) {
      if (s.crashed && !s.starting) {
        $('bootText').textContent = '推理服务未能启动';
        $('bootBar').style.width = '0%';
        var hint = $('bootHint');
        hint.innerHTML = '';
        var msg = document.createElement('div');
        msg.className = 'boot-msg';
        msg.textContent = s.message || ('推理进程意外退出' + (s.exitCode !== null && s.exitCode !== undefined ? ('（退出码 ' + s.exitCode + '）') : ''));
        var retry = document.createElement('button');
        retry.className = 'btn btn-primary btn-sm';
        retry.textContent = '重试启动';
        retry.onclick = function () {
          retry.disabled = true;
          fetch('/local/restart', { method: 'POST' }).then(function () { boot(); });
        };
        hint.appendChild(msg);
        hint.appendChild(retry);
        return;
      }
      $('bootText').textContent = s.starting ? '正在加载模型' : '正在启动推理服务';
      $('bootHint').textContent = s.message || '首次加载约需 10–20 秒。';
      $('bootBar').style.width = '55%';
      setTimeout(boot, 1200);
      return;
    }
    $('bootBar').style.width = '100%';
    $('boot').hidden = true;
    $('app').hidden = false;
    setStatus('ok', '就绪');
    loadVoices().then(function () { if (restoreLastLongform) restoreLastLongform(); });
    requestAnimationFrame(() => requestIdleCallback(() => window.VoiceTrackPlugins?.bootPlugins(), { timeout: 1000 }));
    startBackendWatch();
    modalsUI.maybeShowOnboard();
    modalsUI.scheduleAutoUpdateCheck();
    var h = (location.hash || '').replace('#', '');
    switchTab(Object.hasOwn(PAGES, h) ? h : 'chapter');
    if (h === 'api') $('api-open').click();
    if (h === 'model') $('model-open').click();
    if (h === 'help') $('help-open').click();
  }).catch(function (e) {
    $('bootText').textContent = '无法连接本地服务';
    $('bootHint').textContent = String(e.message || e);
  });
}

/* ---------------- 启动 ---------------- */
Array.prototype.forEach.call(document.querySelectorAll('.nav-item'), function (b) {
  b.onclick = function () { switchTab(b.dataset.tab); };
});
$('lib-refresh').onclick = function () { loadVoices().then(function () { toast('已刷新'); }); };
QuickSpeech.bind();
bindConvertUI({ $, toast, speech: QuickSpeech });
const restoreLastLongform = bindLongform();
const refreshChapterHistory = bindChapter();
modelsUI.bindModel();
voicesUI.bindImport();
modalsUI.bindApi();
modalsUI.bindHelpAndUpdates();
bindCommandPalette({ switchTab });
window.VoiceTrackOutputs?.bind();
window.VoiceTrackPlugins?.bindPluginCenter();
boot();

