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
const QuickSpeech = createQuickSpeech({
  $, toast, fmtSec, setStatus, loadVoices, impStem,
  voiceName: id => state.voices.find(voice => voice.id === id)?.metadata?.display_name || id,
  activeSource: () => {
    const tab = document.querySelector(".nav-item.is-on")?.dataset.tab;
    return PAGES[tab]?.[0] || "核心合成";
  }
});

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
  $('statusText').textContent = text === '就绪' ? '模型就绪' : text;
}

/* ---------------- 页面切换（5 个侧栏入口 + 合并子模式条） ---------------- */
var PAGES = {
  design: ['快速配音', '文字捏声、选音色表演与录音克隆统一入口，单句边算边听。'],
  clone: ['快速配音', '上传或直录 3–15 秒获授权录音，即刻克隆人声并可存入音色库复用。'],
  direct: ['快速配音', '选择音色库中的声音，用自然语言精细指挥语气、语速与情绪。'],
  tools: ['工具箱', '工具与插件'],
  convert: ['变声转换', '保留原录音的说话节奏，只换掉说话的人。'],
  outputs: ['成品库', '自动保存所有页面与插件生成的音频和字幕，随时回听与导出。'],
  library: ['音色库', '收藏、标记和试听音色，也可用麦克风录入已获授权的参考音频。'],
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
  const main = document.querySelector('.main');
  if (main.dataset.page !== name) window.scrollTo({top:0, behavior:'instant'});
  var group = findSubtabGroup(name);
  var activeNav = group ? group.navTab : name;
  Array.prototype.forEach.call(document.querySelectorAll('.nav-item'), function (b) {
    var active = b.dataset.tab === activeNav;
    b.classList.toggle('is-on', active);
    if (active) { b.setAttribute('aria-current', 'page'); b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    else b.removeAttribute('aria-current');
  });
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (p) {
    p.hidden = p.dataset.panel !== name;
  });
  main.dataset.page = name;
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
  if (s.version) $('help-version').textContent = '当前版本：v' + s.version;
  $('sideMeta').textContent = [s.backend, s.serverPort && '端口 ' + s.serverPort].filter(Boolean).join(' · ');
}

function showBackendRecovery(container, status, onRestart) {
  const { el, api } = VoiceTrackCore;
  const reason = {
    memory: '推理引擎可用内存不足，可以试用仅 CPU 模式。',
    vulkan: 'Vulkan 设备或驱动出现异常，可以切换到仅 CPU 模式。',
    'missing-runtime': '找不到推理组件。可打开诊断日志查看状态。',
    'health-timeout': '推理引擎未及时响应。',
    spawn: '系统未能启动推理进程。'
  }[status.exitReason] || '推理进程意外退出。';
  const text = reason + (Number.isInteger(status.exitCode) ? ' 退出码 ' + status.exitCode + '。' : '');
  container.hidden = false;
  if (container.dataset.recovery === text && container.querySelector('.backend-recovery-actions')) return;
  container.dataset.recovery = text;
  const message = el('p', { role: 'status' }, text);
  const action = async cpu => {
    retry.disabled = cpuOnly.disabled = true;
    message.textContent = '正在重新启动推理服务…';
    try {
      await api.json(cpu ? '/local/runtime' : '/local/restart', {
        method: 'POST', ...(cpu ? { json: { device: 'cpu', restart: true } } : {})
      });
      container.replaceChildren(message);
      onRestart();
    } catch (error) {
      message.textContent = error.message;
      retry.disabled = cpuOnly.disabled = false;
    }
  };
  const retry = el('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => action(false) }, '重启后端');
  const cpuOnly = el('button', { class: 'btn btn-sm', type: 'button', onclick: () => action(true) }, '切换仅 CPU 模式并重启');
  const diagnostics = el('button', {
    class: 'btn btn-sm btn-ghost', type: 'button',
    onclick: modalsUI.openDiagnostics
  }, '诊断日志');
  container.replaceChildren(el('strong', {}, '推理服务需要恢复'), message,
    el('div', { class: 'backend-recovery-actions' }, retry, cpuOnly, diagnostics));
}

function startBackendWatch() {
  if (backendWatchTimer) return;
  backendWatchTimer = setInterval(function () {
    fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
      updateSideMeta(s);
      const recovery = $('backend-recovery');
      if (s.crashed && !s.serverReady && !s.starting) {
        setStatus('err', '推理服务已退出');
        showBackendRecovery(recovery, s, () => setStatus('busy', '正在重启'));
      } else if (s.starting) {
        recovery.hidden = true;
        if (!QuickSpeech.busy()) setStatus('busy', '正在加载模型');
      } else if (s.serverReady) {
        recovery.hidden = true;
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
        showBackendRecovery($('bootHint'), s, boot);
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
$('lib-refresh').onclick = async function () {
  this.disabled = true;
  try { await loadVoices({ notify: true }); }
  finally { this.disabled = false; }
};
Studio.bind();
QuickSpeech.bind();
bindConvertUI({ $, toast, speech: QuickSpeech });
const { restoreLastJob: restoreLastLongform, origin: longformOrigin } = bindLongform();
const { refreshHistory: refreshChapterHistory, origin: chapterOrigin } = bindChapter();
VoiceTrackTasks.bind({ switchTab });
VoiceTrackDropzone.bind({ switchTab, importVoices: voicesUI.impFiles });
modelsUI.bindModel();
voicesUI.bindImport();
modalsUI.bindApi();
modalsUI.bindHelpAndUpdates();
bindStudioBackup();
bindCommandPalette({ switchTab });
window.VoiceTrackOutputs?.bind({ longform: longformOrigin, chapter: chapterOrigin });
window.VoiceTrackPlugins?.bindPluginCenter();
boot();
