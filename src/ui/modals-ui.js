'use strict';

function createModalsUI({ $, toast, switchTab }) {
  /* ---------------- 接口说明 ---------------- */
  function apiBase() { return location.origin + '/api'; }

  function apiSnippet(base) {
    return [
      'import urllib.request',
      '',
      'BASE = "' + base + '"',
      '',
      '# 1) 合成，返回 24kHz 单声道 PCM（audio/pcm，16-bit little-endian）',
      '#    POST BASE/audio/speech   multipart: text  + 可选 instruction / voice_id',
      'def tts(text, instruction="", voice_id=""):',
      '    b = "----x"',
      '    body = b""',
      '    for k, v in [("text", text), ("instruction", instruction), ("voice_id", voice_id)]:',
      '        if v:',
      '            body += ("--%s\\r\\nContent-Disposition: form-data; name=\\"%s\\"\\r\\n\\r\\n%s\\r\\n" % (b, k, v)).encode()',
      '    body += ("--%s--\\r\\n" % b).encode()',
      '    req = urllib.request.Request(BASE + "/audio/speech", data=body, method="POST")',
      '    req.add_header("Content-Type", "multipart/form-data; boundary=" + b)',
      '    return urllib.request.urlopen(req, timeout=300).read()   # 裸 PCM',
      '',
      '# 2) 注册音色   POST BASE/voices   ref_audio(wav) + ref_text + name',
      '# 3) 列出音色   GET  BASE/voices',
      '# 4) 删除音色   DELETE BASE/voices/<id>',
      '# 5) 变声转换   POST BASE/audio/convert   source(wav) + voice_id',
      '# 6) 健康检查   GET  BASE/health'
    ].join('\n');
  }

  async function copyText(text, success) {
    try {
      await navigator.clipboard.writeText(text);
      toast(success);
      return;
    } catch { /* Try selecting the text within the active dialog. */ }
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    const previous = document.activeElement;
    (previous?.closest('dialog') || document.querySelector('dialog:modal') || document.body).appendChild(ta);
    ta.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* Clipboard unavailable. */ }
    ta.remove();
    previous?.focus();
    toast(copied ? success : '复制失败，请选中文字手动复制。');
  }

  function bindApi() {
    var modal = $('api-modal');
    var base = apiBase();
    $('api-base').textContent = base;
    $('api-snippet').textContent = apiSnippet(base);
    $('api-open').onclick = function () { VoiceTrackCore.modal.open(modal); };
    $('api-close').onclick = function () { VoiceTrackCore.modal.close(modal); };
    $('api-copy-base').onclick = function () {
      return copyText(base, '已复制接口地址');
    };
    $('api-copy-all').onclick = function () {
      return copyText(base + '\n\n' + apiSnippet(base), '已复制地址与示例');
    };
  }

  /* ---------------- 使用帮助、新手引导与更新监测 ---------------- */
  var ONBOARD_KEY = 'voicetrack.onboarded.v1';
  var SKIP_UPDATE_KEY = 'voicetrack.skipUpdateVersion';
  var latestUpdateInfo = null;
  var autoUpdateScheduled = false;

  function dismissOnboard() {
    var bar = $('onboard-bar');
    if (bar) bar.hidden = true;
    try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e) {}
  }

  function maybeShowOnboard() {
    var bar = $('onboard-bar');
    if (!bar) return;
    var seen = false;
    try { seen = localStorage.getItem(ONBOARD_KEY) === '1'; } catch (e) {}
    if (!seen) bar.hidden = false;
  }

  function fillDemoChapterSource() {
    var titleEl = $('chapter-title');
    var modeEl = $('chapter-mode');
    var sourceEl = $('chapter-source');
    if (!sourceEl || sourceEl.value.trim()) return false;
    titleEl.value = '雨夜码头（新手示例）';
    modeEl.value = 'novel';
    sourceEl.value = [
      '雨停之后，老码头只剩下一盏昏黄的灯。',
      '林夏追问道：“周明，末班渡船真的不会再来了吗？”',
      '周明叹道：“广播说今晚风浪太大，已经停航了。”',
      '“别慌，年轻人，进值班室喝杯热茶吧。”他笑着说。'
    ].join('\n\n');
    return true;
  }

  function loadDemoChapter() {
    if ($('chapter-source').value.trim()) {
      toast('当前已有文稿，已保留原文。可从帮助打开章节引导。');
      return;
    }
    dismissOnboard();
    VoiceTrackCore.modal.close($('help-modal'));
    switchTab('chapter');
    var parseBtn = $('chapter-parse');
    if (!fillDemoChapterSource() || !parseBtn) return;
    parseBtn.click();
    toast('已载入示例章节：试试点击彩色下划线、按 Alt+N 跳到待确认对白，或展开角色栏点「一键配音色」。', 4500);
  }

  function openExternalRelease(url) {
    return VoiceTrackCore.api('/local/open-release', { method: 'POST', json: { url: url || '' } })
      .catch(error => toast('打开发布页失败：' + error.message));
  }

  let update = { state: 'idle' };
  let pollTimer, requestId = 0;
  let checking = false, pending = false, showSkipped = false;

  function sizeLabel(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  function renderUpdate() {
    const info = latestUpdateInfo || {};
    const available = info.hasUpdate && !checking;
    const version = 'v' + info.latestVersion;
    const phase = update.state;
    const transferring = phase === 'downloading' || phase === 'verifying';
    const ready = phase === 'ready';
    const installing = phase === 'installing';
    const failed = phase === 'error';
    const percent = update.totalBytes ? update.percent + '%' : '';
    let skipped = false;
    try { skipped = !showSkipped && localStorage.getItem(SKIP_UPDATE_KEY) === info.latestVersion; } catch {}
    const visible = available && (!skipped || phase !== 'idle');
    const title = checking ? '正在检查更新…' : !info.ok ? '检查更新失败' :
      !available ? '已是最新版' : ({
        downloading: '正在下载更新', verifying: '正在校验安装包', ready: '更新已就绪',
        installing: '正在启动安装程序…', error: '更新失败'
      })[phase] || '发现新版本 ' + version;
    const message = checking ? '' : update.error || info.error || update.warning ||
      (ready ? 'SHA-256 校验通过。应用将退出并启动安装向导。' : '');

    const btn = $('update-check-btn');
    btn.classList.toggle('has-update', Boolean(visible));
    btn.textContent = !visible ? '检查更新' : ready ? '重启更新 ' + version :
      phase === 'downloading' ? ('下载更新 ' + percent).trim() : title;
    const hint = $('update-hint');
    hint.textContent = visible ? '' : available ? '已忽略 ' + version : title;
    hint.toggleAttribute('data-current', Boolean(!checking && info.ok && !available));
    if (info.currentVersion) $('help-version').textContent = '当前版本：v' + info.currentVersion;
    $('help-update-status').textContent = message;
    $('help-update-status').hidden = !message;
    $('help-update-open').hidden = !available || visible;
    $('help-update-check').hidden = !visible || phase !== 'idle';
    $('help-update-check').disabled = checking || pending;
    $('upd-title').textContent = title;
    $('upd-ver').textContent = checking ? '正在连接 GitHub Releases…' :
      available ? 'v' + info.currentVersion + '  →  ' + version +
        (info.assetSize && phase === 'idle' ? '  ·  ' + sizeLabel(info.assetSize) : '') :
      info.currentVersion ? '当前版本 v' + info.currentVersion : '暂时无法获取版本信息';
    $('upd-preserve').hidden = !available;
    $('upd-notes-wrap').hidden = $('help-update-notes').hidden = !available || !info.notes;
    if ($('upd-notes').textContent !== (info.notes || '')) {
      $('upd-notes').textContent = $('help-update-notes').textContent = info.notes || '';
    }
    $('upd-message').hidden = !message;
    $('upd-message').className = failed || !info.ok ? 'error' : update.warning ? 'warning' : '';
    $('upd-message').textContent = message;
    $('upd-progress').hidden = !transferring;
    if (transferring) {
      if (percent) $('upd-bar').value = update.percent;
      else $('upd-bar').removeAttribute('value');
      $('upd-percent').textContent = percent || '—';
      $('upd-bytes').textContent = sizeLabel(update.downloadedBytes) + ' / ' +
        (update.totalBytes ? sizeLabel(update.totalBytes) : '大小未知');
      $('upd-speed').textContent = phase === 'verifying' ? '校验中' : sizeLabel(update.speedBps) + '/s';
    }
    $('upd-manual').hidden = checking || transferring || installing || (info.ok && !available);
    $('upd-skip').hidden = !available || phase !== 'idle' || pending;
    $('upd-cancel').hidden = !transferring;
    $('upd-cancel').disabled = pending;
    const primary = $('upd-download');
    primary.hidden = checking || (info.ok && !available);
    primary.disabled = pending || installing;
    primary.textContent = !info.ok ? '重新检查' : transferring ? '后台下载' : ready ? (pending ? '正在准备安装…' : '立即重启并安装') :
      installing ? '正在安装…' : failed ? '重试下载' : '立即下载更新';
  }

  // Ignore stale polls after a cancel/retry, and keep polling while the dialog is closed.
  async function updateRequest(action) {
    clearTimeout(pollTimer);
    const id = ++requestId;
    pending = action !== 'status';
    if (pending) renderUpdate();
    try {
      const result = await VoiceTrackCore.api.json('/local/update/' + action, { method: pending ? 'POST' : 'GET' });
      if (id !== requestId) return;
      update = result;
      if (result.info) latestUpdateInfo = result.info;
    } catch (error) {
      if (id !== requestId) return;
      if (action === 'status' && update.state === 'idle') return;
      update = { state: 'error', error: error.message };
    } finally {
      if (id === requestId) {
        pending = false;
        if (latestUpdateInfo) renderUpdate();
        if (['downloading', 'verifying', 'installing'].includes(update.state)) {
          pollTimer = setTimeout(() => updateRequest('status'), 500);
        }
      }
    }
  }

  async function runUpdateCheck(manual) {
    if (manual) {
      showSkipped = true;
      VoiceTrackCore.modal.open($('update-modal'));
    }
    if (checking || pending || !['idle', 'error'].includes(update.state)) return;
    checking = true;
    if (manual) renderUpdate();
    try {
      await updateRequest('status');
      if (update.state !== 'idle' && !(manual && update.state === 'error')) return;
      update = { state: 'idle' };
      latestUpdateInfo = await VoiceTrackCore.api.json('/local/update' + (manual ? '?force=1' : ''));
    } catch (error) {
      latestUpdateInfo = { ok: false, error: error.message };
    } finally {
      checking = false;
      renderUpdate();
    }
  }

  function scheduleAutoUpdateCheck() {
    if (autoUpdateScheduled) return;
    autoUpdateScheduled = true;
    setTimeout(() => { if (!latestUpdateInfo) runUpdateCheck(false); }, 3000);
  }

  function bindHelpAndUpdates() {
    var modal = $('help-modal');
    var updModal = $('update-modal');
    if (!modal) return;
    if (window.VoiceTrackTour) VoiceTrackTour.bind();
    VoiceTrackGuides.bind();

    function startQuickTour() {
      dismissOnboard();
      if (window.VoiceTrackTour) {
        VoiceTrackTour.startQuick({ onComplete: dismissOnboard });
      }
    }

    function startChapterTour() {
      dismissOnboard();
      if (window.VoiceTrackTour) {
        VoiceTrackTour.startChapter({ fillDemoOnly: fillDemoChapterSource, onComplete: dismissOnboard });
      }
    }

    async function exportFolder(method) {
      try {
        const { folder } = await VoiceTrackCore.api.json('/local/export', { method });
        $('export-status').textContent = folder || '尚未设置，快捷导出将使用普通下载。';
        $('export-clear').disabled = !folder;
      } catch (error) { $('export-status').textContent = error.message; }
    }
    $('export-choose').onclick = () => exportFolder('POST');
    $('export-clear').onclick = () => exportFolder('DELETE');
    const current = $('help-current');
    const more = $('help-more');
    const catalog = $('help-catalog');
    // Reuse each original button (including the plugin's explanation) in exactly one place.
    const cards = Array.from(catalog.querySelectorAll('.tour-launch-grid > *, .guide-grid > *'), node => ({
      node, group: node.parentElement,
      page: node.dataset.topic || node.dataset.helpPage
    }));
    function expandHelp(expanded) {
      catalog.hidden = !expanded;
      more.setAttribute('aria-expanded', String(expanded));
      more.textContent = expanded ? '收起' : '更多帮助';
      modal.querySelector('.modal-body').scrollTop = 0;
    }
    more.onclick = () => expandHelp(catalog.hidden);
    $('help-open').onclick = function () {
      if (modal.open || window.VoiceTrackTour?.isActive()) return;
      const dialog = document.activeElement.closest('dialog[open]');
      const activePage = document.querySelector('.main').dataset.page;
      for (const { node, group, page } of cards) {
        const matches = dialog ? node.dataset.helpDialog === dialog.id : page && page === activePage;
        (matches ? current : group).append(node);
      }
      $('help-empty').hidden = current.childElementCount > 0;
      expandHelp(false);
      VoiceTrackCore.modal.open(modal);
      current.querySelector('button')?.focus({ preventScroll: true });
    };
    const settings = $('settings-modal');
    $('settings-close').onclick = () => VoiceTrackCore.modal.close(settings);
    $('settings-open').onclick = function () {
      exportFolder('GET');
      VoiceTrackCore.modal.open(settings);
      settings.querySelector('.modal-body').scrollTop = 0;
      if (latestUpdateInfo && latestUpdateInfo.currentVersion) {
        $('help-version').textContent = '当前版本：v' + latestUpdateInfo.currentVersion;
      } else {
        fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
          if (s && s.version) $('help-version').textContent = '当前版本：v' + s.version;
        }).catch(function () {});
      }
    };
    $('help-close').onclick = function () { VoiceTrackCore.modal.close(modal); };

    const diagnostics = $('diagnostics-modal');
    const report = $('diagnostics-report');
    const copy = $('diagnostics-copy');
    $('diagnostics-open').onclick = openDiagnostics;
    $('diagnostics-close').onclick = () => VoiceTrackCore.modal.close(diagnostics);
    copy.onclick = () => copyText(report.textContent, '已复制诊断报告');
    $('diagnostics-folder').onclick = () => VoiceTrackCore.api('/local/logs-dir', { method: 'POST' })
      .catch(error => toast('打开日志文件夹失败：' + error.message));

    $('help-tour-quick').onclick = startQuickTour;
    $('help-tour-chapter').onclick = startChapterTour;

    $('onboard-help').onclick = startQuickTour;
    $('onboard-demo').onclick = loadDemoChapter;
    $('onboard-dismiss').onclick = dismissOnboard;

    function showUpdate() {
      if (!checking && !pending && !$('update-check-btn').classList.contains('has-update')) {
        return runUpdateCheck(true);
      }
      renderUpdate();
      VoiceTrackCore.modal.open(updModal);
    }
    $('update-check-btn').onclick = showUpdate;
    $('help-update-check').onclick = () => runUpdateCheck(true);
    $('help-update-open').onclick = () => VoiceTrackCore.modal.open(updModal);
    $('upd-close').onclick = () => VoiceTrackCore.modal.close(updModal);
    $('upd-manual').onclick = () => openExternalRelease(latestUpdateInfo?.releaseUrl);
    $('upd-cancel').onclick = () => updateRequest('cancel');
    $('upd-download').onclick = () => {
      if (!latestUpdateInfo?.ok) return runUpdateCheck(true);
      if (['downloading', 'verifying'].includes(update.state)) return VoiceTrackCore.modal.close(updModal);
      updateRequest(update.state === 'ready' ? 'install' : 'download');
    };
    $('upd-skip').onclick = () => {
      try { localStorage.setItem(SKIP_UPDATE_KEY, latestUpdateInfo.latestVersion); } catch {}
      showSkipped = false;
      renderUpdate();
      VoiceTrackCore.modal.close(updModal);
    };
    updateRequest('status');
  }

  async function openDiagnostics() {
    VoiceTrackCore.modal.open($('diagnostics-modal'));
    const copy = $('diagnostics-copy');
    const report = $('diagnostics-report');
    copy.disabled = true;
    report.textContent = '正在读取诊断报告…';
    try {
      const { logs, ...summary } = await VoiceTrackCore.api.json('/local/diagnostics');
      report.textContent = JSON.stringify(summary, null, 2) + '\n\n' +
        (logs.length ? logs.map(entry => JSON.stringify(entry)).join('\n') : '暂无诊断事件');
      copy.disabled = false;
    } catch (error) {
      report.textContent = '读取诊断报告失败。' + error.message;
    }
  }

  return { bindApi, bindHelpAndUpdates, maybeShowOnboard, scheduleAutoUpdateCheck, openDiagnostics };
}
