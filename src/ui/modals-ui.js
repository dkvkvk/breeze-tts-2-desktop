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

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { }
    document.body.removeChild(ta);
  }

  function bindApi() {
    var modal = $('api-modal');
    var base = apiBase();
    $('api-base').textContent = base;
    $('api-snippet').textContent = apiSnippet(base);
    $('api-open').onclick = function () { modal.hidden = false; };
    $('api-close').onclick = function () { modal.hidden = true; };
    modal.onclick = function (e) { if (e.target === modal) modal.hidden = true; };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') modal.hidden = true; });
    $('api-copy-base').onclick = function () {
      copyText(base).then(function () { toast('已复制接口地址'); });
    };
    $('api-copy-all').onclick = function () {
      copyText(base + '\n\n' + apiSnippet(base)).then(function () { toast('已复制地址与示例'); });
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
    if (!sourceEl) return false;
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
    dismissOnboard();
    $('help-modal').hidden = true;
    switchTab('chapter');
    var parseBtn = $('chapter-parse');
    if (!fillDemoChapterSource() || !parseBtn) return;
    parseBtn.click();
    toast('已载入示例章节：试试点击彩色下划线、按 Alt+N 跳到待确认对白，或展开角色栏点「一键配音色」。', 4500);
  }

  function openExternalRelease(url) {
    fetch('/local/open-release', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url || '' })
    }).catch(function () {});
  }

  function applyUpdateState(info, manual) {
    latestUpdateInfo = info;
    var btn = $('update-check-btn');
    var hint = $('update-hint');
    var helpVer = $('help-version');
    var helpStatus = $('help-update-status');
    var helpOpen = $('help-update-open');
    var helpNotes = $('help-update-notes');

    if (helpVer && info && info.currentVersion) {
      helpVer.textContent = '当前版本：v' + info.currentVersion;
    }

    if (!info || !info.ok) {
      var errMsg = (info && info.error) || '检查更新失败，请检查网络连接。';
      if (manual) {
        if (hint) hint.textContent = '检查失败';
        if (helpStatus) helpStatus.textContent = errMsg;
        toast(errMsg);
      }
      return;
    }

    var skipped = '';
    try { skipped = localStorage.getItem(SKIP_UPDATE_KEY) || ''; } catch (e) {}

    if (info.hasUpdate) {
      if (helpStatus) helpStatus.textContent = '发现新版本 v' + info.latestVersion + '（当前 v' + info.currentVersion + '）。';
      if (helpOpen) helpOpen.hidden = false;
      if (helpNotes) {
        helpNotes.textContent = info.notes || '包含最新功能与修复，覆盖安装自动保留模型与音色。';
        helpNotes.hidden = false;
      }
      if (manual || skipped !== info.latestVersion) {
        if (btn) {
          btn.textContent = '发现新版 v' + info.latestVersion;
          btn.classList.add('has-update');
        }
        if (hint) hint.textContent = '点击查看更新说明';
      } else if (hint) {
        hint.textContent = '已忽略 v' + info.latestVersion;
      }
      if (manual) openUpdateModal(info);
    } else {
      if (btn) {
        btn.textContent = '检查更新';
        btn.classList.remove('has-update');
      }
      var checkedMsg = '已是最新版（v' + info.currentVersion + '）';
      if (hint) hint.textContent = checkedMsg;
      if (helpStatus) helpStatus.textContent = checkedMsg;
      if (helpOpen) helpOpen.hidden = true;
      if (helpNotes) helpNotes.hidden = true;
      if (manual) toast(checkedMsg);
    }
  }

  function openUpdateModal(info) {
    if (!info || !info.hasUpdate) return;
    $('upd-title').textContent = '发现新版本 v' + info.latestVersion;
    $('upd-ver').textContent = 'v' + info.currentVersion + '  →  v' + info.latestVersion;
    var notesWrap = $('upd-notes-wrap');
    var notesEl = $('upd-notes');
    if (info.notes) {
      notesEl.textContent = info.notes;
      notesWrap.hidden = false;
    } else {
      notesWrap.hidden = true;
    }
    $('update-modal').hidden = false;
  }

  function runUpdateCheck(manual) {
    var btn = $('update-check-btn');
    var helpBtn = $('help-update-check');
    var hint = $('update-hint');
    var helpStatus = $('help-update-status');
    if (manual) {
      if (btn) btn.disabled = true;
      if (helpBtn) helpBtn.disabled = true;
      if (hint) hint.textContent = '正在检查…';
      if (helpStatus) helpStatus.textContent = '正在连接 GitHub Releases 检查更新…';
    }
    return fetch('/local/update' + (manual ? '?force=1' : ''))
      .then(function (r) { return r.json(); })
      .then(function (info) { applyUpdateState(info, manual); })
      .catch(function (e) {
        applyUpdateState({ ok: false, error: (e && e.message) || '网络异常' }, manual);
      })
      .finally(function () {
        if (btn) btn.disabled = false;
        if (helpBtn) helpBtn.disabled = false;
      });
  }

  function scheduleAutoUpdateCheck() {
    if (autoUpdateScheduled) return;
    autoUpdateScheduled = true;
    setTimeout(function () { runUpdateCheck(false); }, 3000);
  }

  function bindHelpAndUpdates() {
    var modal = $('help-modal');
    var updModal = $('update-modal');
    if (!modal) return;
    if (window.VoiceTrackTour) VoiceTrackTour.bind();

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

    $('help-open').onclick = function () {
      modal.hidden = false;
      if (latestUpdateInfo && latestUpdateInfo.currentVersion) {
        $('help-version').textContent = '当前版本：v' + latestUpdateInfo.currentVersion;
      } else {
        fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
          if (s && s.version) $('help-version').textContent = '当前版本：v' + s.version;
        }).catch(function () {});
      }
    };
    $('help-close').onclick = function () { modal.hidden = true; };
    modal.onclick = function (e) { if (e.target === modal) modal.hidden = true; };

    $('help-tour-quick').onclick = startQuickTour;
    $('help-tour-chapter').onclick = startChapterTour;

    $('onboard-help').onclick = startQuickTour;
    $('onboard-demo').onclick = loadDemoChapter;
    $('onboard-dismiss').onclick = dismissOnboard;

    $('update-check-btn').onclick = function () {
      if (latestUpdateInfo && latestUpdateInfo.ok && latestUpdateInfo.hasUpdate &&
          $('update-check-btn').classList.contains('has-update')) {
        openUpdateModal(latestUpdateInfo);
        return;
      }
      runUpdateCheck(true);
    };
    $('help-update-check').onclick = function () { runUpdateCheck(true); };
    $('help-update-open').onclick = function () { openExternalRelease(latestUpdateInfo && latestUpdateInfo.releaseUrl); };

    if (updModal) {
      $('upd-close').onclick = function () { updModal.hidden = true; };
      updModal.onclick = function (e) { if (e.target === updModal) updModal.hidden = true; };
      $('upd-download').onclick = function () {
        openExternalRelease(latestUpdateInfo && latestUpdateInfo.releaseUrl);
        updModal.hidden = true;
      };
      $('upd-skip').onclick = function () {
        if (latestUpdateInfo && latestUpdateInfo.latestVersion) {
          try { localStorage.setItem(SKIP_UPDATE_KEY, latestUpdateInfo.latestVersion); } catch (e) {}
          var btn = $('update-check-btn');
          if (btn) { btn.textContent = '检查更新'; btn.classList.remove('has-update'); }
          $('update-hint').textContent = '已忽略 v' + latestUpdateInfo.latestVersion;
        }
        updModal.hidden = true;
      };
    }

    document.addEventListener('keydown', function (e) {
      if (window.VoiceTrackTour && VoiceTrackTour.isActive()) return;
      if (e.key === 'F1') {
        e.preventDefault();
        $('help-open').click();
      } else if (e.key === 'Escape') {
        if (!modal.hidden) modal.hidden = true;
        if (updModal && !updModal.hidden) updModal.hidden = true;
      }
    });
  }

  return { bindApi, bindHelpAndUpdates, maybeShowOnboard, scheduleAutoUpdateCheck };
}
