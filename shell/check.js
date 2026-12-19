'use strict';
/* 静态质量与打包完整性校验：语法检查 + 打包文件遗漏检查 + 导出引用检查 + 前端 DOM ID 检查 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const shellDir = __dirname;
const uiDir = path.resolve(shellDir, '..', 'src', 'ui');
const pkg = require('./package.json');
const backend = require('./backend');

const errors = [];
const fail = msg => errors.push(msg);
const lock = require('./package-lock.json');
if (!pkg.version || lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version) {
  fail('宿主版本不一致，请同步 package.json 与 package-lock.json 的两处版本号');
}
const releaseTag = process.env.GITHUB_REF;
if (process.env.GITHUB_ACTIONS === 'true' && releaseTag?.startsWith('refs/tags/v') &&
    releaseTag !== 'refs/tags/v' + pkg.version) {
  fail('发布标签与安装包版本不一致: ' + releaseTag + ' / ' + pkg.version);
}

const repo = path.dirname(shellDir);
const pluginsDir = path.join(repo, 'plugins');
const buildFiles = pkg.build.files;
for (const entry of ['wsola.js',
  'routes/quick-export.js',
  'routes/video-shorten.js',
  'audio/effects.js',
  'audio/dsp.js', 'audio/subtitles.js', 'audio/pcm.js', 'audio/encoders.js', 'audio/master.js', 'selftest/screenshots.js', 'selftest/studio-checks.js', 'selftest/plugin-checks.js', 'selftest/index.js', 'synth-cache.js', 'hardware.js',
  'backup.js', 'backup-project.js', 'routes/backup.js', 'ui/backup-ui.js', 'book-splitter.js', 'book-album.js', 'routes/voices.js', 'ui/microphone.js', 'ui/mic-worklet.js',
  'watch-folder.js', 'routes/watch.js', 'ui/watch-ui.js',
  'ui/dropzone.js', 'ui/tasks.js', 'routes/documents.js', 'routes/notifications.js']) {
  if (!buildFiles.includes(entry)) fail('缺少独立模块登记: ' + entry);
}
const resources = new Map(pkg.build.extraResources.map(entry => [entry.to, new Set(entry.filter)]));
for (const name of ['voicetrack-mcp.cjs', 'voicetrack-cli.cjs']) {
  if (!resources.get('agent')?.has(name)) fail('独立工具未打包: agent/' + name);
}
for (const file of ['cli.cjs', 'build-cli.js']) {
  if (!fs.existsSync(path.join(shellDir, file))) fail('CLI 构建文件缺失: ' + file);
}
for (const task of ['test', 'dist']) {
  if (!pkg.scripts[task]?.includes('npm run build:cli')) fail('缺少 CLI 构建步骤: ' + task);
}
for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
  if (entry.isDirectory() && fs.existsSync(path.join(pluginsDir, entry.name, 'plugin.json')) &&
      !resources.get('bundled-plugins')?.has(entry.name + '/**/*')) fail('离线插件遗漏: ' + entry.name);
}
const skip = new Set(['node_modules', 'runtime', 'ui', 'agent', 'assets', 'presets', '.git']);

function walk(root, exclude = new Set()) {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap(item => {
    if (item.name.startsWith('.') || exclude.has(item.name)) return [];
    const name = path.join(root, item.name);
    if (item.isDirectory()) return walk(name, exclude);
    return item.isFile() ? [name] : [];
  });
}

const relative = (base, file) => path.relative(base, file).split(path.sep).join('/');
const isScript = file => /\.(?:js|cjs|mjs)$/.test(file);
const isPackaged = name => buildFiles.some(pattern => path.matchesGlob(name, pattern));
const shellScripts = walk(shellDir, skip).filter(isScript);
const uiFiles = walk(uiDir);
const plugins = walk(pluginsDir);
const jsFiles = [...shellScripts, ...uiFiles.filter(isScript), ...plugins.filter(isScript)];
for (const file of jsFiles) {
  try { execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }); }
  catch (error) { fail('语法错误: ' + relative(repo, file) + '\n' + String(error.stderr || error.message)); }
}

for (const file of shellScripts) {
  const rel = relative(shellDir, file);
  if (!isPackaged(rel)) continue;
  const source = fs.readFileSync(file, 'utf8');
  for (const match of source.matchAll(/require(?:\.resolve)?\(['"](\.\.?\/[^'"]+)['"]\)/g)) {
    let dependency;
    try { dependency = require.resolve(path.resolve(path.dirname(file), match[1])); }
    catch { fail('模块缺失: ' + rel + ' → ' + match[1]); continue; }
    const target = relative(shellDir, dependency);
    if (target !== 'package.json' && !isPackaged(target)) fail('打包遗漏: ' + rel + ' → ' + target);
  }
  if (/^(?:main\.js|selftest\.js|server\.js|routes\/)/.test(rel)) {
    for (const ref of source.matchAll(/\bbackend\.([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
      if (!Object.hasOwn(backend, ref[1])) fail('后端导出缺失: ' + rel + ' → ' + ref[1]);
    }
  }
}

const html = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8');
const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
for (const file of plugins.filter(name => name.endsWith('.html'))) {
  for (const match of fs.readFileSync(file, 'utf8').matchAll(/\bid="([^"]+)"/g)) ids.add(match[1]);
}
for (const match of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) {
  if (!fs.existsSync(path.join(uiDir, match[1]))) fail('UI 脚本缺失: ' + match[1]);
}
for (const name of buildFiles.filter(name => name.endsWith('.js') && !name.includes('*'))) {
  const file = name.startsWith('ui/') ? path.join(uiDir, name.slice(3)) : path.join(shellDir, name);
  if (!fs.existsSync(file)) fail('打包清单引用了不存在的文件: ' + name);
}
for (const file of uiFiles) {
  const rel = relative(uiDir, file);
  if (!isPackaged('ui/' + rel)) fail('UI 资源未打包: ' + rel);
  if (!isScript(file)) continue;
  const source = fs.readFileSync(file, 'utf8');
  for (const m of source.matchAll(/\$\(['"]([a-z0-9-]+)['"]\)/g)) {
    if (!ids.has(m[1])) fail('DOM ID 缺失: ' + rel + ' → #' + m[1]);
  }
  if (rel.startsWith('chapter-')) {
    for (const m of source.matchAll(/\bview\(['"]([a-z0-9-]+)['"]\)/g)) {
      if (!ids.has('chapter-' + m[1])) fail('DOM ID 缺失: ' + rel + ' → #chapter-' + m[1]);
    }
  }
}
for (const file of plugins) {
  if (/\.(?:js|json|css|html)$/.test(file) && fs.readFileSync(file).includes(13)) fail('插件须使用 LF: ' + relative(repo, file));
}
for (const file of [...uiFiles, ...plugins].filter(isScript)) {
  if (/(?:^|[^\w.$'"])(?:window\s*\.\s*)?(?:alert|confirm|prompt)\s*\(/m.test(fs.readFileSync(file, 'utf8'))) {
    fail('渲染进程使用了阻塞式弹窗: ' + relative(repo, file));
  }
}

if (errors.length) {
  console.error('静态检查失败：\n' + errors.map(e => ' - ' + e).join('\n'));
  process.exit(1);
}
console.log('CHECK PASS | v' + pkg.version + ' | ' + jsFiles.length + ' files syntax ok | build.files, backend exports, and DOM IDs verified');
