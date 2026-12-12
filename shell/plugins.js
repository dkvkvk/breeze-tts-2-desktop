'use strict';
/* 模块化插件管理器：GitHub 在线目录 + SHA-256 校验安装 + 本地启停/卸载 + 后端路由热挂载 */
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const SAFE_REL_RE = /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;

const REGISTRY_BASES = [
  { name: 'GitHub', base: 'https://raw.githubusercontent.com/dkvkvk/breeze-tts-2-desktop/main/plugins/' },
  { name: 'jsDelivr', base: 'https://cdn.jsdelivr.net/gh/dkvkvk/breeze-tts-2-desktop@main/plugins/' }
];

const BUILTIN_MODULES = [
  { id: 'chapter', name: '整篇配音（章节 + 长文）', group: '配音创作', description: '多角色正文批注、剧组表批量排队，以及单音色长文断点续跑。' },
  { id: 'outputs', name: '成品库', group: '素材成品', description: '自动永久保存所有页面和插件生成的 WAV 音频与 SRT 字幕。' },
  { id: 'convert', name: '变声转换', group: '音频工具', description: '保留原录音节奏，将说话人替换为音色库中的目标音色。' }
];

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function atomicWrite(target, value) {
  const temp = target + '.' + randomUUID() + '.tmp';
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(temp, value);
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function safePluginFile(dir, rel) {
  if (typeof rel !== 'string' || !SAFE_REL_RE.test(rel) || rel.includes('..')) {
    throw new Error('插件文件路径不合法：' + rel);
  }
  const root = path.resolve(dir);
  const full = path.resolve(root, rel);
  const check = path.relative(root, full);
  if (check.startsWith('..') || path.isAbsolute(check)) {
    throw new Error('插件文件路径越界：' + rel);
  }
  return full;
}

function validateManifest(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('插件清单格式无效');
  if (typeof raw.id !== 'string' || !PLUGIN_ID_RE.test(raw.id)) throw new Error('插件 ID 无效');
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 60) throw new Error('插件名称无效');
  if (typeof raw.version !== 'string' || !/^\d+\.\d+\.\d+/.test(raw.version)) throw new Error('插件版本号无效');
  const entry = raw.entry && typeof raw.entry === 'object' ? raw.entry : {};
  for (const key of ['html', 'js', 'css', 'server']) {
    if (entry[key] !== undefined && (typeof entry[key] !== 'string' || !SAFE_REL_RE.test(entry[key]) || entry[key].split('/').some(s => s === '.' || s === '..'))) {
      throw new Error('插件入口文件无效：' + key);
    }
  }
  return {
    id: raw.id,
    name: raw.name.trim(),
    version: raw.version.trim(),
    description: typeof raw.description === 'string' ? raw.description.trim().slice(0, 300) : '',
    category: typeof raw.category === 'string' ? raw.category.trim().slice(0, 32) : '扩展插件',
    author: typeof raw.author === 'string' ? raw.author.trim().slice(0, 60) : '社区',
    tabTitle: typeof raw.tabTitle === 'string' && raw.tabTitle.trim() ? raw.tabTitle.trim().slice(0, 24) : raw.name.trim().slice(0, 24),
    tabDesc: typeof raw.tabDesc === 'string' ? raw.tabDesc.trim().slice(0, 120) : (raw.description || '').slice(0, 120),
    entry
  };
}

function defaultFetcher() {
  if (process.versions && process.versions.electron) {
    try {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return (...args) => net.fetch(...args);
    } catch { /* Running outside Electron. */ }
  }
  return fetch;
}

