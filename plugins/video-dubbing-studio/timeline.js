'use strict';

const { parentPort, workerData } = require('node:worker_threads');

// Input is one speech response, never a video. Only the desktop supplies the DSP path.
function validWindow(samples, target) {
  return Number.isSafeInteger(target) && target > 0 && samples >= 3600 &&
    samples <= 60 * 24000 && samples > target && samples * 10 <= target * 13;
}

function fitPcm(pcm, target, timeStretchPcm) {
  if (!(pcm instanceof Int16Array) || !validWindow(pcm.length, target)) {
    throw new RangeError('仅可微缩时长在 150 ms 至 60 秒、超出时间窗不超过 30% 的语音。');
  }
  // Phase 1 bypasses rates below 1.02. Use its minimum real rate and append
  // silence for a tiny overshoot, rather than slicing the end of a word off.
  const fitted = timeStretchPcm(pcm, Math.max(1.02, pcm.length / target));
  if (!(fitted instanceof Int16Array) || !fitted.length || fitted.length > target) {
    throw new Error('微缩未能贴合时间窗，请精简译文。');
  }
  if (fitted.length === target) return fitted;
  const window = new Int16Array(target);
  window.set(fitted);
  return window;
}

if (require.main === module && parentPort) {
  const { pcm, target, wsolaPath } = workerData;
  const output = fitPcm(pcm, target, require(wsolaPath).timeStretchPcm);
  parentPort.postMessage(output, [output.buffer]);
}
module.exports = { fitPcm, validWindow };
