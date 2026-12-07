'use strict';
/* 扫描 ../plugins/<id>/plugin.json，为每个插件文件计算 SHA-256 并生成 plugins/registry.json */
const fs = require('node:fs');
const path = require('node:path');
const { validateManifest, sha256 } = require('./plugins');

const pluginsRoot = path.resolve(__dirname, '..', 'plugins');
const outFile = path.join(pluginsRoot, 'registry.json');

function walkFiles(dir, baseDir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, baseDir));
    else if (entry.isFile()) out.push(path.relative(baseDir, full).replace(/\\/g, '/'));
  }
  return out.sort();
}

function buildRegistry() {
  const plugins = [];
  for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = path.join(pluginsRoot, entry.name);
    const manifestPath = path.join(dir, 'plugin.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = validateManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
    if (manifest.id !== entry.name) {
      throw new Error('插件目录名与 plugin.json id 不一致：' + entry.name + ' !== ' + manifest.id);
    }
    const files = walkFiles(dir, dir).map(rel => {
      const buf = fs.readFileSync(path.join(dir, rel));
      return { path: rel, bytes: buf.length, sha256: sha256(buf) };
    });
    plugins.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      category: manifest.category,
      author: manifest.author,
      tabTitle: manifest.tabTitle,
      tabDesc: manifest.tabDesc,
      description: manifest.description,
      entry: manifest.entry,
      files
    });
  }
  plugins.sort((a, b) => a.id.localeCompare(b.id));
  const payload = {
    schemaVersion: 1,
    repository: 'dkvkvk/breeze-tts-2-desktop',
    plugins
  };
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log('Generated ' + outFile + ' (' + plugins.length + ' plugins)');
}

buildRegistry();
