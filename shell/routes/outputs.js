'use strict';

const { pipeline } = require('node:stream/promises');
const { storedZip } = require('../zip-stream');
const { json, readBody, readJson, streamFile, attachment, openDesktop } = require('./http-utils');
const { trimWav, parseSrtCues } = require('../audio-export');

module.exports = function createRoutes({ getOutputs, hooks }) {
  let bundlingOutputs = false;
  let trimming = false;
  return async (req, res, url) => {
    const p = url.pathname;
    if (p === '/local/outputs-dir' && req.method === 'POST') {
      const os = getOutputs();
      if (!os) return json(res, { ok: false, error: '成品库未就绪' }, 503);
      return openDesktop(res, hooks?.openOutputs && (() => hooks.openOutputs(os.dir)), '成品文件夹');
    }
    if (p === '/local/outputs' && req.method === 'GET') {
      const os = getOutputs();
      if (!os) return json(res, { items: [], totalBytes: 0, dir: '' });
      return json(res, os.list());
    }
    if (p === '/local/outputs' && req.method === 'POST') {
      const os = getOutputs();
      if (!os) return json(res, { ok: false, error: '成品库未就绪' }, 503);
      try {
        const metaHeader = req.headers['x-output-meta'];
        const meta = metaHeader ? JSON.parse(Buffer.from(String(metaHeader), 'base64').toString('utf8')) : {};
        const audioBuffer = await readBody(req, 120 * 1024 * 1024);
        const item = os.save({ ...meta, audioBuffer }, req.headers['x-output-request']);
        return json(res, { ok: true, item }, 201);
      } catch (e) {
        return json(res, { ok: false, error: (e && e.message) || '保存成品失败' }, e.status || 400);
      }
    }
    if (p === '/local/outputs/zip' && req.method === 'POST') {
      const os = getOutputs();
      if (!os) return json(res, { error: '成品库未就绪' }, 503);
      if (bundlingOutputs) return json(res, { error: '正在打包成品，请稍候。' }, 409);
      bundlingOutputs = true;
      try {
        const { ids } = JSON.parse(await readBody(req, 4096));
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        const archive = storedZip(os.batchFiles(ids), controller.signal);
        if (res.destroyed) return;
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': archive.size,
          'Content-Disposition': 'attachment; filename="voicetrack-outputs.zip"', 'Cache-Control': 'no-store' });
        return await pipeline(archive.stream(), res, { signal: controller.signal });
      } catch (error) {
        if (res.headersSent || res.destroyed) return res.destroy();
        return json(res, { error: error.message }, error.status || 400);
      } finally {
        bundlingOutputs = false;
      }
    }
    if (p.startsWith('/local/outputs/')) {
      const os = getOutputs();
      if (!os) return json(res, { error: '成品库未就绪' }, 503);
      const m = /^\/local\/outputs\/([a-z0-9-]{8,48})(?:\/(audio|srt|waveform|reveal|trim))?$/.exec(p);
      if (!m) return json(res, { error: '无效的成品路径' }, 404);
      const [, outId, sub] = m;
      if (sub === 'reveal' && req.method === 'POST') {
        const found = os.resolveAudio(outId);
        if (!found) return json(res, { error: '找不到该成品。' }, 404);
        if (!hooks?.revealOutput) return json(res, { error: '文件定位仅在桌面端可用。' }, 501);
          return openDesktop(res, () => hooks.revealOutput(found.filePath), '成品所在位置');
      }
      if (sub === 'waveform' && req.method === 'GET') {
        const samples = await os.peaks(outId);
        if (!samples && !os.resolveAudio(outId)) return json(res, { error: '找不到该成品。' }, 404);
        return samples ? json(res, samples) : json(res, { error: '请在播放器中解码波形。' }, 415);
      }
      if ((sub === 'audio' || sub === 'srt') && ['GET', 'HEAD'].includes(req.method)) {
        const found = sub === 'audio' ? os.resolveAudio(outId) : os.resolveSrt(outId);
        if (!found) return json(res, { error: '找不到该成品文件。' }, 404);
        const headers = { 'Content-Type': found.contentType || 'text/plain; charset=utf-8' };
        if (sub === 'srt' || url.searchParams.get('download') === '1') headers['Content-Disposition'] = attachment(found.downloadName);
        return streamFile(req, res, found.filePath, headers, sub === 'audio');
      }
      if (sub === 'trim' && req.method === 'POST') {
        if (trimming) return json(res, { error: '正在裁剪另一份音频，请稍候。' }, 409);
        trimming = true;
        try {
          const body = await readJson(req, 1024);
          if (typeof body.start !== 'number' || typeof body.end !== 'number' || Object.keys(body).length !== 2 ||
              !Number.isFinite(body.start) || !Number.isFinite(body.end) || body.start < 0 || body.end <= body.start) {
            return json(res, { error: '裁剪起止时间无效。' }, 400);
          }
          const source = await os.editingSource(outId);
          if (res.destroyed) return;
          const edited = trimWav(source.audioBuffer, body.start, body.end, source.srtText);
          return json(res, { ok: true, item: os.saveDerived(source.item, '裁剪', edited) }, 201);
        } catch (error) {
          if (res.destroyed) return;
          return json(res, { error: error.message }, error.status || 400);
        }
        finally { trimming = false; }
      }
      if (sub === 'srt' && ['POST', 'PUT'].includes(req.method)) {
        try {
          const srtText = (await readBody(req, 5 * 1024 * 1024)).toString('utf8');
          if (req.method === 'PUT') parseSrtCues(srtText);
          const onlyIfMissing = req.headers['if-none-match'] === '*';
          return json(res, { ok: true, item: os.attachSrt(outId, srtText, onlyIfMissing) });
        } catch (e) {
          return json(res, { ok: false, error: e.message }, e.status || 400);
        }
      }
      if (!sub && req.method === 'PATCH') {
        try {
          const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
          return json(res, { ok: true, item: os.update(outId, body) });
        } catch (e) {
          return json(res, { ok: false, error: e.message }, e.status || 400);
        }
      }
      if (!sub && req.method === 'DELETE') {
        try {
          return json(res, os.remove(outId));
        } catch (e) {
          return json(res, { ok: false, error: e.message }, e.status || 404);
        }
      }
      return json(res, { error: '不支持的请求方法' }, 405);
    }
    return json(res, { error: '接口或请求方法不受支持。' }, 404);
  };
};
