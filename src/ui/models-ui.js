'use strict';

function createModelsUI({ $, toast, fmtSize, getSpeech, onBoot }) {
  /* ---------------- 表单读取 ---------------- */
  /* ---------------- 首次运行：下载模型 ---------------- */
  var bootDlTimer = null;

  function renderBootActions(prefixText) {
    var hint = $('bootHint');
    hint.innerHTML = '';
    if (prefixText) {
      var msg = document.createElement('div');
      msg.className = 'boot-msg';
      msg.textContent = prefixText;
      hint.appendChild(msg);
    }
    var b = document.createElement('button');
    b.className = 'btn btn-primary boot-pick';
    b.textContent = '下载模型（2.54 GB）';
    b.onclick = function () { downloadFlow(false); };
    hint.appendChild(b);
    var b2 = document.createElement('button');
    b2.className = 'btn btn-sm boot-pick boot-alt';
    b2.textContent = '使用本地模型文件…';
    b2.onclick = function () {
      VoiceTrackCore.api.json('/local/pick-model', { method: 'POST' })
        .then(result => { if (result.ok) onBoot(); })
        .catch(error => toast('打开模型失败：' + error.message));
    };
    hint.appendChild(b2);
  }

  async function cancelDownload() {
    const result = await VoiceTrackCore.api.json('/local/download-stop', { method: 'POST' });
    if (!result.ok) throw new Error(result.error || '服务未确认取消');
  }

  function downloadFlow(attachOnly) {
    var bar = $('bootBar'), hint = $('bootHint'), txt = $('bootText');
    if (bootDlTimer) { clearInterval(bootDlTimer); bootDlTimer = null; }
    txt.textContent = '正在下载模型（约 2.54 GB）';
    hint.innerHTML = '';
    var info = document.createElement('div');
    info.className = 'boot-msg';
    info.textContent = '首次运行需要下载模型文件，可关闭窗口稍后继续（支持断点续传）。';
    var cancel = document.createElement('button');
    cancel.className = 'btn btn-sm btn-ghost';
    cancel.textContent = '取消下载';
    cancel.onclick = function () {
      cancel.disabled = true;
      cancelDownload().then(function () {
        if (bootDlTimer) { clearInterval(bootDlTimer); bootDlTimer = null; }
        bar.style.width = '0%';
        $('bootText').textContent = '已取消下载';
        renderBootActions('已下载部分会保留，下次可继续续传。');
      }).catch(function (error) {
        cancel.disabled = false;
        toast('取消下载失败：' + error.message);
      });
    };
    hint.appendChild(info);
    hint.appendChild(cancel);

    function pollDownload() {
      fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
        var dl = s.download || {};
        var got = dl.bytes || s.downloadBytes || 0;
        var total = dl.total || s.modelTotal || 0;
        if (total > 0) {
          var pct = Math.min(100, got / total * 100);
          bar.style.width = pct.toFixed(1) + '%';
          var speed = dl.speed ? (dl.speed.toFixed(1) + ' MB/s') : (s.speedText || '');
          var mirror = dl.mirror ? (' · ' + dl.mirror) : '';
          info.textContent = fmtSize(got) + ' / ' + fmtSize(total) + '　' +
            pct.toFixed(1) + '%' + (speed ? ('　' + speed) : '') + mirror;
        }
        if (s.modelPresent) {
          if (bootDlTimer) { clearInterval(bootDlTimer); bootDlTimer = null; }
          onBoot();
          return;
        }
        var err = dl.error || s.error;
        if (!dl.running && !s.downloading && err) {
          if (bootDlTimer) { clearInterval(bootDlTimer); bootDlTimer = null; }
          txt.textContent = '下载失败';
          renderBootActions(err + '（已下载部分会保留，点击可续传）');
        }
      }).catch(function () {});
    }

    var startReq = attachOnly
      ? Promise.resolve({ ok: true })
      : fetch('/local/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        }).then(function (r) { return r.json(); });

    startReq.then(function (res) {
      if (!res || res.ok === false) {
        txt.textContent = '下载失败';
        renderBootActions((res && res.error) || '无法开始下载');
        return;
      }
      pollDownload();
      bootDlTimer = setInterval(pollDownload, 1000);
    }).catch(function (e) {
      txt.textContent = '下载失败';
      renderBootActions(String((e && e.message) || e));
    });
  }

  /* ---------------- 模型：切换与下载 ---------------- */
  var mdTimer = null;

  function mdGb(bytes) { return (bytes / 1073741824).toFixed(2) + ' GB'; }

  async function cache(method = 'GET', json) {
    try {
      const result = await VoiceTrackCore.api.json('/local/cache/synth', { method, json });
      $('synth-enable').checked = result.enabled;
      $('synth-stats').textContent = result.entries + ' 条 · ' + fmtSize(result.bytes) + ' / ' + result.limitMiB + ' MiB';
    } catch (error) { $('synth-stats').textContent = error.message; }
  }

  function mdRender(data) {
    const hw = data.hardware;
    if (hw) $('model-hw').textContent = hw.platform + ' · ' + hw.memoryGiB + ' GiB · ' + hw.cores + ' 逻辑核心 · 建议 ' + hw.id.toUpperCase();
    cache();
    var active = data.active || '';
    $('model-active').textContent = active ? active.split(/[\\/]/).pop() : '（未选择）';
    $('model-dir').textContent = '模型目录：' + (data.modelsDir || '') + '　·　放进去的 .gguf 会自动出现在下面';
    var devSel = $('model-device');
    if (devSel && data.device) devSel.value = data.device === 'cpu' ? 'cpu' : 'auto';

    var list = $('model-list');
    list.innerHTML = '';
    $('model-count').textContent = String((data.models || []).length);
    if (!(data.models || []).length) {
      var e = document.createElement('div');
      e.className = 'md-empty';
      e.textContent = '这个目录里还没有 .gguf 文件';
      list.appendChild(e);
    }
    (data.models || []).forEach(function (m) {
      var row = document.createElement('div');
      row.className = 'md-row' + (m.active ? ' is-on' : '');
      var main = document.createElement('div');
      main.className = 'md-row-main';
      var nm = document.createElement('div');
      nm.className = 'md-row-name';
      nm.textContent = m.file;
      var meta = document.createElement('div');
      meta.className = 'md-row-meta';
      meta.textContent = m.label + '　·　' + mdGb(m.bytes) + (m.known ? '' : '　·　本地文件');
      main.appendChild(nm); main.appendChild(meta);
      row.appendChild(main);
      var b = document.createElement('button');
      b.className = 'btn btn-sm' + (m.active ? ' is-disabled' : '');
      b.textContent = m.active ? '使用中' : '切换';
      b.disabled = Boolean(m.active);
      if (!m.active) {
        b.onclick = function () {
          b.disabled = true; b.textContent = '切换中…';
          fetch('/local/model-use', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: m.path })
          }).then(function (r) { return r.json(); }).then(function (res) {
            if (!res.ok) { toast('切换失败：' + (res.error || '未知错误')); b.disabled = false; b.textContent = '切换'; return; }
            VoiceTrackCore.bus.emit('models:changed');
            toast('已切换到 ' + m.file + '，服务重启中');
            $('bootText').textContent = '正在加载 ' + m.file;
            setTimeout(mdRefresh, 800);
            setTimeout(mdRefresh, 3000);
          }).catch(function (e) { toast('切换失败：' + e.message); b.disabled = false; b.textContent = '切换'; });
        };
      }
      row.appendChild(b);
      list.appendChild(row);
    });

    var cat = $('model-catalog');
    cat.innerHTML = '';
    (data.catalog || []).forEach(function (c) {
      var have = (data.models || []).some(function (m) { return m.file === c.file; });
      var row = document.createElement('div');
      row.className = 'md-row';
      var main = document.createElement('div');
      main.className = 'md-row-main';
      var nm = document.createElement('div');
      nm.className = 'md-row-name';
      nm.textContent = c.label + (c.id === hw?.id ? '  【推荐本机】' : '');
      var meta = document.createElement('div');
      meta.className = 'md-row-meta';
      meta.textContent = mdGb(c.size) + '　·　' + c.note;
      main.appendChild(nm); main.appendChild(meta);
      row.appendChild(main);
      var b = document.createElement('button');
      b.className = 'btn btn-sm' + (have ? ' is-disabled' : '');
      b.textContent = have ? '已下载' : '下载';
      b.disabled = have;
      if (!have) {
        b.onclick = function () {
          b.disabled = true; b.textContent = '开始…';
          fetch('/local/download', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: c.id })
          }).then(function (r) { return r.json(); }).then(function (res) {
            if (!res.ok) { toast(res.error || '无法开始下载'); b.disabled = false; b.textContent = '下载'; return; }
            toast('开始下载 ' + c.label);
            mdPoll();
          }).catch(function (error) {
            b.disabled = false;
            b.textContent = '下载';
            toast('无法开始下载：' + error.message);
          });
        };
      }
      row.appendChild(b);
      cat.appendChild(row);
    });

    mdProgress(data.download || {});
  }

  function mdProgress(d) {
    var box = $('model-dl');
    if (!d.running && !d.error) { box.hidden = true; return; }
    box.hidden = false;
    $('model-dl-name').textContent = d.file || '';
    $('model-dl-mirror').textContent = d.mirror ? ('源：' + d.mirror + (d.fallbacks ? '（已切换 ' + d.fallbacks + ' 次）' : '')) : '';
    var pct = d.total ? Math.min(100, d.bytes / d.total * 100) : 0;
    $('model-dl-bar').style.width = pct.toFixed(1) + '%';
    $('model-dl-stat').textContent = d.error === '已取消' ? '已取消下载' : d.error ? ('失败：' + d.error)
      : (mdGb(d.bytes) + ' / ' + mdGb(d.total) + '　' + pct.toFixed(1) + '%　' + (d.speed ? d.speed.toFixed(1) + ' MB/s' : ''));
    $('model-dl-stop').hidden = !d.running;
  }

  function mdRefresh() {
    return VoiceTrackCore.api.json('/local/models').then(mdRender).catch(error => toast('读取模型列表失败：' + error.message));
  }

  function mdPoll() {
    if (mdTimer) clearInterval(mdTimer);
    mdTimer = setInterval(function () {
      fetch('/local/status').then(function (r) { return r.json(); }).then(function (s) {
        mdProgress(s.download || {});
        if (!(s.download || {}).running) {
          clearInterval(mdTimer); mdTimer = null;
          mdRefresh();
          if (s.download?.error === '已取消') return;
          if (s.download && s.download.error) toast('下载失败：' + s.download.error);
          else if (s.download && s.download.file) toast('下载完成，已切换');
        }
      }).catch(function () { });
    }, 1000);
  }

  function stopModelPoll() {
    clearInterval(mdTimer);
    mdTimer = null;
  }

  function bindModel() {
    $('synth-clear').onclick = () => cache('DELETE');
    $('synth-enable').onchange = event => cache('PATCH', { enabled: event.target.checked });
    $('model-open').onclick = function () {
      if (getSpeech().busy()) { toast('请先停止合成再切换模型。'); return; }
      VoiceTrackCore.modal.open($('model-modal'), stopModelPoll);
      mdRefresh().then(function () {
        VoiceTrackCore.api.json('/local/status').then(function (s) {
          if ($('model-modal').open && s.download?.running) mdPoll();
        }).catch(error => toast('读取下载状态失败：' + error.message));
      });
    };
    $('model-close').onclick = function () {
      VoiceTrackCore.modal.close($('model-modal'));
      if (mdTimer) { clearInterval(mdTimer); mdTimer = null; }
    };
    $('model-dl-stop').onclick = async function () {
      this.disabled = true;
      try {
        await cancelDownload();
        stopModelPoll();
        toast('已取消下载');
        await mdRefresh();
      } catch (error) { toast('取消下载失败：' + error.message); }
      finally { this.disabled = false; }
    };
    var devSel = $('model-device');
    if (devSel) {
      devSel.onchange = function () {
        var device = devSel.value;
        devSel.disabled = true;
        fetch('/local/runtime-settings', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device: device })
        }).then(function (r) { return r.json(); }).then(function (res) {
          if (!res.ok) { toast('切换失败：' + (res.error || '未知错误')); mdRefresh(); return; }
          toast(res.restarted ? '推理设备已切换，服务重启中' : '推理设备设置已保存');
        }).catch(function (e) {
          toast('切换失败：' + e.message);
          mdRefresh();
        }).finally(function () { devSel.disabled = false; });
      };
    }
  }

  return { bindModel, renderBootActions, downloadFlow };
}
