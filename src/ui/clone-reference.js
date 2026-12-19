'use strict';

// All measurements and cut points refer to the mono signal sent to the engine.
const CloneReference = (() => {
  const rate = 24000;
  const frame = rate / 50;
  const limit = 30;
  const quiet = 10 ** (-48 / 10); // Mean square over 20 ms.
  const db = x => 20 * Math.log10(x);

  function scan(samples, visit) {
    for (let i = 0; i < samples.length; i += frame) {
      const end = Math.min(i + frame, samples.length);
      let power = 0, peak = 0, clipped = 0;
      for (let j = i; j < end; j++) {
        const x = Math.abs(samples[j]);
        peak = Math.max(peak, x);
        power += x * x;
        if (x >= 0.999) clipped++;
      }
      const size = end - i;
      visit(power, size, peak, clipped, power / size < quiet);
    }
  }

  function inspect(samples) {
    const seconds = samples.length / rate;
    let energy = 0, peak = 0, clipped = 0, run = 0, longest = 0;
    scan(samples, (power, size, top, hits, silent) => {
      energy += power;
      peak = Math.max(peak, top);
      clipped += hits;
      run = silent ? run + size : 0;
      longest = Math.max(longest, run);
    });
    const rmsDb = db(Math.sqrt(energy / (samples.length || 1)));
    const issues = [];
    if (seconds < 3 || seconds > 15) issues.push('建议选取 3–15 秒连贯的单人录音。');
    if (peak < 0.001) issues.push('选区接近静音，请换一段或检查麦克风。');
    else {
      if (rmsDb < -35) issues.push('音量偏低，建议靠近麦克风重录。');
      if (longest >= rate) issues.push('连续低声或静音 ' + (longest / rate).toFixed(1) + ' 秒，建议缩短停顿。');
      if (clipped >= Math.max(12, samples.length * 0.001)) issues.push('疑似削波，请降低录音增益后重录。');
    }
    return { seconds, rmsDb, peakDb: db(peak), issues };
  }

  function overview(samples) {
    if (!samples.length) throw new Error('参考音频为空，请重新选择。');
    const peaks = [], scores = [];
    scan(samples, (_power, size, top, hits, silent) => {
      peaks.push(top);
      scores.push(silent ? 0 : hits >= size * 0.01 ? -1 : 1);
    });
    // Choose a dense window, then leave a small margin around the signal.
    const width = 15 * rate / frame;
    let sum = 0, best = 0, left = 0;
    for (let i = 0; i < scores.length; i++) {
      sum += scores[i] - (i >= width ? scores[i - width] : 0);
      if (sum > best) { best = sum; left = Math.max(0, i + 1 - width); }
    }
    let right = Math.min(left + width, scores.length);
    const first = left, last = right;
    while (left < right && scores[left] <= 0) left++;
    while (right > left && scores[right - 1] <= 0) right--;
    const suggestion = best ? [
      Math.max(first, left - 5) * frame / rate,
      Math.min(samples.length, Math.min(last, right + 5) * frame) / rate
    ] : null;
    return { peaks, suggestion };
  }

  function select(samples, start, end) {
    const a = Math.round(start * rate), b = Math.round(end * rate);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || b <= a || b > samples.length) {
      throw new Error('请在录音范围内填写起止时间，结束时间须晚于开始时间。');
    }
    if (b - a > rate * limit) throw new Error('选区超过 30 秒，请缩短选区。');
    return samples.subarray(a, b);
  }

  function firstSentence(text) {
    const line = text.trim().split(/[\r\n]/, 1)[0];
    const sentence = line.match(/^.*?(?:[。！？!?…]+|\.(?=\s|$))[”’」』"）)]*/u)?.[0] || line;
    return Array.from(sentence).slice(0, 80).join('');
  }

  return { inspect, overview, select, firstSentence, rate, limit };
})();
if (typeof module === 'object') module.exports = CloneReference;
