'use strict';

const BreezeLongform = (() => {
  const sampleRate = 24000;
  const maxChars = 12000;
  const maxDraftBytes = 128 * 1024;
  const maxPieces = 200;
  const pieceLength = 100;
  const latinPieceLength = 240;
  const maxSamples = 20 * 60 * sampleRate;

  function lineBudget(chars) {
    let latin = 0;
    let cjk = 0;
    for (const ch of chars) {
      if (/[A-Za-z]/.test(ch)) latin++;
      else if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(ch)) cjk++;
    }
    return latin > 0 && latin >= cjk * 3 ? latinPieceLength : pieceLength;
  }

  function splitScript(script, { textLimit = maxChars, pieceLimit = maxPieces } = {}) {
    if (script.length > textLimit) throw new Error('一次最多处理 ' + textLimit + ' 字，请拆成几次生成。');
    const pieces = [];
    for (const line of script.split(/\r\n?|\n/)) {
      const chars = Array.from(line.trim());
      const budget = lineBudget(chars);
      let start = 0;
      while (start < chars.length) {
        let end = Math.min(start + budget, chars.length);
        if (end < chars.length) {
          const minimum = start + Math.floor(budget / 2);
          for (const boundary of [/[。！？!?；;…]/u, /(?<=\.)(?=\s|$)/u, /[，、,:：]/u, /\s/u]) {
            let index = end - 1;
            while (index >= minimum) {
              if (boundary.source.startsWith('(?<=')) {
                if (chars[index] === '.' && (index + 1 >= chars.length || /\s/.test(chars[index + 1]))) break;
              } else if (boundary.test(chars[index])) {
                break;
              }
              index--;
            }
            if (index >= minimum) {
              end = index + 1;
              break;
            }
          }
        }
        const text = chars.slice(start, end).join('').trim();
        if (text) pieces.push(text);
        if (pieces.length > pieceLimit) throw new Error('分段超过 ' + pieceLimit + ' 段，请拆成几次生成。');
        start = end;
      }
    }
    return pieces;
  }

  // Match each old take at most once, in reading order. Adjacent lines break
  // ties between repeated sentences without sacrificing a longer match.
  function alignSegments(before, after) {
    const n = before.length, m = after.length;
    const scores = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    const weight = 2 * Math.min(n, m) + 1;
    function match(i, j) {
      if (before[i].text !== after[j].text) return 0;
      return weight + Number(before[i - 1]?.text === after[j - 1]?.text) +
        Number(before[i + 1]?.text === after[j + 1]?.text) + scores[i + 1][j + 1];
    }
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        scores[i][j] = Math.max(scores[i + 1][j], scores[i][j + 1], match(i, j));
      }
    }
    const indices = Array(m).fill(-1);
    for (let i = 0, j = 0; i < n && j < m && scores[i][j];) {
      if (scores[i][j] === match(i, j)) indices[j++] = i++;
      else if (scores[i][j] === scores[i + 1][j]) i++;
      else j++;
    }
    return indices;
  }

  function createJob(pieces, pauseMs) {
    return { pieces, gapSamples: pauseMs * sampleRate / 1000, completed: [], samples: 0 };
  }

  function draftSettings(draft) {
    if (typeof draft?.text !== 'string' || typeof draft.instruction !== 'string' ||
      draft.instruction.length > 8192 || typeof draft.voiceId !== 'string' || draft.voiceId.length > 512 ||
      ![0, 250, 500, 1000].includes(draft.pauseMs)) throw new Error('配音草稿的字段无效。');
    if (!splitScript(draft.text).length) throw new Error('配音草稿中没有可合成的台词。');
    const { text, instruction, voiceId, pauseMs } = draft;
    return { text, instruction, voiceId, pauseMs };
  }

  function encodeDraft(settings) {
    return JSON.stringify({ format: 'breeze-longform', version: 1, ...draftSettings(settings) }, null, 2) + '\n';
  }

  function decodeDraft(content) {
    let draft;
    try { draft = JSON.parse(content); }
    catch (error) { throw new Error('无法读取配音草稿，请选择由 Breeze 导出的 JSON 文件。'); }
    if (draft?.format !== 'breeze-longform' || draft.version !== 1) throw new Error('不支持的配音草稿格式。');
    return draftSettings(draft);
  }

  async function readPcm(response, remaining, signal) {
    if (!response.ok) {
      const detail = (await response.text()).trim().slice(0, 240);
      throw new Error('推理服务返回 ' + response.status + (detail ? '：' + detail : '。'));
    }
    if (!response.body || !/^audio\/pcm(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel().catch(() => {});
      throw new Error('推理服务没有返回 PCM 音频。');
    }
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    let ended = false;
    try {
      while (!ended) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        ended = done;
        if (done) break;
        bytes += value.byteLength;
        if (bytes > remaining * 2) throw new Error('本次音频已达到 20 分钟上限，请分批生成。');
        chunks.push(value);
      }
    } finally {
      if (!ended) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (!bytes || bytes % 2 !== 0) throw new Error('收到的 PCM 音频为空或不完整。');
    return { chunks, samples: bytes / 2 };
  }

  async function runJob(job, request, signal, progress) {
    for (let index = job.completed.length; index < job.pieces.length; index++) {
      signal.throwIfAborted();
      const start = job.samples + (index ? job.gapSamples : 0);
      if (start >= maxSamples) throw new Error('本次音频已达到 20 分钟上限，请分批生成。');
      progress(index);
      const response = await request(job.pieces[index], signal);
      const clip = await readPcm(response, maxSamples - start, signal);
      signal.throwIfAborted();
      job.completed.push({ ...clip, start, text: job.pieces[index] });
      job.samples = start + clip.samples;
      progress(null);
    }
  }

  function wavHeader(bytes) {
    const buf = new ArrayBuffer(44);
    const header = new DataView(buf);
    header.setUint32(0, 0x52494646); // RIFF
    header.setUint32(4, bytes + 36, true);
    header.setUint32(8, 0x57415645); // WAVE
    header.setUint32(12, 0x666d7420); // fmt
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, sampleRate, true);
    header.setUint32(28, sampleRate * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    header.setUint32(36, 0x64617461); // data
    header.setUint32(40, bytes, true);
    return new Uint8Array(buf);
  }

  function concatInt16(chunks, samples) {
    const raw = new Uint8Array(samples * 2);
    let offset = 0;
    for (const chunk of chunks) {
      raw.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new Int16Array(raw.buffer, raw.byteOffset, samples);
  }

  function processClip(clip, options = {}) {
    const trimSilence = Boolean(options.trimSilence);
    const normalize = Boolean(options.normalize);
    const fadeMs = Number(options.fadeMs) || 0;
    if (!trimSilence && !normalize && fadeMs <= 0) return clip;

    let pcm = concatInt16(clip.chunks, clip.samples);
    if (!pcm.length) return clip;

    // 1. Trim excessive leading / trailing silence while keeping natural breath padding.
    if (trimSilence && pcm.length > sampleRate * 0.12) {
      const frame = Math.floor(sampleRate * 0.01); // 10ms = 240 samples
      const pad = Math.floor(sampleRate * 0.04);   // 40ms breath margin
      const threshold = 0.006;                     // ~ -44 dBFS
      let firstActive = -1;
      let lastActive = -1;
      for (let i = 0; i + frame <= pcm.length; i += frame) {
        let sumSq = 0;
        for (let j = i; j < i + frame; j++) {
          const s = pcm[j] / 32768;
          sumSq += s * s;
        }
        if (Math.sqrt(sumSq / frame) >= threshold) {
          if (firstActive < 0) firstActive = i;
          lastActive = i + frame;
        }
      }
      if (firstActive >= 0 && lastActive > firstActive) {
        const start = Math.max(0, firstActive - pad);
        const end = Math.min(pcm.length, lastActive + pad);
        if (end - start >= Math.floor(sampleRate * 0.08)) {
          pcm = pcm.slice(start, end);
        }
      }
    }

    // 2. Gentle RMS loudness leveling with soft-knee peak limiting.
    if (normalize && pcm.length) {
      let sumSq = 0;
      for (let i = 0; i < pcm.length; i++) {
        const s = pcm[i] / 32768;
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / pcm.length);
      if (rms > 0.003) {
        const targetRms = 0.115; // ~ -18.8 dBFS
        const gain = Math.max(0.5, Math.min(2.5, targetRms / rms));
        if (Math.abs(gain - 1) > 0.02) {
          const knee = 0.80;
          const ceiling = 0.89; // ~ -1.0 dBFS headroom
          const headroom = ceiling - knee;
          for (let i = 0; i < pcm.length; i++) {
            let x = (pcm[i] / 32768) * gain;
            const abs = Math.abs(x);
            if (abs > knee) {
              x = Math.sign(x) * (knee + headroom * Math.tanh((abs - knee) / headroom));
            }
            const scaled = Math.round(x * 32767);
            pcm[i] = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
          }
        }
      }
    }

    // 3. Raised-cosine edge fade-in / fade-out to eliminate clicks at splice points.
    if (fadeMs > 0 && pcm.length > 4) {
      const fadeSamples = Math.min(Math.floor(sampleRate * fadeMs / 1000), Math.floor(pcm.length / 4));
      for (let i = 0; i < fadeSamples; i++) {
        const w = 0.5 - 0.5 * Math.cos(Math.PI * i / fadeSamples);
        pcm[i] = Math.round(pcm[i] * w);
        const tail = pcm.length - 1 - i;
        pcm[tail] = Math.round(pcm[tail] * w);
      }
    }

    return {
      ...clip,
      chunks: [new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)],
      samples: pcm.length
    };
  }

  function processTimeline(completed, gapSamples, options = {}) {
    const processed = [];
    let samples = 0;
    const hasTurnGap = Number.isInteger(options.turnGapSamples) && options.turnGapSamples >= 0;
    const smartPacing = Boolean(options.smartPacing);
    for (let i = 0; i < completed.length; i++) {
      const prev = i > 0 ? completed[i - 1] : null;
      const clip = processClip(completed[i], options);
      let gapBefore = 0;
      if (i > 0) {
        const speakerChanged = Boolean(prev.speakerId && clip.speakerId && prev.speakerId !== clip.speakerId);
        if (hasTurnGap && speakerChanged) {
          gapBefore = options.turnGapSamples;
        } else if (smartPacing && gapSamples > 0 && speakerChanged) {
          // Narration lead-in ending with a colon ("林夏追问道：") flows tightly into dialogue.
          const isCueLeadIn = /[:：]\s*$/.test(String(prev.text || ''));
          gapBefore = isCueLeadIn
            ? Math.min(gapSamples, Math.round(sampleRate * 0.2))
            : Math.min(Math.round(sampleRate * 1.2), Math.round(gapSamples * 1.15));
        } else {
          gapBefore = gapSamples;
        }
      }
      const start = samples + gapBefore;
      processed.push({ ...clip, start, gapBefore });
      samples = start + clip.samples;
    }
    return { completed: processed, gapSamples, samples };
  }

  function wav(completed, gapSamples) {
    const defaultGap = gapSamples > 0 ? new Uint8Array(gapSamples * 2) : null;
    const gapCache = new Map();
    if (defaultGap) gapCache.set(gapSamples, defaultGap);
    const data = [];
    let bytes = 0;
    for (let i = 0; i < completed.length; i++) {
      const clip = completed[i];
      if (i > 0) {
        const gSamples = clip.gapBefore ?? gapSamples;
        if (gSamples > 0) {
          let gap = gapCache.get(gSamples);
          if (!gap) {
            gap = new Uint8Array(gSamples * 2);
            gapCache.set(gSamples, gap);
          }
          data.push(gap);
          bytes += gap.length;
        }
      }
      for (const chunk of clip.chunks) data.push(chunk);
      bytes += clip.samples * 2;
    }
    return new Blob([wavHeader(bytes)].concat(data), { type: 'audio/wav' });
  }

  function timestamp(ms) {
    const pad = (value, width = 2) => String(value).padStart(width, '0');
    return pad(Math.floor(ms / 3600000)) + ':' + pad(Math.floor(ms / 60000) % 60) + ':' +
      pad(Math.floor(ms / 1000) % 60) + ',' + pad(ms % 1000, 3);
  }

  function splitSubtitleText(text, maxLineChars) {
    const chars = Array.from(String(text || '').trim());
    if (!maxLineChars || chars.length <= maxLineChars) return [chars.join('')];
    const parts = [];
    let start = 0;
    while (start < chars.length) {
      const remaining = chars.length - start;
      let end = Math.min(start + maxLineChars, chars.length);
      if (end < chars.length) {
        const minBreak = start + Math.max(2, Math.floor(maxLineChars * 0.25));
        let found = false;
        for (const boundary of [/[。！？!?；;…]/u, /[，、,:：]/u, /\s/u]) {
          let index = end - 1;
          while (index >= minBreak && !boundary.test(chars[index])) index--;
          if (index >= minBreak) {
            end = index + 1;
            found = true;
            break;
          }
        }
        // Avoid leaving an awkward 1-3 character orphan tail on hard splits.
        if (!found && remaining <= maxLineChars * 2 && (chars.length - end) < 4) {
          end = start + Math.ceil(remaining / 2);
        }
      }
      const line = chars.slice(start, end).join('').trim();
      if (line) parts.push(line);
      start = end;
    }
    return parts.length ? parts : [chars.join('')];
  }

  function srt(completed, options = {}) {
    const maxLineChars = Number(options?.maxLineChars) || 0;
    const cues = [];
    for (const clip of completed) {
      const startMs = Math.floor(clip.start * 1000 / sampleRate);
      const endMs = Math.max(startMs + 1, Math.floor((clip.start + clip.samples) * 1000 / sampleRate));
      const lines = maxLineChars > 0 ? splitSubtitleText(clip.text, maxLineChars) : [clip.text];
      if (lines.length === 1) {
        cues.push([cues.length + 1, timestamp(startMs) + ' --> ' + timestamp(endMs), lines[0]].join('\r\n'));
        continue;
      }
      const weights = lines.map(line => Math.max(1, Array.from(line.replace(/[\s，。！？、；：,.!?;:]/gu, '')).length));
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      const totalDur = Math.max(lines.length, endMs - startMs);
      let cursorMs = startMs;
      let usedWeight = 0;
      for (let i = 0; i < lines.length; i++) {
        usedWeight += weights[i];
        const nextMs = i === lines.length - 1
          ? Math.max(cursorMs + 1, endMs)
          : Math.max(cursorMs + 1, Math.min(endMs - (lines.length - 1 - i), startMs + Math.round(totalDur * usedWeight / totalWeight)));
        cues.push([cues.length + 1, timestamp(cursorMs) + ' --> ' + timestamp(nextMs), lines[i]].join('\r\n'));
        cursorMs = nextMs;
      }
    }
    return cues.join('\r\n\r\n') + '\r\n';
  }

  return {
    sampleRate, maxChars, maxDraftBytes, maxSamples,
    splitScript, alignSegments, splitSubtitleText, createJob, runJob,
    wavHeader, processClip, processTimeline, wav, srt, readPcm, encodeDraft, decodeDraft
  };
})();

if (typeof module === 'object') module.exports = BreezeLongform;
