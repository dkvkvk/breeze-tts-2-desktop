'use strict';
/* 插件运行时与「插件中心」界面：支持 GitHub 按需下载安装、热挂载标签页与内置模块精简开关 */
(function (global) {
  const registeredInits = new Map();
  const mountedPlugins = new Map();
  let lastData = { installed: [], catalog: [], modules: [], source: '', catalogError: '' };
  let bgCheckScheduled = false;

  function compareVer(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split('.').map(Number);
    const pb = String(b || '').replace(/^v/i, '').split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      const da = Number.isFinite(pa[i]) ? pa[i] : 0;
      const db = Number.isFinite(pb[i]) ? pb[i] : 0;
      if (da !== db) return da > db ? 1 : -1;
    }
    return 0;
  }

  function findUpdatable(installed, catalog) {
    const catMap = new Map((catalog || []).map(p => [p.id, p]));
    const out = [];
    for (const local of installed || []) {
      const remote = catMap.get(local.id);
      if (remote && remote.version && compareVer(remote.version, local.version) > 0) {
        out.push({ local, remote });
      }
    }
    return out;
  }

  function updatePluginBadges(installed, catalog) {
    const updatable = findUpdatable(installed, catalog);
    const ids = new Set(updatable.map(x => x.local.id));
    const openBtn = $('plugins-open');
    if (openBtn) {
      if (updatable.length > 0) {
        openBtn.textContent = '插件 · ' + updatable.length + ' 更新';
        openBtn.classList.add('has-update');
        openBtn.title = '有 ' + updatable.length + ' 个插件可升级：' + updatable.map(x => x.local.name + ' v' + x.remote.version).join('、');
      } else {
        openBtn.textContent = '插件';
        openBtn.classList.remove('has-update');
        openBtn.title = '按需下载和启停功能插件';
      }
    }
    const upAll = $('pl-upgrade-all');
    if (upAll) {
      upAll.hidden = updatable.length === 0;
      upAll.textContent = '全部升级 (' + updatable.length + ')';
    }
    for (const [id, entry] of mountedPlugins.entries()) {
      entry.navBtn.classList.toggle('has-plugin-update', ids.has(id));
      const upgrade = entry.panel.querySelector('[data-plugin-upgrade]');
      if (upgrade) upgrade.hidden = !ids.has(id);
      entry.navBtn.title = ids.has(id) ? '有新版本可升级，点击右上角「插件」更新' : '';
    }
    return updatable;
  }

  function register(id, initFn) {
    registeredInits.set(id, initFn);
  }

  function pluginApiFor(plugin) {
    return {
      id: plugin.id,
      version: plugin.version,
      core: VoiceTrackCore,
      apiBase: '/plugins/' + plugin.id + '/api',
      speechUrl: '/api/speech',
      toast: toast,
      switchTab: switchTab,
      getVoices: () => (state.voices || []).filter(v => v.saved),
      loadVoices: loadVoices,
      keepReference: voicesUI.keepReference,
      buildSpeechForm: QuickSpeech.buildSpeechForm,
      measureAudio: (blob, signal) => VoiceTrackCore.api.json('/local/master/measure', {
        method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: blob, signal
      }),
      saveDesignPreset: async ({ name, instruction, cfgScale, temperature, seed }) => {
        const result = await VoiceTrackCore.api.json('/local/design-presets', {
          method: 'POST', json: { name, instruction, cfgScale, temperature, seed }
        });
        VoiceTrackCore.bus.emit('design:presets-changed', { name });
        return result;
      },
      openQuickDesign: async ({ text, instruction = '', voiceId = '', cfgScale = 1, temperature = 0, seed = 42 }) => {
        const prefix = voiceId ? 'r-' : 'd-';
        const script = $(prefix + 'text');
        const description = $(prefix + 'inst');
        if (voiceId && !Array.from($('r-voice').options).some(option => option.value === voiceId)) {
          throw new Error('原音色不可用，请先检查音色库。');
        }
        if (((script.value.trim() && script.value !== text) ||
            (description.value.trim() && description.value !== instruction)) &&
            !await VoiceTrackCore.confirmDialog({ title: '替换快速配音草稿？',
              message: '将载入这张试音卡的台词、描述和生成参数。', confirmText: '载入试音' })) return false;
        script.value = text;
        description.value = instruction;
        if (voiceId) $('r-voice').value = voiceId;
        $(prefix + 'cfg').value = cfgScale;
        $(prefix + 'temp').value = temperature;
        $(prefix + 'seed').value = seed;
        script.dispatchEvent(new Event('input', { bubbles: true }));
        description.dispatchEvent(new Event('input', { bubbles: true }));
        switchTab(voiceId ? 'direct' : 'design');
        script.focus();
        return true;
      },
      downloadBlob: downloadBlob,
      saveOutput: (payload) => window.VoiceTrackOutputs ? VoiceTrackOutputs.save(payload) : Promise.resolve(null),
      keepOutput: (payload, reason) => window.VoiceTrackPending.keep(payload, reason),
      longform: BreezeLongform,
      chapter: VoiceTrackChapter,
      audio: BreezeAudio,
      master: window.VoiceTrackMaster,
      sendToLongform: async (text) => {
        const el = $('b-text');
        if (el) {
          if (el.value.trim() && el.value !== text && !await VoiceTrackCore.confirmDialog({
            title: '替换长文稿件？', message: '整篇配音 → 单音色长文里已有文稿，继续将替换原文。', confirmText: '替换文稿'
          })) return;
          el.value = text;
          el.dispatchEvent(new Event('input'));
          switchTab('longform');
          toast('已将处理后的文本发送到「整篇配音 → 单音色长文」。');
        }
      },
      sendToChapter: async (text, title) => {
        const src = $('chapter-source');
        const t = $('chapter-title');
        if (src) {
          if (src.value.trim() && src.value !== text && !await VoiceTrackCore.confirmDialog({
            title: '替换章节稿件？', message: '整篇配音 → 多角色章节里已有文稿，继续将替换原文。', confirmText: '替换文稿'
          })) return;
          if (!$('chapter-review').hidden) $('chapter-edit-source').click();
          src.value = text;
          if (t && title) t.value = title;
          src.dispatchEvent(new Event('input'));
          switchTab('chapter');
          toast('已将文本发送到「整篇配音 → 多角色章节」，点击「识别对白并标注」即可开始。');
        }
      }
    };
  }

  function applyModuleVisibility(modules) {
    const disabled = new Set((modules || []).filter(m => !m.enabled).map(m => m.id));
    for (const btn of document.querySelectorAll('.nav-group .nav-item[data-tab]')) {
      btn.hidden = disabled.has(btn.dataset.tab);
    }
    for (const group of document.querySelectorAll('.nav-group')) {
      const visibleItems = group.querySelectorAll('.nav-item:not([hidden])');
      group.hidden = visibleItems.length === 0;
    }
    const activeBtn = document.querySelector('.nav-item.is-on');
    if (activeBtn && activeBtn.hidden) switchTab('design');
  }

  function unmountPlugin(id) {
    const entry = mountedPlugins.get(id);
    if (!entry) return;
    entry.lifecycle?.dispose?.();
    const tabKey = 'plugin:' + id;
    if (entry.navBtn.classList.contains('is-on')) switchTab('design');
    entry.navBtn.remove();
    entry.panel.remove();
    if (entry.styleEl) entry.styleEl.remove();
    if (entry.scriptEl) entry.scriptEl.remove();
    registeredInits.delete(id);
    delete PAGES[tabKey];
    mountedPlugins.delete(id);
    const section = $('nav-plugins');
    if (section) section.hidden = mountedPlugins.size === 0;
  }

  async function mountPlugin(plugin) {
    if (mountedPlugins.has(plugin.id)) return;
    if (!plugin.enabled) return;
    const tabKey = 'plugin:' + plugin.id;
    const base = '/plugins/' + plugin.id + '/';

    let styleEl = null;
    if (plugin.entry?.css) {
      styleEl = document.createElement('link');
      styleEl.rel = 'stylesheet';
      styleEl.href = base + plugin.entry.css + '?v=' + encodeURIComponent(plugin.version);
      document.head.appendChild(styleEl);
    }

    const panel = document.createElement('section');
    panel.className = 'tab plugin-tab';
    panel.dataset.panel = tabKey;
    panel.hidden = true;
    if (plugin.entry?.html) {
      const res = await fetch(base + plugin.entry.html);
      if (!res.ok) throw new Error('无法读取插件页面（HTTP ' + res.status + '）');
      // Registered plugins supply static markup, never a script or navigation target here.
      const dom = new DOMParser().parseFromString(await res.text(), 'text/html');
      for (const node of dom.body.querySelectorAll('script,style,link,iframe,object,embed,base,meta,template,svg,math')) node.remove();
      for (const node of dom.body.querySelectorAll('*')) {
        for (const attr of [...node.attributes]) {
          if (/^(on|src|href|action|formaction|xlink:|is$)/i.test(attr.name)) node.removeAttribute(attr.name);
        }
      }
      panel.replaceChildren(...dom.body.childNodes);
    }
    const guide = VoiceTrackGuides.get(plugin.id);
    const { el } = VoiceTrackCore;
    if (guide) panel.prepend(el('div', { class: 'plugin-intro' },
      el('span', {}, guide.goal),
      el('button', { type: 'button', class: 'btn btn-sm', hidden: true,
        'data-plugin-upgrade': plugin.id, onclick: () => $('plugins-open').click() }, '有新版 · 去升级'),
      el('button', { type: 'button', class: 'btn btn-sm', onclick: () => VoiceTrackGuides.show(plugin.id) }, '使用指南')));
    document.querySelector('.main').appendChild(panel);

    const navBtn = document.createElement('button');
    navBtn.type = 'button';
    navBtn.className = 'nav-item';
    navBtn.dataset.tab = tabKey;
    navBtn.textContent = plugin.tabTitle || plugin.name;
    navBtn.disabled = true;
    navBtn.onclick = () => switchTab(tabKey);
    $('nav-plugins-items').appendChild(navBtn);
    $('nav-plugins').hidden = false;

    PAGES[tabKey] = [plugin.tabTitle || plugin.name, plugin.tabDesc || plugin.description || '已安装的扩展插件'];
    let scriptEl = null;
    mountedPlugins.set(plugin.id, { plugin, panel, navBtn, styleEl, scriptEl });

    if (plugin.entry?.js) {
      if (!registeredInits.has(plugin.id)) {
        await new Promise((resolve, reject) => {
          scriptEl = document.createElement('script');
          scriptEl.src = base + plugin.entry.js + '?v=' + encodeURIComponent(plugin.version) + '&t=' + Date.now();
          scriptEl.onload = resolve;
          scriptEl.onerror = () => reject(new Error('无法加载插件脚本'));
          document.body.appendChild(scriptEl);
          mountedPlugins.get(plugin.id).scriptEl = scriptEl;
        });
      }
      const initFn = registeredInits.get(plugin.id);
      if (typeof initFn !== 'function') throw new Error('插件脚本没有注册入口');
      const lifecycle = await initFn(panel, pluginApiFor(plugin));
      const entry = mountedPlugins.get(plugin.id);
      if (entry) entry.lifecycle = lifecycle;
      else lifecycle?.dispose?.();
    }
    panel.dataset.ready = 'true';
    navBtn.disabled = false;
  }

  function flush(id) {
    if (id) return mountedPlugins.get(id)?.lifecycle?.flush?.();
    return Promise.all([...mountedPlugins.values()].map(entry => entry.lifecycle?.flush?.()));
  }

  async function syncMounted(installed) {
    const enabledIds = new Set((installed || []).filter(p => p.enabled).map(p => p.id));
    for (const id of [...mountedPlugins.keys()]) {
      if (!enabledIds.has(id)) unmountPlugin(id);
    }
    for (const plugin of installed || []) {
      if (plugin.enabled) {
        try { await mountPlugin(plugin); }
        catch (e) {
          unmountPlugin(plugin.id);
          toast('插件「' + plugin.name + '」加载失败：' + e.message + '。请在插件中心升级或重新启用。', { type: 'error', duration: 6500 });
        }
      }
    }
  }

  function renderPluginModal(data) {
    lastData = data;
    const srcEl = $('pl-source');
    if (srcEl) {
      srcEl.textContent = data.source
        ? ('插件源：' + data.source + ' · 内置插件可离线安装，点「刷新目录」检查在线更新。')
        : (data.catalogError ? ('拉取在线目录失败：' + data.catalogError) : '点击「刷新目录」从 GitHub 获取插件列表');
    }

    const installedMap = new Map((data.installed || []).map(p => [p.id, p]));
    const catalogIds = new Set((data.catalog || []).map(p => p.id));
    const merged = [
      ...(data.catalog || []),
      ...(data.installed || []).filter(p => !catalogIds.has(p.id))
    ];

    const list = $('pl-catalog');
    list.replaceChildren();
    if (!merged.length) {
      const empty = document.createElement('div');
      empty.className = 'md-empty';
      empty.textContent = data.catalogError || '暂无可用插件。';
      list.appendChild(empty);
    }
    for (const item of merged) {
      const local = installedMap.get(item.id);
      const row = document.createElement('div');
      row.className = 'md-row' + (local && local.enabled ? ' is-on' : '');

      const main = document.createElement('div');
      main.className = 'md-row-main';
      const nm = document.createElement('div');
      nm.className = 'md-row-name';
      nm.textContent = item.name + '  v' + (local ? local.version : item.version);
      const meta = document.createElement('div');
      meta.className = 'md-row-meta';
      meta.textContent = (item.category || '扩展') + ' · ' + (item.description || '');
      main.append(nm, meta);

      const actions = document.createElement('div');
      actions.className = 'lib-actions';
      if (VoiceTrackGuides.get(item.id)) actions.append(VoiceTrackCore.el('button', {
        type: 'button', class: 'btn btn-sm btn-ghost', onclick: () => VoiceTrackGuides.show(item.id)
      }, '指南'));
      if (local) {
        if (item.version && local.version && compareVer(item.version, local.version) > 0) {
          const upBtn = document.createElement('button');
          upBtn.type = 'button';
          upBtn.className = 'btn btn-sm btn-primary';
          upBtn.textContent = '升级 v' + item.version;
          upBtn.onclick = async () => {
            upBtn.disabled = true;
            upBtn.textContent = '升级中…';
            try {
              await flush(item.id);
              const res = await fetch('/local/plugins/install', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: item.id })
              });
              const body = await res.json();
              if (!res.ok) throw new Error(body.error || '升级失败');
              unmountPlugin(item.id);
              await refreshPlugins(false);
              toast('已升级「' + item.name + '」至 v' + item.version);
            } catch (e) { toast('升级失败：' + e.message); upBtn.disabled = false; upBtn.textContent = '升级 v' + item.version; }
          };
          actions.appendChild(upBtn);
        }
        if (local.enabled) {
          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'btn btn-sm';
          openBtn.textContent = '打开';
          if (!mountedPlugins.get(local.id)?.panel.dataset.ready) {
            openBtn.disabled = true;
            openBtn.textContent = '加载失败';
            meta.textContent = '无法加载。请升级插件，或停用后重新启用。';
          }
          openBtn.onclick = () => { VoiceTrackCore.modal.close($('plugin-modal')); switchTab('plugin:' + local.id); };
          actions.appendChild(openBtn);
        }
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'btn btn-sm btn-ghost';
        toggleBtn.textContent = local.enabled ? '停用' : '启用';
        toggleBtn.onclick = async () => {
          toggleBtn.disabled = true;
          try {
            await flush(local.id);
            const res = await fetch('/local/plugins/toggle', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ kind: 'plugin', id: local.id, enabled: !local.enabled })
            });
            const body = await res.json();
            if (!res.ok) throw new Error(body.error || '操作失败');
            await refreshPlugins(false);
            toast((local.enabled ? '已停用' : '已启用') + '「' + local.name + '」');
          } catch (e) { toast(e.message); toggleBtn.disabled = false; }
        };
        actions.appendChild(toggleBtn);

        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'btn btn-sm btn-ghost';
        rmBtn.textContent = '卸载';
        rmBtn.onclick = async () => {
          if (!await VoiceTrackCore.confirmDialog({ message: '卸载插件「' + local.name + '」？', danger: true })) return;
          rmBtn.disabled = true;
          try {
            await flush(local.id);
            const res = await fetch('/local/plugins/' + encodeURIComponent(local.id), { method: 'DELETE' });
            const body = await res.json();
            if (!res.ok) throw new Error(body.error || '卸载失败');
            await refreshPlugins(false);
            toast('已卸载「' + local.name + '」');
          } catch (e) { toast(e.message); rmBtn.disabled = false; }
        };
        actions.appendChild(rmBtn);
      } else {
        const instBtn = document.createElement('button');
        instBtn.type = 'button';
        instBtn.className = 'btn btn-sm btn-primary';
        instBtn.textContent = item.bundled ? '安装' : '下载安装';
        instBtn.onclick = async () => {
          instBtn.disabled = true;
          instBtn.textContent = '安装中…';
          try {
            const res = await fetch('/local/plugins/install', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: item.id })
            });
            const body = await res.json();
            if (!res.ok) throw new Error(body.error || '安装失败');
            await refreshPlugins(false);
            toast('已安装并启用「' + item.name + '」');
          } catch (e) {
            toast('安装失败：' + e.message);
            instBtn.disabled = false;
            instBtn.textContent = item.bundled ? '安装' : '下载安装';
          }
        };
        actions.appendChild(instBtn);
      }

      row.append(main, actions);
      list.appendChild(row);
    }

    // Built-in optional modules toggle list
    const modList = $('pl-modules');
    modList.replaceChildren();
    for (const mod of data.modules || []) {
      const row = document.createElement('div');
      row.className = 'md-row' + (mod.enabled ? ' is-on' : '');
      const main = document.createElement('div');
      main.className = 'md-row-main';
      const nm = document.createElement('div');
      nm.className = 'md-row-name';
      nm.textContent = mod.name;
      const meta = document.createElement('div');
      meta.className = 'md-row-meta';
      meta.textContent = mod.group + ' · ' + mod.description;
      main.append(nm, meta);

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'btn btn-sm' + (mod.enabled ? '' : ' btn-ghost');
      toggle.textContent = mod.enabled ? '已启用' : '已隐藏';
      toggle.onclick = async () => {
        toggle.disabled = true;
        try {
          const res = await fetch('/local/plugins/toggle', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'module', id: mod.id, enabled: !mod.enabled })
          });
          const body = await res.json();
          if (!res.ok) throw new Error(body.error || '切换失败');
          applyModuleVisibility(body.modules);
          renderPluginModal({ ...lastData, modules: body.modules });
        } catch (e) { toast(e.message); toggle.disabled = false; }
      };
      row.append(main, toggle);
      modList.appendChild(row);
    }
  }

  async function refreshPlugins(fetchRemote) {
    const query = fetchRemote ? '?refresh=1' : '?catalog=local';
    const res = await fetch('/local/plugins' + query);
    if (!res.ok) return;
    const data = await res.json();
    applyModuleVisibility(data.modules);
    await syncMounted(data.installed);
    renderPluginModal(data);
    updatePluginBadges(data.installed, data.catalog);
  }

  function schedulePluginUpdateCheck() {
    if (bgCheckScheduled) return;
    bgCheckScheduled = true;
    setTimeout(async () => {
      try {
        const res = await fetch('/local/plugins?refresh=1');
        if (!res.ok) return;
        const data = await res.json();
        lastData = data;
        const updatable = updatePluginBadges(data.installed, data.catalog);
        if (updatable.length > 0) {
          toast('发现 ' + updatable.length + ' 个插件有新版本（' + updatable.map(x => x.local.name).join('、') + '），点右上角「插件」可一键升级。', 5000);
        }
      } catch { /* Offline or network unavailable; ignore silently. */ }
    }, 4000);
  }

  async function bootPlugins() {
    try {
      const res = await fetch('/local/plugins?catalog=local');
      if (!res.ok) return;
      const data = await res.json();
      applyModuleVisibility(data.modules);
      await syncMounted(data.installed);
      lastData = data;
      updatePluginBadges(data.installed, data.catalog);
      schedulePluginUpdateCheck();
    } catch { /* Non-fatal if offline or mock server. */ }
  }

  function bindPluginCenter() {
    const modal = $('plugin-modal');
    if (!modal) return;
    $('plugins-open').onclick = () => {
      VoiceTrackCore.modal.open(modal);
      refreshPlugins(false).catch(() => {});
    };
    $('pl-close').onclick = () => { VoiceTrackCore.modal.close(modal); };
    $('pl-refresh').onclick = () => {
      $('pl-source').textContent = '正在刷新 GitHub 插件索引…';
      refreshPlugins(true).then(() => toast('插件目录已刷新')).catch(e => toast(e.message));
    };
    $('pl-upgrade-all').onclick = async () => {
      const updatable = findUpdatable(lastData.installed, lastData.catalog);
      if (!updatable.length) return;
      const btn = $('pl-upgrade-all');
      btn.disabled = true;
      btn.textContent = '正在升级…';
      let okCount = 0;
      try {
        for (const item of updatable) {
          await flush(item.local.id);
          const res = await fetch('/local/plugins/install', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: item.local.id })
          });
          if (res.ok) { unmountPlugin(item.local.id); okCount++; }
        }
        await refreshPlugins(false);
        toast('已全部升级完成（共 ' + okCount + ' 个插件）');
      } catch (e) { toast('升级失败：' + e.message); }
      finally { btn.disabled = false; }
    };
    $('pl-mode-lite').onclick = async () => {
      for (const id of ['chapter', 'convert']) {
        await fetch('/local/plugins/toggle', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'module', id, enabled: false })
        });
      }
      await refreshPlugins(false);
      toast('已切换为「精简基础版」，仅保留快速配音、音色库与成品库。');
    };
    $('pl-mode-full').onclick = async () => {
      for (const id of ['chapter', 'outputs', 'convert']) {
        await fetch('/local/plugins/toggle', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'module', id, enabled: true })
        });
      }
      await refreshPlugins(false);
      toast('已开启全部内置工作台模块。');
    };
  }

  global.VoiceTrackPlugins = { register, bootPlugins, bindPluginCenter, refreshPlugins, flush };
})(window);