function createPluginManager({ dataRoot, repoPluginsDir, registryBases = REGISTRY_BASES, fetcher = defaultFetcher() }) {
  const pluginsDir = path.join(dataRoot, 'plugins');
  const stateFile = path.join(pluginsDir, 'state.json');
  fs.mkdirSync(pluginsDir, { recursive: true });

  const handlers = new Map();
  let catalogCache = null;

  function readState() {
    try {
      const data = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      return {
        disabledPlugins: Array.isArray(data.disabledPlugins) ? data.disabledPlugins : [],
        disabledModules: Array.isArray(data.disabledModules) ? data.disabledModules : []
      };
    } catch (e) {
      return { disabledPlugins: [], disabledModules: [] };
    }
  }

  function writeState(next) {
    atomicWrite(stateFile, JSON.stringify(next, null, 2) + '\n');
  }

  function listInstalled() {
    const st = readState();
    const disabled = new Set(st.disabledPlugins);
    const items = [];
    let entries = [];
    try { entries = fs.readdirSync(pluginsDir, { withFileTypes: true }); } catch { return []; }
    for (const entry of entries) {
      if (!entry.isDirectory() || !PLUGIN_ID_RE.test(entry.name)) continue;
      const dir = path.join(pluginsDir, entry.name);
      const manifestPath = path.join(dir, 'plugin.json');
      try {
        const manifest = validateManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
        if (manifest.id !== entry.name) continue;
        items.push({
          ...manifest,
          enabled: !disabled.has(manifest.id),
          dir
        });
      } catch { /* Skip corrupted plugin directories safely. */ }
    }
    return items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  function listModules() {
    const st = readState();
    const disabled = new Set(st.disabledModules);
    return BUILTIN_MODULES.map(m => ({ ...m, enabled: !disabled.has(m.id) }));
  }

  function setModuleEnabled(id, enabled) {
    if (!BUILTIN_MODULES.some(m => m.id === id)) throw new Error('未知的内置模块：' + id);
    const st = readState();
    const set = new Set(st.disabledModules);
    if (enabled) set.delete(id);
    else set.add(id);
    st.disabledModules = [...set];
    writeState(st);
    return listModules();
  }

  function setPluginEnabled(id, enabled) {
    if (!PLUGIN_ID_RE.test(id)) throw new Error('无效的插件 ID');
    const dir = path.join(pluginsDir, id);
    if (!fs.existsSync(path.join(dir, 'plugin.json'))) throw new Error('插件未安装：' + id);
    const st = readState();
    const set = new Set(st.disabledPlugins);
    if (enabled) set.delete(id);
    else {
      set.add(id);
      unloadBackend(id);
    }
    st.disabledPlugins = [...set];
    writeState(st);
    return listInstalled();
  }

  function unloadBackend(id) {
    const loaded = handlers.get(id);
    if (loaded) {
      try { if (typeof loaded.dispose === 'function') loaded.dispose(); } catch { }
      handlers.delete(id);
    }
    const dir = path.resolve(pluginsDir, id);
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(dir + path.sep) || key === dir) delete require.cache[key];
    }
  }

  function getBackendHandler(id, ctx) {
    const plugin = listInstalled().find(p => p.id === id);
    if (!plugin || !plugin.enabled || !plugin.entry.server) return null;
    if (handlers.has(id)) return handlers.get(id);
    const serverFile = safePluginFile(plugin.dir, plugin.entry.server);
    if (!fs.existsSync(serverFile)) return null;
    const mod = require(serverFile);
    const instance = typeof mod === 'function' ? mod(ctx) : mod;
    handlers.set(id, instance);
    return instance;
  }

  async function fetchFromSources(relPath) {
    let lastErr;
    for (const src of registryBases) {
      try {
        const res = await fetcher(src.base + relPath, {
          headers: { 'User-Agent': 'VoiceTrackStudio-PluginManager/1.0' },
          signal: AbortSignal.timeout(12000)
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const buf = Buffer.from(await res.arrayBuffer());
        return { buf, source: src.name };
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('无法从 GitHub 插件源下载 ' + relPath);
  }

  function localCatalog() {
    if (!repoPluginsDir) return [];
    try {
      const registry = JSON.parse(fs.readFileSync(path.join(repoPluginsDir, 'registry.json'), 'utf8'));
      if (!Array.isArray(registry?.plugins)) return [];
      return registry.plugins.filter(item => PLUGIN_ID_RE.test(item?.id) && Array.isArray(item.files) && item.files.length &&
        item.files.every(spec => fs.existsSync(safePluginFile(path.join(repoPluginsDir, item.id), spec.path))))
        .map(item => ({ ...item, bundled: true }));
    } catch { return []; }
  }

  function atLeast(left, right) {
    const a = left.split('.').map(Number);
    const b = String(right || '').split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      const difference = (a[i] || 0) - (b[i] || 0);
      if (difference) return difference > 0;
    }
    return true;
  }

  async function fetchCatalog({ force = false, preferLocal = false } = {}) {
    if (!force && catalogCache && Date.now() - catalogCache.fetchedAt < 5 * 60 * 1000) {
      return catalogCache;
    }
    const bundled = localCatalog();
    if (preferLocal && bundled.length && !force) {
      return { plugins: bundled, source: '本地内置索引', error: '' };
    }
    try {
      const { buf, source } = await fetchFromSources('registry.json');
      const data = JSON.parse(buf.toString('utf8'));
      if (!Array.isArray(data?.plugins)) throw new Error('插件索引格式无效');
      const catalog = new Map(data.plugins.filter(item => item && PLUGIN_ID_RE.test(item.id))
        .map(item => [item.id, { ...item, bundled: false }]));
      for (const candidate of bundled) {
        const remote = catalog.get(candidate.id);
        if (!remote || atLeast(candidate.version, remote.version)) catalog.set(candidate.id, candidate);
      }
      catalogCache = { plugins: [...catalog.values()], source, fetchedAt: Date.now(), error: '' };
      return catalogCache;
    } catch (e) {
      if (bundled.length) {
        catalogCache = { plugins: bundled, source: '本地内置索引', fetchedAt: Date.now(), error: '' };
        return catalogCache;
      }
      return { plugins: [], source: '', fetchedAt: Date.now(), error: (e && e.message) || String(e) };
    }
  }

  async function install(id) {
    if (!PLUGIN_ID_RE.test(id)) throw new Error('无效的插件 ID');
    const catalog = await fetchCatalog({ preferLocal: localCatalog().some(plugin => plugin.id === id) });
    const item = catalog.plugins.find(p => p.id === id);
    if (!item || !Array.isArray(item.files) || !item.files.length || item.files.length > 100) {
      throw new Error('插件市场中找不到该插件：' + id);
    }
    if (item.files.some(spec => typeof spec?.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(spec.sha256))) {
      throw new Error('插件索引缺少有效的 SHA-256 校验值。');
    }

    const tempDir = path.join(pluginsDir, '.' + id + '-' + randomUUID() + '.tmp');
    const targetDir = path.join(pluginsDir, id);
    fs.mkdirSync(tempDir, { recursive: true });
    try {
      for (const fileSpec of item.files) {
        const rel = fileSpec.path;
        const dest = safePluginFile(tempDir, rel);
        let buf;
        const localSource = item.bundled && repoPluginsDir
          ? safePluginFile(path.join(repoPluginsDir, id), rel)
          : null;
        if (localSource && fs.existsSync(localSource)) {
          buf = fs.readFileSync(localSource);
        } else {
          buf = (await fetchFromSources(id + '/' + rel)).buf;
        }
        const actual = sha256(buf);
        if (actual !== fileSpec.sha256.toLowerCase()) {
          throw new Error('校验失败（SHA-256 不匹配）：' + rel);
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buf);
      }

      const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(tempDir, 'plugin.json'), 'utf8')));
      if (manifest.id !== id) throw new Error('插件清单 ID 与目录不符');

      unloadBackend(id);
      // Preserve legacy config.json stored inside older plugin code folders across upgrades
      let preservedConfig = null;
      const legacyConfigPath = path.join(targetDir, 'config.json');
      if (fs.existsSync(legacyConfigPath) && !fs.existsSync(path.join(tempDir, 'config.json'))) {
        try { preservedConfig = fs.readFileSync(legacyConfigPath); } catch { /* Ignore. */ }
      }
      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.renameSync(tempDir, targetDir);
      if (preservedConfig) {
        try { fs.writeFileSync(path.join(targetDir, 'config.json'), preservedConfig, { mode: 0o600 }); } catch { /* Ignore. */ }
      }

      // Ensure newly installed plugin is enabled
      const st = readState();
      st.disabledPlugins = st.disabledPlugins.filter(x => x !== id);
      writeState(st);
      return { ok: true, plugin: { ...manifest, enabled: true } };
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  function uninstall(id) {
    if (!PLUGIN_ID_RE.test(id)) throw new Error('无效的插件 ID');
    const targetDir = path.join(pluginsDir, id);
    if (!fs.existsSync(targetDir)) throw new Error('插件未安装：' + id);
    unloadBackend(id);
    fs.rmSync(targetDir, { recursive: true, force: true });
    const st = readState();
    st.disabledPlugins = st.disabledPlugins.filter(x => x !== id);
    writeState(st);
    return { ok: true, id };
  }

  function resolveStaticFile(id, relPath) {
    if (!PLUGIN_ID_RE.test(id)) return null;
    const plugin = listInstalled().find(p => p.id === id);
    if (!plugin || !plugin.enabled) return null;
    const publicEntries = [plugin.entry.html, plugin.entry.js, plugin.entry.css];
    if (!publicEntries.includes(relPath) &&
        !/^assets\/.*\.(?:js|css|png|jpe?g|webp|svg|ico|woff2?)$/i.test(relPath)) return null;
    try {
      const full = safePluginFile(plugin.dir, relPath);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
      const target = fs.realpathSync(full);
      const relative = path.relative(fs.realpathSync(plugin.dir), target);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
      return full;
    } catch { return null; }
  }

  return {
    pluginsDir,
    BUILTIN_MODULES,
    listInstalled,
    listModules,
    setModuleEnabled,
    setPluginEnabled,
    fetchCatalog,
    install,
    uninstall,
    getBackendHandler,
    resolveStaticFile
  };
}

module.exports = { createPluginManager, validateManifest, sha256, BUILTIN_MODULES, REGISTRY_BASES };
