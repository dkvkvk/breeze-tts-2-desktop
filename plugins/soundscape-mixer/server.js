'use strict';
const { Worker, parentPort, workerData } = require('node:worker_threads');
const { once } = require('node:events');
const { readForm, blocks, render, monitorBytes } = require('./mix');

async function run({ audioExportPath, type, raw }) {
  // These module paths come only from the trusted host, never from the form.
  const audio = require(audioExportPath);
  const input = await new Response(raw, { headers: { 'Content-Type': type } }).formData();
  const scene = await readForm(input, audio);
  const { frames, o, srt } = scene;
  if (o.preview) {
    const header = audio.wavFromStereoPcm(new Int16Array(1), new Int16Array(1)).subarray(0, 44);
    header.writeUInt32LE(frames * 4 + 36, 4);
    header.writeUInt32LE(frames * 4, 40);
    parentPort.postMessage({ header, frames });
    for (const block of blocks(scene)) {
      const pcm = monitorBytes(block);
      parentPort.postMessage({ pcm }, [pcm.buffer]);
      await once(parentPort, 'message'); // bounded queue, honour HTTP backpressure
    }
    parentPort.postMessage({ done: true });
    return;
  }
  const { bytes, measuredLufs, truePeakDbtp } = await render(scene, audio);
  const payload = Uint8Array.from(bytes);
  parentPort.postMessage({
    bytes: payload, measuredLufs, truePeakDbtp, frames, format: o.format, title: o.title, srt
  }, [payload.buffer]);
}

if (workerData?.soundscape) {
  run(workerData.soundscape).catch(error => {
    const safe = /^(?:[\u4e00-\u9fff]|WAV )[^\r\n\\/:]{1,128}$/u.test(error.message)
      ? error.message : '混音表单或音频数据无效。';
    parentPort.postMessage({ error: safe });
  });
}

function startWorker({ req, res, ctx, worker, cancelled }) {
  return new Promise((resolve, reject) => {
    let finished = false;
    function fail(error) {
      if (finished) return;
      finished = true;
      reject(error);
    }
    const resume = () => { if (!res.destroyed && !finished) worker.postMessage(true); };
    worker.once('error', () => fail(new Error('混音线程异常，请重试。')));
    worker.once('exit', () => fail(new Error('混音已中止。')));
    worker.on('message', result => {
      if (finished || res.destroyed || req.aborted || cancelled()) return;
      try {
        if (result.error) throw new Error(result.error);
        if (result.header) {
          res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': 44 + 4 * result.frames,
            'Cache-Control': 'no-store' });
          res.write(result.header);
          return;
        }
        if (result.pcm) {
          if (res.write(Buffer.from(result.pcm.buffer))) resume();
          else res.once('drain', resume);
          return;
        }
        if (result.done) res.end();
        else {
          const bytes = Buffer.from(result.bytes.buffer);
          // Rendering already succeeded. Always return those bytes, even if
          // the optional library write fails. Keep filesystem errors private.
          let item, failure = 'write';
          try {
            item = ctx.getOutputs?.()?.save({
              noEviction: true, title: result.title, source: '场景混音台', format: result.format,
              durationSec: result.frames / 24000, audioBuffer: bytes, srtText: result.srt
            });
          } catch (error) {
            if (error?.code === 'OUTPUT_INDEX_UNSAFE') failure = 'index';
            else if (error?.status === 409) failure = 'full';
          }
          const meter = n => Number.isFinite(n) ? n.toFixed(3) : 'null';
          res.writeHead(200, {
            'Content-Type': result.format === 'mp3' ? 'audio/mpeg' : 'audio/wav',
            'Content-Length': bytes.length, 'Cache-Control': 'no-store',
            ...(item?.id ? { 'X-VoiceTrack-Output-Id': item.id } : { 'X-VoiceTrack-Archive-Error': failure }),
            'X-VoiceTrack-Duration-Sec': String(result.frames / 24000),
            'X-VoiceTrack-Measured-Lufs': meter(result.measuredLufs),
            'X-VoiceTrack-True-Peak-Dbtp': meter(result.truePeakDbtp)
          });
          res.end(bytes);
        }
        finished = true;
        resolve();
      } catch (error) { fail(error); }
    });
  });
}

module.exports = function createMixer(ctx) {
  const { json, readBody, renderLock, audioExportPath } = ctx;
  let active;
  return {
    dispose() { active?.abort(); },
    async handle(req, res, url, route) {
      if (route !== '/mix') return false;
      if (req.method !== 'POST') return json(res, { error: '请使用 POST。' }, 405);
      if (!renderLock || !audioExportPath) return json(res, { error: '请先更新声轨工坊主程序。' }, 503);
      if (renderLock.busy) return json(res, { error: '另一项混音或母带任务正在运行。' }, 409);
      const type = req.headers['content-type'] || '';
      if (!/^multipart\/form-data;/i.test(type)) return json(res, { error: '需要混音表单。' }, 415);
      const max = 130 * 1048576;
      if (Number(req.headers['content-length']) > max) return json(res, { error: '混音文件过大。' }, 413);
      let worker, termination, cancelled;
      const stop = () => { if (worker) termination ||= worker.terminate(); };
      const abort = () => {
        if (res.writableEnded) return;
        cancelled = true;
        if (!worker && !req.complete) req.destroy();
        stop();
      };
      active = { abort };
      renderLock.busy = true;
      res.once('close', abort);
      try {
        const body = await readBody(req, max);
        if (res.destroyed || cancelled) return;
        const raw = body.byteOffset === 0 && body.byteLength === body.buffer.byteLength &&
          body.length >= 8192 ? body.buffer : Uint8Array.from(body).buffer;
        worker = new Worker(__filename, {
          workerData: { soundscape: { audioExportPath, type, raw } }, transferList: [raw]
        });
        await startWorker({ req, res, ctx, worker, cancelled: () => cancelled });
      } catch (err) {
        if (res.destroyed || res.writableEnded) return;
        if (res.headersSent) return res.destroy();
        const message = err.code ? '无法完成混音或归档，请检查磁盘空间后重试。' : err.message;
        return json(res, { error: message }, err.status || 400);
      } finally {
        res.removeListener('close', abort);
        stop();
        if (termination) await termination.catch(() => {});
        renderLock.busy = false;
        active = null;
      }
    }
  };
};
