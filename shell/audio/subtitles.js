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


const palette = ['E3F6FF', 'F4DC99', 'B2E5B2', 'C6B2FF', 'EFBAD7', '95E1FF']; // ASS: BBGGRR
const pad = n => String(n).padStart(2, '0');
const compact = s => s.replace(/\s+/gu, ' ').trim();
function identify({ start, end, text }) {
  const speaker = /^(?:\[([^\]\n]{1,48})\]|([\p{L}\p{N}_· -]{1,48})：)\s*/u.exec(text);
  const name = speaker ? (speaker[1] || speaker[2]).trim() : '旁白';
  return { start, end, name, line: text.slice(speaker?.[0].length || 0) || text };
}
function assClock(ms) {
  const n = Math.round(ms / 10);
  return Math.floor(n / 360000) + ':' + pad(Math.floor(n / 6000) % 60) + ':' + pad(Math.floor(n / 100) % 60) + '.' + pad(n % 100);
}
function assText(s) {
  return s.replace(/\\/g, '＼').replace(/{/g, '｛').replace(/}/g, '｝').replace(/\n/g, '\\N');
}
function ass(cues) {
  const names = [...new Set(cues.map(c => c.name))];
  const byName = new Map(names.map((name, i) => [name, 'Role' + (i + 1)]));
  return ['[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080', 'ScaledBorderAndShadow: yes',
    '', '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...names.map((name, i) => 'Style: ' + byName.get(name) + ',Microsoft YaHei,52,&H00' +
      palette[i % palette.length] + ',&H00FFFFFF,&H001A1513,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,70,70,64,1'),
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...cues.map(c => ['Dialogue: 0', assClock(c.start), assClock(Math.max(c.start + 10, c.end)),
      byName.get(c.name), assText(c.name).replace(/,/g, '，'), 0, 0, 0, '', assText(c.line)].join(','))
  ].join('\r\n') + '\r\n';
}
function timecode(frames, fps) {
  return [Math.floor(frames / (3600 * fps)), Math.floor(frames / (60 * fps)) % 60,
    Math.floor(frames / fps) % 60, frames % fps].map(pad).join(':');
}
function subtitleText(srt, format, fps = 25) {
  const raw = parseSrtCues(srt);
  if (raw.length > 10000) throw Error('最多导出 10000 条字幕。');
  const cues = raw.map(identify);
  if (format === 'ass') return ass(cues);
  if (format === 'vtt') {
    const stamp = ms => srtClock(ms).replace(',', '.');
    return 'WEBVTT\n\n' + raw.map(c => stamp(c.start) + ' --> ' + stamp(c.end) + '\n' +
      c.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).join('\n\n') + '\n';
  }
  if (format === 'lrc') return raw.map(c => {
    const n = Math.round(c.start / 10);
    return '[' + pad(Math.floor(n / 6000)) + ':' + pad(Math.floor(n / 100) % 60) + '.' + pad(n % 100) + ']' + compact(c.text);
  }).join('\n') + '\n';
  if (format === 'txt') return cues.map(c => [(c.start / 1000).toFixed(3), (c.end / 1000).toFixed(3),
    '[' + c.name + '] ' + compact(c.line)].join('\t')).join('\n') + '\n';
  if (format !== 'edl' || ![24, 25, 30].includes(fps)) throw Error('请检查字幕格式与帧率。');
  if (cues.length > 999 || cues.some(c => c.end >= 86400000)) throw Error('CMX 请分段导出：每段最多 999 条且少于 24 小时。');
  const events = cues.map((c, index) => {
    const start = Math.round(c.start * fps / 1000);
    const end = Math.max(start + 1, Math.round(c.end * fps / 1000));
    const range = timecode(start, fps) + ' ' + timecode(end, fps);
    const label = ('[' + c.name + '] ' + compact(c.line)).replace(/\|/g, '｜');
    return String(index + 1).padStart(3, '0') + '  001      V     C        ' + range + ' ' + range +
      '\r\n' + label + ' |C:ResolveColorBlue |M:' + label + ' |D:' + (end - start);
  });
  return 'TITLE: VoiceTrack ' + fps + ' FPS\r\nFCM: NON-DROP FRAME\r\n\r\n' + events.join('\r\n\r\n') + '\r\n';
}
module.exports = { parseSrtCues, srtClock, alignSrt, subtitleText };
