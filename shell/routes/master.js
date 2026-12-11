'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { alignSrt } = require('../audio-export');
const { json, readBody } = require('./http-utils');

module.exports = function createRoutes({ uiDir, WorkerType = Worker }) {
  let mastering = false;
  return async (req, res) => {
    if (req.method === 'POST') {
      if (mastering) return json(res, { error: '正在处理另一份音频，请稍候。' }, 409);
      const type = req.headers['content-type'] || '';
      if (!/^multipart\/form-data;/i.test(type)) return json(res, { error: '需要音频导出表单。' }, 415);
      mastering = true;
      let worker;
      let terminated;
      const abort = () => {
        if (worker && !res.writableEnded) terminated ||= worker.terminate();
      };
      res.once('close', abort);
      try {
        const raw = await readBody(req, 160 * 1024 * 1024);
        const form = await new Response(raw, { headers: { 'Content-Type': type } }).formData();
        const format = form.get('format');
        const optionsText = form.get('options');
        const srt = form.get('srt') ?? '';
        if (!['wav', 'srt', 'mp3', 'zip'].includes(format) || typeof optionsText !== 'string' ||
            optionsText.length > 1024 || typeof srt !== 'string' || srt.length > 1024 * 1024) {
          return json(res, { error: '音频导出参数无效。' }, 400);
        }
        const options = JSON.parse(optionsText);
        if (!options || !['raw', 'audiobook', 'podcast'].includes(options.preset)) {
          return json(res, { error: '母带预设无效。' }, 400);
        }
        if (format === 'srt') {
          const intro = Number.isFinite(options.introSec) ? Math.min(15, Math.max(0, options.introSec)) : 0;
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(alignSrt(srt, Math.round(intro * 24000)));
        }
        const voice = form.get('voice');
        const music = form.get('music');
        const tracks = form.get('stems');
        if (!(voice instanceof File) || voice.size > 120 * 1024 * 1024 ||
            (music !== null && (!(music instanceof File) || music.size > 29 * 1024 * 1024)) ||
            (tracks !== null && (!(tracks instanceof File) || format !== 'zip'))) {
          return json(res, { error: '音频文件无效或超过大小限制。' }, 400);
        }
        const [voiceWav, musicWav, stems] = await Promise.all([voice.arrayBuffer(), music?.arrayBuffer(), tracks?.arrayBuffer()]);
        if (res.destroyed) return;
        const transferList = [voiceWav, musicWav, stems].filter(Boolean);
        worker = new WorkerType(require.resolve('../audio-export'), {
          workerData: { audioExport: { voiceWav, musicWav, stems, srt, options, format, zipPath: path.resolve(uiDir, 'audio.js') } },
          transferList
        });
        const result = await new Promise((resolve, reject) => {
            worker.once('message', resolve);
            worker.once('error', reject);
            worker.once('exit', code => reject(new Error('母带处理已中止（' + code + '）。')));
        });
        if (res.destroyed) return;
        if (result.error) return json(res, { error: result.error }, 400);
        const contentType = { wav: 'audio/wav', mp3: 'audio/mpeg', zip: 'application/zip' }[format];
        res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': result.bytes.length, 'Cache-Control': 'no-store' });
        return res.end(result.bytes);
      } catch (error) {
        if (!res.destroyed) return json(res, { error: error.message }, error.status || 400);
      } finally {
        res.removeListener('close', abort);
        await terminated?.catch(() => {});
        mastering = false;
      }
      return;
    }
    return json(res, { error: '接口或请求方法不受支持。' }, 404);
  };
};
