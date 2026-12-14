'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { alignSrt } = require('../audio-export');
const { readPcm16 } = require('../audio/pcm');
function frames(wav) {
  const { rate, channels, data, frameBytes } = readPcm16(wav);
  if (rate !== 24000 || channels > 2) throw Error('请使用 24 kHz 单声道或双声道音频。');
  return data.length / frameBytes;
}
const { json, readBody, meterHeaders } = require('./http-utils');

const range = { musicDb: [-42, 0], duckDb: [-36, 0], attackMs: [5, 1000], releaseMs: [30, 5000], introSec: [0, 15], fadeSec: [0, 15] };
function validateOutputOptions(options) {
  return Object.entries(options).every(([key, value]) => {
    if (key === 'preset') return true; // Already checked for legacy exports.
    if (key === 'fx') return ['clean', 'phone', 'radio', 'megaphone'].includes(value);
    if (key === 'tone') return ['raw', 'warm', 'clear'].includes(value);
    if (key === 'deEsser' || key === 'roomGate') return typeof value === 'boolean';
    return Object.hasOwn(range, key) && (value === null ||
      (Number.isFinite(value) && value >= range[key][0] && value <= range[key][1]));
  });
}

module.exports = function createRoutes({ uiDir, WorkerType = Worker, getOutputs = () => null, report = () => {}, renderLock = {} }) {
  return async (req, res) => {
    if (req.method === 'POST') {
      if (renderLock.busy) return json(res, { error: '正在处理另一份音频，请稍候。' }, 409);
      const type = req.headers['content-type'] || '';
      if (!/^multipart\/form-data;/i.test(type)) return json(res, { error: '需要音频导出表单。' }, 415);
      renderLock.busy = true;
      report(1);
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
        if (!options || !validateOutputOptions(options) || !['raw', 'audiobook', 'podcast'].includes(options.preset)) {
          return json(res, { error: '母带预设无效。' }, 400);
        }
        const outputId = form.get('outputId');
        if (format === 'srt' && outputId === null) {
          const intro = Number.isFinite(options.introSec) ? Math.min(15, Math.max(0, options.introSec)) : 0;
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(alignSrt(srt, Math.round(intro * 24000)));
        }
        let existing;
        let outputStore;
        if (outputId !== null) {
          const allowed = new Set(['outputId', 'format', 'options', 'music']);
          const fields = [...form.keys()];
          if (typeof outputId !== 'string' || !/^[a-z0-9-]{8,48}$/.test(outputId) || format !== 'wav' ||
              fields.length !== new Set(fields).size || fields.some(key => !allowed.has(key))) {
            return json(res, { error: '成品母带参数无效。' }, 400);
          }
          const bgm = form.get('music');
          if (bgm !== null && (!(bgm instanceof File) || bgm.size > 29 * 1024 * 1024)) {
            return json(res, { error: '音乐文件无效或超过大小限制。' }, 400);
          }
          outputStore = getOutputs();
          if (!outputStore) return json(res, { error: '成品库未就绪。' }, 503);
          existing = await outputStore.editingSource(outputId);
        }
        const voice = form.get('voice');
        const music = form.get('music');
        const tracks = form.get('stems');
        if ((!existing && (!(voice instanceof File) || voice.size > 120 * 1024 * 1024)) ||
            (music !== null && (!(music instanceof File) || music.size > 29 * 1024 * 1024)) ||
            (tracks !== null && (!(tracks instanceof File) || format !== 'zip'))) {
          return json(res, { error: '音频文件无效或超过大小限制。' }, 400);
        }
        const originalSamples = existing ? frames(existing.audioBuffer) : 0;
        const [voiceWav, musicWav, stems] = await Promise.all([
          existing ? Uint8Array.from(existing.audioBuffer).buffer : voice.arrayBuffer(),
          music?.arrayBuffer(), tracks?.arrayBuffer()
        ]);
        if (res.destroyed) return;
        const transferList = [voiceWav, musicWav, stems].filter(Boolean);
        worker = new WorkerType(require.resolve('../audio-export'), {
          workerData: { reportStages: true, audioExport: { archived: !!existing, voiceWav, musicWav, stems, srt, options, format, zipPath: path.resolve(uiDir, 'audio.js') } },
          transferList
        });
        const result = await new Promise((resolve, reject) => {
            worker.on('message', result => {
              if (Number.isInteger(result.stage)) report(result.stage);
              else { report(7); resolve(result); }
            });
            worker.once('error', reject);
            worker.once('exit', code => reject(new Error('母带处理已中止（' + code + '）。')));
        });
        if (res.destroyed) return;
        if (result.error) return json(res, { error: result.error }, 400);
        if (existing) {
          const audioBuffer = Buffer.from(result.bytes);
          const samples = frames(audioBuffer);
          const leading = Math.max(0, samples - originalSamples);
          const item = outputStore.saveDerived(existing.item, '母带', {
            audioBuffer, srtText: alignSrt(existing.srtText, leading), durationSec: samples / 24000
          });
          return json(res, { ok: true, item, measuredLufs: result.measuredLufs, truePeakDbtp: result.truePeakDbtp }, 201);
        }
        const contentType = { wav: 'audio/wav', mp3: 'audio/mpeg', zip: 'application/zip' }[format];
        res.writeHead(200, { ...meterHeaders(result), 'Content-Type': contentType, 'Content-Length': result.bytes.length, 'Cache-Control': 'no-store' });
        return res.end(result.bytes);
      } catch (error) {
        if (!res.destroyed) return json(res, { error: error.message }, error.status || 400);
      } finally {
        res.removeListener('close', abort);
        await terminated?.catch(() => {});
        renderLock.busy = false;
        report(0);
      }
      return;
    }
    return json(res, { error: '接口或请求方法不受支持。' }, 404);
  };
};

// Short voice-lab takes only. Share the renderer lock to bound CPU and memory.
module.exports.createMeasure = function createMeasure({ renderLock, WorkerType = Worker }) {
  return async (req, res) => {
    if (req.method !== 'POST') return json(res, { error: '请使用 POST。' }, 405);
    if (req.headers['content-type'] !== 'audio/wav') return json(res, { error: '请提交 WAV 试听片段。' }, 415);
    if (renderLock.busy) return json(res, { error: '正在处理另一份音频。' }, 409);
    renderLock.busy = true;
    let worker;
    let terminated;
    const abort = () => {
      if (worker && !res.writableEnded) terminated ||= worker.terminate();
    };
    res.once('close', abort);
    try {
      const raw = await readBody(req, 40 * 48000 + 8192);
      if (res.destroyed) return;
      const measureAudio = Uint8Array.from(raw).buffer;
      worker = new WorkerType(require.resolve('../audio-export'), {
        workerData: { measureAudio }, transferList: [measureAudio]
      });
      const result = await new Promise((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', () => reject(new Error('音频测量已中止。')));
      });
      if (!res.destroyed) return json(res, result, result.error ? 400 : 200);
    } catch (error) {
      if (!res.destroyed) return json(res, { error: error.message }, error.status || 400);
    } finally {
      res.removeListener('close', abort);
      await terminated?.catch(() => {});
      renderLock.busy = false;
    }
  };
};
