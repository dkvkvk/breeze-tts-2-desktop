'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { directory } = require('../watch-folder');
const { readBody, json } = require('./http-utils');

function read(file) {
  if (!fs.existsSync(file)) return { device: 'auto' };
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 8192 || stat.nlink !== 1) throw Error('配置文件不可用。');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { device: cfg.device === 'cpu' ? 'cpu' : 'auto', ...(typeof cfg.exportDir === 'string' ? { exportDir: cfg.exportDir } : {}) };
}
function store(file, folder) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  const cfg = read(file);
  if (folder) cfg.exportDir = folder;
  else delete cfg.exportDir;
  try {
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { try { fs.unlinkSync(tmp); } catch {} }
}
function filename(name) {
  if (typeof name !== 'string' || name.length > 256 || /[<>:"/\\|?*\u0000-\u001f]/.test(name) ||
      !/^[^. ].*\.(wav|mp3|srt|ass|vtt|lrc|txt|edl|zip)$/iu.test(name) ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/i.test(name)) throw Error('文件名或格式无效。');
  return name;
}
async function save(folder, reserved, name, bytes) {
  const target = directory(folder, reserved);
  filename(name);
  if (!bytes.length) throw Error('不能保存空文件。');
  const ext = path.extname(name);
  for (let i = 0; i < 100; i++) {
    const leaf = i ? name.slice(0, -ext.length) + ' (' + i + ')' + ext : name;
    const file = path.join(target, leaf);
    let handle;
    try {
      handle = await fs.promises.open(file, 'wx', 0o600);
      await handle.writeFile(bytes);
      return leaf;
    } catch (error) {
      if (!handle && error.code === 'EEXIST') continue;
      throw Error('无法写入，请检查磁盘与目录权限。');
    } finally { await handle?.close(); }
  }
  throw Error('重名文件过多，请换个名称。');
}
function createQuickExport({ backend, hooks, installDir }) {
  let writing = false;
  return async (req, res, url) => {
    const paths = backend?.getPaths?.();
    if (!paths?.dataRoot) return json(res, { error: '本机目录不可用。' }, 503);
    const file = path.join(paths.dataRoot, 'runtime-settings.json');
    const reserved = [paths.dataRoot, paths.runtime, installDir].filter(Boolean);
    const status = () => json(res, { folder: read(file).exportDir || '' });
    try {
      if (url.pathname === '/local/export') {
        if (req.method === 'GET') return status();
        if (req.method === 'DELETE') { store(file, ''); return status(); }
        if (req.method === 'POST' && hooks?.pickExportFolder) {
          const picked = await hooks.pickExportFolder();
          if (picked) store(file, directory(picked, reserved));
          return status();
        }
      } else if (req.method === 'POST') {
        if (writing) return json(res, { error: '请等待上一份文件写完。' }, 409);
        const folder = read(file).exportDir;
        if (!folder) throw Error('请在帮助中设置导出目录。');
        const name = filename(url.searchParams.get('name'));
        writing = true;
        try {
          const bytes = await readBody(req, 160 * 1048576);
          if (read(file).exportDir !== folder) throw Error('目录已变更，请重试。');
          return json(res, { name: await save(folder, reserved, name, bytes) }, 201);
        } finally { writing = false; }
      }
      return json(res, { error: '请求方式无效。' }, 405);
    } catch (err) { return json(res, { error: err.message }, err.status || 400); }
  };
}
module.exports = { createQuickExport, directory, filename, save };
