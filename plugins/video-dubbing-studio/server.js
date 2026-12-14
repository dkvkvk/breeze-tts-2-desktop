'use strict';

const { Worker } = require('node:worker_threads');
const { validWindow } = require('./timeline');

module.exports = function createDubbing(ctx) {
  let busy = false;
  let disposed = false;
  let worker;
  return {
    async handle(req, res, url, routePath) {
      if (routePath !== '/fit') return false;
      const fail = (error, status) => ctx.json(res, { error }, status);
      if (req.method !== 'POST') return fail('只接受 POST 请求。', 405);
      if (disposed || !ctx.wsolaPath) return fail('请升级桌面端以使用自动微缩。', 503);
      if (busy) return fail('上一句还在微缩。', 409);
      const value = url.searchParams.get('target');
      if (req.headers['content-type'] !== 'application/octet-stream' ||
          url.searchParams.size !== 1 || !/^[1-9]\d{0,6}$/.test(value)) {
        return fail('微缩参数无效。', 400);
      }
      busy = true;
      let timer;
      const cancel = () => worker?.terminate();
      try {
        const target = Number(value);
        const body = await ctx.readBody(req, 60 * 24000 * 2);
        if (res.destroyed || disposed) return;
        if (body.length % 2 || !validWindow(body.length / 2, target)) return fail('语音长度或微缩比例无效。', 400);
        const pcm = new Int16Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.length));
        worker = new Worker(require.resolve('./timeline'), {
          workerData: { target, pcm, wsolaPath: ctx.wsolaPath }, transferList: [pcm.buffer]
        });
        res.once('close', cancel);
        timer = setTimeout(cancel, 30000);
        const fitted = await new Promise((resolve, reject) => {
          worker.once('message', resolve);
          worker.once('error', reject);
          worker.once('exit', () => reject(new Error('微缩已中断。')));
        });
        if (!res.destroyed) {
          res.writeHead(200, { 'Content-Type': 'audio/pcm', 'Content-Length': fitted.byteLength, 'Cache-Control': 'no-store' });
          res.end(Buffer.from(fitted.buffer));
        }
      } catch (error) {
        if (!res.destroyed && !res.headersSent) {
          if (error.status === 413) return fail('单句最长 60 秒。', 413);
          return fail('微缩中断或失败，请重试或关闭自动微缩。', 500);
        }
      } finally {
        clearTimeout(timer);
        res.off('close', cancel);
        await worker?.terminate();
        worker = null;
        busy = false;
      }
    },
    dispose() {
      disposed = true;
      worker?.terminate();
    }
  };
};
