'use strict';

const { randomUUID } = require('node:crypto');
const { maximumShots } = require('./projects');

const effects = new Set(['笑', '叹气', '咳嗽', 'sigh', 'laugh', 'cough', 'breath', 'gasp']);
const action = /(?:停顿|沉默|动作|镜头|舞台|背景|音乐|音效|转身|望向|走向|深吸|压低声音|轻声|旁白提示|pause|stage direction|sfx)/i;
const canonical = value => value.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');

function cleanDialogue(value) {
  return value.replace(/[（(【\[]([^）)】\]\r\n]*)[）)】\]]/g, (_, content) => {
    const trimmed = content.trim();
    if (effects.has(trimmed.toLowerCase())) return '[' + trimmed + ']';
    return action.test(trimmed) ? '' : content;
  }).replace(/[（(【\[）)】\]]/g, match => match === '[' || match === ']' ? match : '')
    .replace(/\[([^\]]*)\]|\[|\]/g, (_, content) => effects.has(content?.toLowerCase()) ? '[' + content + ']' : content || '')
    .trim();
}

function splitDialogue(value) {
  const tokens = value.match(/\[[^\]]{1,8}\]|[\s\S]/gu) || [];
  const pieces = [];
  for (let start = 0; start < tokens.length;) {
    let best = start;
    let hard = start;
    let count = 0;
    while (hard < tokens.length && count + Array.from(tokens[hard]).length <= 75) {
      count += Array.from(tokens[hard]).length;
      hard++;
      if (/[。！？!?；;，,：:\s]$/u.test(tokens[hard - 1]) && count >= 30) best = hard;
    }
    const end = hard === tokens.length || best === start ? hard : best;
    const piece = tokens.slice(start, end).join('').trim();
    if (piece) pieces.push(piece);
    start = end;
  }
  return pieces;
}

function reviewStoryboard(article, storyboard, suggestions = []) {
  const cast = storyboard.cast.map(role => ({ ...role }));
  const names = new Map(cast.map(role => [canonical(role.name), role.name]));
  const ai = new Map(suggestions.filter(item => item && typeof item.id === 'string').map(item => [item.id, item.speaker]));
  const known = new Set(cast.map(role => role.name));
  const fallback = '旁白';
  const summary = { split: 0, missing: 0, directions: 0, roles: 0, examples: [] };
  const example = message => { if (summary.examples.length < 12) summary.examples.push(message); };
  const shots = [];
  for (const [index, shot] of storyboard.shots.entries()) {
    const original = shot.text;
    const text = cleanDialogue(original);
    if (text !== original) {
      summary.directions++;
      example('第 ' + (index + 1) + ' 镜清理括号或舞台提示');
    }
    if (!text) continue;
    const proposed = ai.get(shot.id);
    const speaker = (known.has(proposed) && proposed) || names.get(canonical(shot.speaker)) || fallback;
    if (speaker !== shot.speaker) {
      summary.roles++;
      example('第 ' + (index + 1) + ' 镜角色：' + shot.speaker + ' → ' + speaker);
    }
    const parts = splitDialogue(text);
    if (parts.length > 1) {
      summary.split++;
      example('第 ' + (index + 1) + ' 镜拆为 ' + parts.length + ' 镜');
    }
    const edited = parts.length !== 1 || text !== original || speaker !== shot.speaker;
    for (const [i, part] of parts.entries()) {
      shots.push({ ...shot, id: edited ? randomUUID() : shot.id, text: part, speaker,
        pauseMs: i === parts.length - 1 ? shot.pauseMs : Math.min(shot.pauseMs, 250) });
    }
  }

  // Recover literal source omissions near the next known passage. Strip speaker
  // prefixes and punctuation before matching against the reviewed narration.
  const positions = [];
  let combined = '';
  for (const shot of shots) {
    positions.push(combined.length);
    combined += canonical(shot.text);
  }
  const recovered = new Map();
  let lastMatch = 0;
  let pending = [];
  let nextKnown = 0;
  function insertPending(index) {
    if (!pending.length) return;
    recovered.set(index, [...(recovered.get(index) || []), ...pending]);
    pending = [];
  }
  for (const paragraph of article.split(/\r?\n+/)) {
    const prefix = /^([^：:\s，。！？]{1,16})[：:]/u.exec(paragraph.trim());
    const namedSpeaker = prefix && names.get(canonical(prefix[1]));
    const source = cleanDialogue(namedSpeaker ? paragraph.trim().slice(prefix[0].length) : paragraph.trim());
    const sentences = source.match(/[^。！？.!?]+[。！？.!?]*|[。！？.!?]+/gu) || [];
    for (const sentence of sentences) {
      for (const part of splitDialogue(sentence)) {
        const search = canonical(part);
        if (!search) continue;
        const match = combined.indexOf(search, lastMatch);
        if (match !== -1) {
          while (nextKnown + 1 < positions.length && positions[nextKnown + 1] <= match) nextKnown++;
          insertPending(nextKnown);
          lastMatch = match + search.length;
        } else if (!combined.includes(search)) {
          summary.missing++;
          example('补回原文：' + Array.from(part).slice(0, 35).join(''));
          pending.push({ id: randomUUID(), scene: '补回原文', text: part, speaker: namedSpeaker || fallback,
            instruction: '', cfgScale: 1.6, pauseMs: 550 });
        }
      }
    }
  }
  insertPending(shots.length);
  const merged = [];
  for (let i = 0; i <= shots.length; i++) {
    if (recovered.has(i)) merged.push(...recovered.get(i));
    if (shots[i]) merged.push(shots[i]);
  }
  if (merged.length > maximumShots) {
    throw Object.assign(new Error('质检结果超过 1000 镜，请将原稿分成两个工程后重试。'), { status: 400 });
  }
  if (merged.some(shot => shot.speaker === fallback) && !known.has(fallback)) {
    cast.push({ name: fallback, voiceId: '', voiceDesign: '自然清晰的旁白' });
  }
  return {
    summary, board: { ...storyboard, cast, shots: merged.map((shot, index) => ({ ...shot, index: index + 1 })) }
  };
}

module.exports = { reviewStoryboard };
