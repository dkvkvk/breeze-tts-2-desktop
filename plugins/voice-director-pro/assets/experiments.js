'use strict';

const maxSeed = 2147483647;
const moods = [
  { tag: '沉稳克制', extra: '语气沉稳克制，节奏偏慢' },
  { tag: '温暖亲切', extra: '语气温暖亲切，语速略慢' },
  { tag: '紧张急促', extra: '语气紧张压迫，语速略快' },
  { tag: '俏皮轻快', extra: '语气俏皮轻快，抑扬顿挫明显' }
];

export function parseSeeds(value) {
  const text = value.trim();
  if (!text) return [];
  if (text.length > 80) throw new Error('请填写 2–4 个不同的整数种子。');
  const parts = text.split(/[\s,，、]+/u);
  const values = parts.map(Number);
  if (parts.length < 2 || parts.length > 4 || parts.some((part, i) => !/^\d{1,10}$/.test(part) || values[i] > maxSeed) ||
      new Set(values).size !== values.length) {
    throw new Error('请填写 2–4 个不同的整数种子（0–2147483647）。');
  }
  return values;
}

export function buildVariants(kind, instruction, { cfgLow, cfgHigh, tempLow, tempHigh, matrixSeed = 42, seeds = '' } = {}, rng = Math.random) {
  if (kind === 'matrix') {
    const range = (number, min, max) => Number.isFinite(number) && number >= min && number <= max;
    if (!range(cfgLow, 1, 3.5) || !range(cfgHigh, 1, 3.5) || cfgLow >= cfgHigh ||
        !range(tempLow, 0.05, 2) || !range(tempHigh, 0.05, 2) || tempLow >= tempHigh ||
        !Number.isInteger(matrixSeed) || !range(matrixSeed, 0, maxSeed)) {
      throw new Error('请填写递增的两档引导强度（1–3.5）、两档温度（0.05–2）与一个有效种子。');
    }
    const versions = [cfgLow, cfgHigh].flatMap(cfgScale => [tempLow, tempHigh].map(temperature => ({
      label: 'CFG ' + cfgScale.toFixed(2) + ' · 温度 ' + temperature.toFixed(2),
      inst: instruction, opts: { cfgScale, temperature, seed: matrixSeed }
    })));
    // The UI uses only the shuffled card letters until the listener reveals settings.
    for (let i = versions.length - 1; i > 0; i--) {
      const other = Math.floor(rng() * (i + 1));
      [versions[i], versions[other]] = [versions[other], versions[i]];
    }
    return versions;
  }
  if (kind === 'seeds') {
    const values = parseSeeds(seeds);
    if (!values.length) {
      const base = Math.floor(rng() * 90000) + 1000;
      values.push(base, base + 7, base + 19);
    }
    return values.map(seed => ({ label: 'Seed ' + seed, inst: instruction, opts: { cfgScale: 1.8, seed } }));
  }
  if (kind === 'moods') {
    return moods.map(({ tag, extra }) => ({ label: tag + ' · CFG 2.0', inst: instruction ? instruction + '，' + extra : extra,
      opts: { cfgScale: 2, seed: 42 } }));
  }
  return [1, 1.8, 2.4].map((cfgScale, index) => ({
    label: ['自然均衡', '指令增强', '高表现力'][index] + ' · CFG ' + cfgScale.toFixed(1),
    inst: instruction, opts: { cfgScale, seed: 42 }
  }));
}

export function samplePeaks(arrayBuffer, bins = 96) {
  const view = new DataView(arrayBuffer);
  const samples = Math.floor((view.byteLength - 44) / 2);
  const peaks = new Float32Array(Math.min(bins, Math.max(0, samples)));
  for (let i = 0; i < samples; i++) {
    const index = Math.floor(i * peaks.length / samples);
    peaks[index] = Math.max(peaks[index], Math.abs(view.getInt16(44 + i * 2, true)) / 32768);
  }
  return peaks;
}

export async function savePreset({ ask, save }, { inst, opts }) {
  const instruction = inst || await ask({
    title: '先填写音色描述', input: '文字捏声描述', value: '自然清晰的人声，语速适中', confirmText: '下一步'
  });
  if (!instruction?.trim()) return false;
  const name = await ask({ title: '保存为文字捏声预设', input: '预设名称', value: '声音实验室预设', confirmText: '保存预设' });
  if (!name?.trim()) return false;
  await save({ name: name.trim().slice(0, 60), instruction: instruction.trim(), ...opts });
  return true;
}

export function quickPayload(text, voiceId, { inst, opts }) {
  return { text, instruction: inst, voiceId, ...opts };
}
