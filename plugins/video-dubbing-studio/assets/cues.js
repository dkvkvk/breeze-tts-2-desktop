// Pure timeline math. Times in subtitle files are milliseconds, PCM indices are samples.
export const HZ = 24000;
const PER_MS = HZ / 1000;
export const MAX_SAMPLES = 40 * 60 * HZ;
export const MAX_CLIP = 60 * HZ;
const two = n => String(n).padStart(2, '0');

function readTime(value) {
  const m = /^(?:(\d{1,2}):)?([0-5]\d):([0-5]\d)[.,](\d{1,3})$/.exec(value);
  if (!m) throw new Error('不能识别字幕时间：' + value.slice(0, 32));
  return ((+(m[1] || 0) * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4].padEnd(3, '0');
}

function captionText(line) {
  return line.replace(/<\/?(?:b|i|u|c|v|font|lang|ruby|rt)(?:[. ][^<>]*)?>/gi, '')
    .replace(/<[\d:.]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
}

export function parseCaptions(input) {
  if (typeof input !== 'string' || input.length > 1024 * 1024) throw new Error('请使用 1 MB 以内的 UTF-8 字幕。');
  const cues = [];
  for (const block of input.replace(/\r\n?/g, '\n').trim().split(/\n[ \t]*\n+/)) {
    if (!block || /^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(block)) continue;
    const lines = block.split('\n');
    if (!lines[0].includes('-->')) lines.shift(); // optional SRT index / WebVTT cue ID
    const timing = /^(\S+)\s*-->\s*(\S+)(?:\s.*)?$/.exec(lines.shift()?.trim() || '');
    if (!timing || lines.some(line => line.includes('-->'))) throw new Error('第 ' + (cues.length + 1) + ' 条时间格式不正确，字幕块间请留空行。');
    const startMs = readTime(timing[1]), endMs = readTime(timing[2]);
    if (startMs >= endMs || endMs * PER_MS > MAX_SAMPLES) throw new Error('结束时间须晚于开始时间，单片最多 40 分钟。');
    const text = lines.map(captionText).filter(Boolean);
    if (!text.length || text.join(' ').length > 1000) throw new Error('每条字幕需含 1–1000 个字符。');
    const original = text.length > 1 ? text.shift() : '';
    cues.push({ startMs, endMs, original, text: text.join(' '), voiceId: '', instruction: '' });
    if (cues.length > 1000) throw new Error('最多导入 1000 条字幕，请分批制作。');
  }
  if (!cues.length) throw new Error('请粘贴含时间码的 SRT / VTT 字幕。');
  cues.sort((a, b) => a.startMs - b.startMs);
  for (let i = 1; i < cues.length; i++) {
    if (cues[i].startMs < cues[i - 1].endMs) throw new Error('第 ' + i + '、' + (i + 1) + ' 条字幕重叠，请合并或修正时间。');
  }
  return cues;
}

export function windowLabel(cue) {
  const clock = ms => two(Math.floor(ms / 60000)) + ':' + two(Math.floor(ms / 1000) % 60) + '.' + String(ms % 1000).padStart(3, '0').replace(/0{1,2}$/, '');
  return clock(cue.startMs) + '–' + clock(cue.endMs) + ' · ' + ((cue.endMs - cue.startMs) / 1000).toFixed(2) + 's';
}

// Borrowing extends only the current end, never shifts future cues or truncates speech.
export function plan(cue, next, { shrink, borrow, movieSamples }) {
  const start = cue.startMs * PER_MS, end = cue.endMs * PER_MS, target = end - start;
  const samples = cue.raw?.length || 0;
  const result = { state: 'pending', start, target, endMs: cue.endMs };
  if (!samples) return result;
  if (samples <= target) return { ...result, state: 'fit', pcm: cue.raw };
  if (shrink && samples >= 3600 && samples * 10 <= target * 13) {
    return cue.fitted?.length === target
      ? { ...result, state: 'shrunk', pcm: cue.fitted }
      : { ...result, state: 'shrink' };
  }
  const limit = next ? next.startMs * PER_MS : (movieSamples || end);
  const endMs = cue.startMs + Math.ceil(samples / PER_MS);
  if (borrow && endMs * PER_MS <= limit) return { ...result, state: 'borrow', pcm: cue.raw, endMs };
  return { ...result, state: 'over' };
}

export function assemble(plans, movieSamples) {
  const length = movieSamples || plans.at(-1)?.endMs * PER_MS;
  if (!plans.length || !Number.isSafeInteger(length) || length <= 0 || length > MAX_SAMPLES) {
    throw new Error('音轨时长无效，单片最多 40 分钟。');
  }
  const result = new Int16Array(length);
  let cursor = 0;
  for (const { pcm, start, endMs } of plans) {
    if (!(pcm instanceof Int16Array) || !pcm.length || !Number.isSafeInteger(start) || start < cursor ||
        !Number.isSafeInteger(endMs) || start + pcm.length > endMs * PER_MS || endMs * PER_MS > length) {
      throw new Error('请完成全部对轨，检查字幕是否超出片长。');
    }
    result.set(pcm, start);
    cursor = endMs * PER_MS;
  }
  return result;
}

function srtTime(ms) {
  return '00:' + two(Math.floor(ms / 60000)) + ':' + two(Math.floor(ms / 1000) % 60) + ',' + String(ms % 1000).padStart(3, '0');
}

export function makeSrt(cues, plans, bilingual) {
  return cues.map((cue, i) => [
    i + 1, srtTime(cue.startMs) + ' --> ' + srtTime(plans[i].endMs),
    ...(bilingual && cue.original ? [cue.original] : []), cue.text.trim().replace(/\s*\n\s*/g, ' ')
  ].join('\n')).join('\n\n') + '\n';
}

export async function retryBusy(job, signal, waiting, baseDelay = 450) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await job(); } catch (error) {
      if (error.status !== 409 || attempt >= 5) throw error;
      waiting(attempt + 1);
      signal.throwIfAborted();
      await new Promise((resolve, reject) => {
        function abort() { clearTimeout(timer); reject(signal.reason); }
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', abort);
          resolve();
        }, Math.min(baseDelay * 2 ** attempt, 4000));
        signal.addEventListener('abort', abort, { once: true });
      });
    }
  }
}
