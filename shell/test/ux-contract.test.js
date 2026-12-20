'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { transformSync } = require('esbuild');
const { labelIconButton } = require('../../src/ui/core');

const repo = path.resolve(__dirname, '../..');
const uiDir = path.join(repo, 'src/ui');
const pluginDir = path.join(repo, 'plugins');
const read = file => fs.readFileSync(file, 'utf8');
const html = read(path.join(uiDir, 'index.html'));
const plugins = fs.readdirSync(pluginDir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(({ name }) => {
  const dir = path.join(pluginDir, name);
  return { dir, name, ...JSON.parse(read(path.join(dir, 'plugin.json'))) };
});
const relative = file => path.relative(repo, file).split(path.sep).join('/');
const list = (dir, ext) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(file => {
  const target = path.join(dir, file.name);
  return file.isDirectory() ? list(target, ext) : ext.test(file.name) ? [target] : [];
});
const views = [path.join(uiDir, 'index.html'), ...plugins.map(plugin => path.join(plugin.dir, plugin.entry.html))];
const renderers = [
  ...list(uiDir, /\.(?:cjs|mjs|js)$/),
  ...plugins.flatMap(plugin => [
    path.join(plugin.dir, plugin.entry.js),
    ...(fs.existsSync(path.join(plugin.dir, 'assets')) ? list(path.join(plugin.dir, 'assets'), /\.(?:cjs|mjs|js)$/) : [])
  ])
];

test('primary navigation has exactly the five workspaces with real target panels', () => {
  const island = html.match(/<nav\b[^>]*\bid="nav"[^>]*>([\s\S]*?)<\/nav>/u)?.[1];
  assert.ok(island, 'missing primary navigation');
  const primary = island.match(/<div class="nav-group">([\s\S]*?)<\/div>/u)?.[1];
  assert.ok(primary, 'missing main workspace group');
  const links = [...primary.matchAll(/<button\b[^>]*data-tab="([^"]+)"[^>]*>\s*([^<]+?)\s*<\/button>/gu)];
  assert.deepEqual(links.map(link => link.slice(1)), [
    ['design', '快速配音'], ['chapter', '整篇配音'], ['library', '音色库'],
    ['outputs', '成品库'], ['tools', '工具箱']
  ]);
  assert.match(island, /id="nav-plugins-items"[\s\S]*data-tab="convert"[^>]*>变声转换/u);
  for (const [, tab] of [...links, [null, 'convert']]) {
    assert.equal([...html.matchAll(new RegExp('data-panel="' + tab + '"', 'g'))].length, 1, tab);
  }
});

test('all six bundled plugins have offline guides with usable steps and palette shortcuts', () => {
  const guides = require('node:vm').runInNewContext(read(path.join(uiDir, 'plugin-guides.js')) + '\nVoiceTrackGuides;');
  assert.equal(plugins.length, 6);
  for (const plugin of plugins) {
    const guide = guides.get(plugin.id);
    assert.ok(guide?.title && guide.goal && guide.tip && guide.steps.length >= 4, plugin.id);
    const panel = read(path.join(plugin.dir, plugin.entry.html));
    for (const [anchor, title, desc] of guide.steps) {
      assert.ok(anchor && title && desc, plugin.id);
      if (['soundscape-mixer', 'video-dubbing-studio'].includes(plugin.id)) {
        assert.ok(anchor.split(', ').some(id => panel.includes('id="' + id.slice(1) + '"')), anchor);
      }
    }
  }
  const palette = read(path.join(uiDir, 'command-palette.js'));
  for (const title of ['场景混音台', '视频对轨配音', '自动化热文件夹']) assert.ok(palette.includes(title));
  assert.match(html, /id="watch-open"/);
});

test('renderer and plugin copy refer to current navigation entry names', () => {
  // Distinguish navigation references from archive source values kept for compatibility.
  const obsolete = /音色克隆|音色设计(?:页|入口)|表演指挥|[「『](?:音色设计|长文配音|章节配音)[」』]|(?:发送|送入|发往|转到|打开)(?:到|至)?(?:长文配音|章节配音)/u;
  for (const file of [...views, ...renderers]) assert.doesNotMatch(read(file), obsolete, relative(file));
  for (const { dir, description, tabTitle, tabDesc } of plugins) {
    assert.doesNotMatch([description, tabTitle, tabDesc].join('\n'), obsolete, relative(dir));
  }
});

const trap = '__VOICETRACK_BLOCKING_DIALOG_AUDIT__';
const definedGlobals = Object.fromEntries(
  ['', 'window.', 'globalThis.', 'self.', 'parent.', 'top.', 'document.defaultView.'].flatMap(prefix =>
    ['alert', 'confirm', 'prompt'].map(fn => [prefix + fn, trap]))
);
function referencesNativeDialog(source) {
  // esbuild resolves lexical scope and modern call syntax, unlike matching function
  // names in user-visible strings or mistaking a Core modal method for a global.
  return transformSync(source, { define: definedGlobals, loader: 'js' }).code.includes(trap);
}

test('only asynchronous app dialogs appear in renderer JavaScript and plugin panels', () => {
  assert.equal(referencesNativeDialog("window['confirm']('删除？')"), true);
  assert.equal(referencesNativeDialog("globalThis?.prompt?.('输入')"), true);
  assert.equal(referencesNativeDialog("const confirm = () => true; confirm(); VoiceTrackCore.modal.confirm();"), false);
  assert.equal(referencesNativeDialog("// alert('提示')\nconst description = 'window.confirm()';"), false);
  for (const file of renderers) assert.equal(referencesNativeDialog(read(file)), false, relative(file));
  for (const file of views) assert.doesNotMatch(read(file), /\bon(?:click|submit|load|error)\s*=/u, relative(file));
});

function contrast(hexA, hexB) {
  function relativeLuminance(hex) {
    const rgb = [1, 3, 5].map(start => Number.parseInt(hex.slice(start, start + 2), 16) / 255)
      .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  }
  const values = [relativeLuminance(hexA), relativeLuminance(hexB)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test('official plugins use shared theme colors and desktop palettes keep text readable in both themes', () => {
  const css = read(path.join(uiDir, 'style.css'));
  assert.match(css, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)[^{]*\{[^}]*\btransition(?:-duration)?\s*:/u);
  const source = [...css.matchAll(/:root(?:\[data-theme="dark"\])?\s*\{([^{}]*)\}/gu)].map(rule => rule[1]);
  assert.ok(source.length >= 2);
  for (const palette of source.slice(0, 2)) {
    const colors = Object.fromEntries([...palette.matchAll(/--([\w-]+)\s*:\s*(#[0-9a-f]{6})\b/giu)]
      .map(match => match.slice(1)));
    for (const [foreground, background] of [['fg', 'surface'], ['muted', 'surface'], ['accent-fg', 'accent']]) {
      assert.ok(colors[foreground] && colors[background], 'missing shared color token: ' + foreground + '/' + background);
      assert.ok(contrast(colors[foreground], colors[background]) >= 4.5, foreground + '/' + background);
    }
  }
  const literalColor = /(?:#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\s*\(|\b(?:black|white|red|blue|green|gray|grey)\b)/iu;
  for (const plugin of plugins) {
    const cssFile = path.join(plugin.dir, plugin.entry.css);
    const style = read(cssFile).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, value] of style.matchAll(/(?:[;{])\s*(?:--[\w-]+|(?:background|color|border|outline|stroke|fill|(?:text|box)-shadow)[\w-]*)\s*:\s*([^;{}]+)/gu)) {
      assert.doesNotMatch(value, literalColor, relative(cssFile) + ': ' + value);
    }
  }
});

test('icon-only HTML and dynamically relabeled buttons retain a title and accessible name', () => {
  let count = 0;
  for (const file of views) for (const [, attrs, body] of read(file).matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gu)) {
    if (!body.trim() && /\bhidden\b/u.test(attrs)) continue; // Content is provided at runtime before showing the control.
    const stripped = body.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/giu, '').replace(/<[^>]*>/g, '').trim();
    if (stripped && /[\p{L}\p{N}]/u.test(stripped)) continue;
    count++;
    assert.match(attrs, /\baria-label\s*=\s*["'][^"']+["']/u, relative(file) + attrs);
    assert.match(attrs, /\btitle\s*=\s*["'][^"']+["']/u, relative(file) + attrs);
  }
  assert.ok(count >= 2);
  const attrs = new Map();
  const button = { setAttribute: (name, value) => attrs.set(name, value) };
  assert.equal(labelIconButton(button, '播放'), button);
  labelIconButton(button, '暂停');
  assert.deepEqual(Object.fromEntries(attrs), { 'aria-label': '暂停', title: '暂停' });
});
