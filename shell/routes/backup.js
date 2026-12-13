'use strict';

const { MAX_BYTES, exportArchive, previewArchive, importArchive } = require('../backup');
const { attachment, json, readBody } = require('./http-utils');

module.exports = function createBackupRoutes({ backend, busy }) {
  let restoring = false;
  return async (req, res, url) => {
    const root = backend?.getPaths?.()?.dataRoot;
    if (!root) return json(res, { error: '工作室目录未就绪。' }, 503);
    const route = url.pathname;
    if (url.search) return json(res, { error: '备份接口不接受查询参数。' }, 400);
    if (route !== '/local/backup/export' && !/^\/local\/backup\/(?:preview|import)$/u.test(route)) {
      return json(res, { error: '未找到备份接口。' }, 404);
    }
    if (restoring) return json(res, { error: '正在处理另一个配置备份，请稍候。' }, 409);
    try {
      if (route === '/local/backup/export') {
        if (req.method !== 'GET') return json(res, { error: '请使用 GET 导出备份。' }, 405);
        const archive = exportArchive(root);
        res.writeHead(200, {
          'Content-Type': 'application/zip', 'Content-Length': archive.length, 'Cache-Control': 'no-store',
          'Content-Disposition': attachment('VoiceTrackStudio.vtbak')
        });
        return res.end(archive);
      }
      if (req.method !== 'POST') return json(res, { error: '请使用 POST 上传备份。' }, 405);
      const commit = route === '/local/backup/import';
      if (commit && busy?.()) return json(res, { error: '请先完成当前工作室任务，再恢复配置。' }, 409);
      if (req.headers['content-type']?.toLowerCase() !== 'application/octet-stream') {
        return json(res, { error: '请上传 .vtbak 备份文件数据。' }, 415);
      }
      if (Number(req.headers['content-length']) > MAX_BYTES) {
        return json(res, { error: '备份文件不能超过 16 MiB。' }, 413);
      }
      restoring = true;
      try {
        const archive = await readBody(req, MAX_BYTES);
        if (res.destroyed) return;
        if (!commit) return json(res, previewArchive(root, archive));
        if (busy?.()) return json(res, { error: '请先完成当前工作室任务，再恢复配置。' }, 409);
        const result = importArchive(root, archive, req.headers['x-voicetrack-preview']);
        return json(res, { ok: true, ...result });
      } finally { restoring = false; }
    } catch (error) {
      if (res.destroyed) return;
      return json(res, { error: error.status ? error.message : '无法读取或恢复工作室备份。' }, error.status || 500);
    }
  };
};
