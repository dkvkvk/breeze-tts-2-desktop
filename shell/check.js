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

// 1. Node syntax check on all shell, UI, and plugin JS files
const pluginsDir = path.resolve(shellDir, '..', 'plugins');
const pluginJsFiles = [];
if (fs.existsSync(pluginsDir)) {
  for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(pluginsDir, entry.name);
    for (const f of fs.readdirSync(dir).filter(name => /\.js$/.test(name))) {
      pluginJsFiles.push(path.join(dir, f));
    }
  }
}
const jsFiles = [
  ...fs.readdirSync(shellDir).filter(f => /\.(?:js|cjs)$/.test(f)).map(f => path.join(shellDir, f)),
  ...fs.readdirSync(path.join(shellDir, 'test')).filter(f => /\.js$/.test(f)).map(f => path.join(shellDir, 'test', f)),
  ...fs.readdirSync(uiDir).filter(f => /\.js$/.test(f)).map(f => path.join(uiDir, f)),
  ...pluginJsFiles
];

for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (e) {
    fail('语法错误: ' + path.relative(path.resolve(shellDir, '..'), file) + '\n' + String(e.stderr || e.message));
  }
}

// 2. Ensure every local require('./...') inside packaged shell files is included in package.json build.files
const packagedFiles = new Set((pkg.build && pkg.build.files) || []);
const entryShellFiles = [...packagedFiles].filter(f => f.endsWith('.js') && !f.includes('*') && fs.existsSync(path.join(shellDir, f)));
for (const rel of entryShellFiles) {
  const src = fs.readFileSync(path.join(shellDir, rel), 'utf8');
  for (const m of src.matchAll(/require\(['"]\.\/([^'"]+)['"]\)/g)) {
    const dep = m[1].endsWith('.js') || m[1].endsWith('.json') ? m[1] : m[1] + '.js';
    if (dep === 'package.json') continue;
    if (!packagedFiles.has(dep)) {
      fail('打包遗漏: ' + rel + ' 引用了 ./' + dep + '，但未加入 shell/package.json build.files');
    }
  }
}

// 3. Check backend.<PROP> references in main.js and server.js exist on backend exports
for (const rel of ['main.js', 'server.js']) {
  const src = fs.readFileSync(path.join(shellDir, rel), 'utf8');
  for (const m of src.matchAll(/\bbackend\.([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
    if (!Object.hasOwn(backend, m[1])) {
      fail('导出缺失: ' + rel + ' 引用了 backend.' + m[1] + '，但 shell/backend.js 未导出');
    }
  }
}

// 4. Verify UI element IDs referenced in src/ui/*.js exist in src/ui/index.html
const html = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8');
for (const match of html.matchAll(/<script src="([^"]+\.js)"/g)) {
  if (!fs.existsSync(path.join(uiDir, match[1])) ||
      !(packagedFiles.has('ui/' + match[1]) || packagedFiles.has('ui/**/*'))) {
    fail('UI 脚本缺失或未打包: ' + match[1]);
  }
}
for (const file of packagedFiles) {
  if (!file.endsWith('.js') || file.includes('*')) continue;
  const source = file.startsWith('ui/') ? path.join(uiDir, file.slice(3)) : path.join(shellDir, file);
  if (!fs.existsSync(source)) fail('打包清单引用了不存在的文件: ' + file);
}
const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
const dynamicIds = new Set(['side-restart']);
for (const file of fs.readdirSync(uiDir).filter(f => /\.js$/.test(f))) {
  const src = fs.readFileSync(path.join(uiDir, file), 'utf8');
  for (const m of src.matchAll(/\$\(['"]([a-z0-9-]+)['"]\)/g)) {
    if (!htmlIds.has(m[1]) && !dynamicIds.has(m[1])) {
      fail('DOM ID 缺失: src/ui/' + file + " 引用了 $('" + m[1] + "')，但 index.html 中未定义");
    }
  }
  if (file.startsWith('chapter-')) {
    for (const m of src.matchAll(/\bview\(['"]([a-z0-9-]+)['"]\)/g)) {
      const id = 'chapter-' + m[1];
      if (!htmlIds.has(id)) {
        fail('DOM ID 缺失: src/ui/' + file + ' 引用了 view(\'' + m[1] + '\')（#' + id + '），但 index.html 中未定义');
      }
    }
  }
}

if (errors.length) {
  console.error('静态检查失败：\n' + errors.map(e => ' - ' + e).join('\n'));
  process.exit(1);
}
console.log('CHECK PASS | ' + jsFiles.length + ' files syntax ok | build.files, backend exports, and DOM IDs verified');
