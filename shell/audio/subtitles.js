'use strict';

const { SAMPLE_RATE } = require('./dsp');
const srtPair = /^(\d{1,6}:[0-5]\d:[0-5]\d[,.]\d{3})[ \t]+-->[ \t]+(\d{1,6}:[0-5]\d:[0-5]\d[,.]\d{3})([ \t]+.*)?$/;
const parseClock = time => time.split(/[:,.]/).map(Number).reduce((total, part, i) => total * (i === 3 ? 1000 : 60) + part, 0);
function srtClock(value) {
  return [Math.floor(value / 3600000), Math.floor(value / 60000) % 60, Math.floor(value / 1000) % 60]
    .map(part => String(part).padStart(2, '0')).join(':') + ',' + String(value % 1000).padStart(3, '0');
}

function parseSrtCues(text) {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!clean || clean.includes('\u0000')) throw new Error('字幕须为有效的 SRT 文本。');
  return clean.split(/\n[ \t]*\n+/).map(block => {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0].trim())) lines.shift();
    const match = srtPair.exec(lines.shift()?.trimStart() || '');
    const start = match && parseClock(match[1]);
    const end = match && parseClock(match[2]);
    if (!match || end <= start || !lines.some(line => line.trim())) throw new Error('字幕时间戳或文字无效。');
    return { start, end, settings: match[3] || '', text: lines.join('\n') };
  });
}

function alignSrt(text, leading) {
  if (!leading) return text;
  const offset = Math.round(leading * 1000 / SAMPLE_RATE);
  return text.replace(/^(\d+:\d{2}:\d{2}[,.]\d{3})\s+-->\s+(\d+:\d{2}:\d{2}[,.]\d{3})(?=[ \t]|\r?$)/gm, (_, start, end) => {
    function shift(time) {
      const [h, m, s, ms] = time.split(/[:,.]/).map(Number);
      const value = ((h * 60 + m) * 60 + s) * 1000 + ms + offset;
      return [Math.floor(value / 3600000), Math.floor(value / 60000) % 60, Math.floor(value / 1000) % 60]
        .map(part => String(part).padStart(2, '0')).join(':') + ',' + String(value % 1000).padStart(3, '0');
    }
    return shift(start) + ' --> ' + shift(end);
  });
}

module.exports = { parseSrtCues, srtClock, alignSrt };
