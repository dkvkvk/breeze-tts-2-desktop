'use strict';

const shadows = new Set(['off', 'one', 'long', 'fixed']);
const stopWords = new Set('a an the am is are was were be been being have has had do does did and or but of at to in on for by from with as about this that these those it its you your we our they their he she his her I me my them can could will would should may might must so than then there here very not no yes if up out after before into'.toLowerCase().split(' '));

export function parseInput(raw, forceJson = false) {
  if (typeof raw !== 'string' || raw.length > 100000) throw new Error('脚本最多 10 万字。');
  const source = raw.replace(/^\uFEFF/u, '').trim();
  if (!source) return { title: 'English Listening', segments: [], questions: [] };
  let title = 'English Listening';
  let inputs;
  let questions = [];
  if (forceJson || /^(?:\{|\[\s*(?:\{|\[|"|\]))/u.test(source)) {
    const parsed = JSON.parse(source);
    const items = Array.isArray(parsed) ? parsed : parsed?.segments;
    if (!Array.isArray(items)) throw new Error('JSON 须包含 segments 句子列表。');
    title = typeof parsed?.title === 'string' ? parsed.title.trim().slice(0, 100).toWellFormed() || title : title;
    questions = Array.isArray(parsed?.questions) ? parsed.questions : [];
    inputs = items.map(item => typeof item === 'string' ? { text: item } : item);
  } else {
    inputs = source.split(/\r?\n/u).filter(line => line.trim()).map(line => {
      const match = /^([\p{L}\p{N}][\p{L}\p{N} ._'’·-]{0,39})[:：][ \t]*(.*)$/u.exec(line.trim());
      const body = (match?.[2] ?? line).trim();
      const divider = body.indexOf('||');
      return {
        speaker: match?.[1],
        display: divider < 0 ? body : body.slice(0, divider),
        spoken: divider < 0 ? body : body.slice(divider + 2)
      };
    });
  }
  if (inputs.length > 200) throw new Error('听力材料一次最多 200 句，请分组导入。');
  const segments = [];
  const speakers = new Set();
  for (const item of inputs) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('句子格式无效。');
    const clean = value => typeof value === 'string' ? value.trim() : '';
    const speaker = (clean(item.speaker) || 'Narrator').normalize('NFC');
    const display = clean(item.display) || clean(item.text) || clean(item.spoken);
    const spoken = clean(item.spoken) || clean(item.text) || display;
    if (!spoken) continue;
    if (speaker.length > 40 || /[\u0000-\u001f\u007f]/u.test(speaker) || display.length > 2000 || spoken.length > 2000) {
      throw new Error('说话人名称最多 40 字，每句最多 2000 字。');
    }
    speakers.add(speaker);
    if (speakers.size > 32) throw new Error('听力材料最多包含 32 位说话人。');
    segments.push({ index: segments.length + 1, speaker, display, spoken });
  }
  return { title, segments, questions };
}

export function speakerOrder(segments) {
  return [...new Set(segments.map(segment => segment.speaker))];
}

export function createSpeakerPlan(segments, voiceChoices) {
  const assigned = new Map(voiceChoices);
  const order = new Map(speakerOrder(segments).map((name, index) => [name, index]));
  return segments.map(segment => ({
    index: order.get(segment.speaker),
    voiceId: assigned.get(segment.speaker) || ''
  }));
}

export function positionClips(clips, { rate, pauseMs, shadow = 'off', maxSamples = Infinity }) {
  if (!shadows.has(shadow)) throw new Error('跟读留白模式无效。');
  let cursor = 0;
  let previousGap = 0;
  const completed = [];
  const entries = [];
  for (const [index, clip] of clips.entries()) {
    const gapBefore = previousGap;
    const start = cursor;
    const end = start + clip.samples;
    const gap = shadow === 'one' ? clip.samples : shadow === 'long' ? Math.round(clip.samples * 1.5)
      : shadow === 'fixed' ? rate * 2 : index < clips.length - 1 ? Math.round(pauseMs * rate / 1000) : 0;
    const toMs = samples => Math.floor(samples * 1000 / rate);
    cursor = end + gap;
    previousGap = gap;
    if (cursor > maxSamples) throw new Error('含句间停顿和跟读留白后超过 20 分钟，请分组生成。');
    completed.push({ ...clip, start, gapBefore });
    entries.push({
      index: index + 1, speaker: clip.speaker, display: clip.text, spoken: clip.spoken,
      startMs: toMs(start), endMs: toMs(end), gapAfterMs: toMs(cursor) - toMs(end), practiceEndMs: toMs(cursor)
    });
  }
  return { completed, entries, tailSamples: shadow === 'off' ? 0 : previousGap, samples: cursor };
}

export function makeBlanks(text) {
  const candidates = [];
  const words = [...text.matchAll(/[\p{N}]+(?:[.,:/-][\p{N}]+)*%?|[\p{Script=Latin}]+(?:['’\-][\p{Script=Latin}]+)*/gu)];
  for (const [index, match] of words.entries()) {
    const value = match[0];
    const isNumber = /^\p{N}/u.test(value);
    const isProper = index > 0 && /^\p{Lu}/u.test(value);
    const common = stopWords.has(value.toLowerCase());
    if (!isNumber && (common || (value.length < 3 && !isProper))) continue;
    candidates.push({ from: match.index, to: match.index + value.length, value,
      score: isNumber ? 3 : isProper ? 2 : 1 });
  }
  const limit = Math.min(3, Math.max(1, Math.ceil(words.length / 4)));
  return candidates.sort((a, b) => b.score - a.score || a.from - b.from).slice(0, limit)
    .sort((a, b) => a.from - b.from).map(({ from, to, value }) => ({ from, to, value }));
}

function normalizeAnswer(input) {
  const text = String(input ?? '').normalize('NFKC').toLocaleLowerCase('en-US').trim()
    .replace(/[’‘]/gu, "'").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}%]+$/gu, '');
  return /^\d+(?:,\d{3})+(?:\.\d+)?%?$/u.test(text) ? text.replaceAll(',', '') : text;
}

export function gradeBlankAnswers(answers) {
  const wrongSegments = new Set();
  let correct = 0;
  const results = answers.map(({ value, answer, index }) => {
    const ok = Boolean(normalizeAnswer(answer)) && normalizeAnswer(value) === normalizeAnswer(answer);
    if (ok) correct++;
    else wrongSegments.add(index);
    return ok;
  });
  const total = answers.length;
  return { correct, total, percent: total ? Math.round(correct / total * 100) : 0, results, wrongSegments: [...wrongSegments] };
}
