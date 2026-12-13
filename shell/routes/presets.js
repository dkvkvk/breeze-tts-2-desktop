'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { json, readBody } = require('./http-utils');

// Legacy presets carry only name + instruction. Lab presets can also reproduce a take.
function validDesignOptions(body) {
  return (body.cfgScale === undefined || (Number.isFinite(body.cfgScale) && body.cfgScale >= 1 && body.cfgScale <= 3.5)) &&
    (body.temperature === undefined || (Number.isFinite(body.temperature) && body.temperature >= 0 && body.temperature <= 2)) &&
    (body.seed === undefined || (Number.isInteger(body.seed) && body.seed >= 0 && body.seed <= 2147483647));
}

function readDesignPresets(file) {
  try {
    const presets = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(presets) || !presets.every(preset =>
      preset && typeof preset.name === 'string' && typeof preset.instruction === 'string' && validDesignOptions(preset))) {
      throw new Error('预设文件格式无效');
    }
    return presets;
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

function writeDesignPresets(file, presets) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(presets, null, 2) + '\n', 'utf8');
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function readCastSheets(file) {
  try {
    const sheets = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(sheets)) throw new Error('剧组表格式无效');
    return sheets.filter(s => s && typeof s.name === 'string' && Array.isArray(s.roles));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}


module.exports = function createRoutes({ backend }) {
  return async (req, res, url) => {
    const p = url.pathname;
    if (p === '/local/design-presets') {
      const file = path.join(backend.getPaths().dataRoot, 'design-presets.json');
      if (req.method === 'GET') return json(res, readDesignPresets(file));
      if (req.method === 'POST') {
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
          return json(res, { error: '预设必须使用 JSON 格式' }, 415);
        }
        const raw = await readBody(req);
        let body;
        try { body = JSON.parse(raw); }
        catch (e) { return json(res, { error: '预设格式无效' }, 400); }
        const name = typeof body?.name === 'string' ? body.name.trim() : '';
        const instruction = typeof body?.instruction === 'string' ? body.instruction.trim() : '';
        if (!name || name.length > 60) return json(res, { error: '请输入 1–60 字的预设名称' }, 400);
        if (!instruction || instruction.length > 8192) {
          return json(res, { error: '请输入 1–8192 字的音色描述' }, 400);
        }
        if (!validDesignOptions(body)) return json(res, { error: '试音参数超出范围。' }, 400);
        const presets = readDesignPresets(file);
        if (presets.some(preset => preset.name === name)) {
          return json(res, { error: '已有同名预设，请换一个名称' }, 409);
        }
        const { cfgScale, temperature, seed } = body;
        presets.push({ name, instruction, cfgScale, temperature, seed });
        writeDesignPresets(file, presets);
        return json(res, presets, 201);
      }
      if (req.method === 'DELETE') {
        const name = url.searchParams.get('name');
        const presets = readDesignPresets(file);
        const remaining = presets.filter(preset => preset.name !== name);
        if (remaining.length === presets.length) return json(res, { error: '找不到该预设' }, 404);
        writeDesignPresets(file, remaining);
        return json(res, remaining);
      }
      return json(res, { error: '不支持的请求方法' }, 405);
    }
    if (p === '/local/cast-sheets') {
      const file = path.join(backend.getPaths().dataRoot, 'cast-sheets.json');
      if (req.method === 'GET') return json(res, readCastSheets(file));
      if (req.method === 'POST') {
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
          return json(res, { error: '剧组表必须使用 JSON 格式' }, 415);
        }
        const raw = await readBody(req);
        let body;
        try { body = JSON.parse(raw); }
        catch (e) { return json(res, { error: '剧组表格式无效' }, 400); }
        const name = typeof body?.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > 60) return json(res, { error: '请输入 1–60 字的剧组表名称' }, 400);
        if (!Array.isArray(body?.roles) || !body.roles.length || body.roles.length > 64) {
          return json(res, { error: '剧组表至少需要 1 个角色，最多 64 个' }, 400);
        }
        const roles = [];
        const seen = new Set();
        for (const r of body.roles) {
          const rn = typeof r?.name === 'string' ? r.name.trim() : '';
          const vid = typeof r?.voiceId === 'string' ? r.voiceId.trim() : '';
          const inst = typeof r?.instruction === 'string' ? r.instruction.trim() : '';
          if (!rn || rn.length > 32 || vid.length > 512 || inst.length > 8192 || seen.has(rn)) {
            return json(res, { error: '剧组表中的角色条目无效或重复' }, 400);
          }
          seen.add(rn);
          roles.push({ name: rn, voiceId: vid, instruction: inst });
        }
        const sheets = readCastSheets(file);
        const existingIdx = sheets.findIndex(s => s.name === name);
        if (existingIdx >= 0) sheets[existingIdx] = { name, roles };
        else sheets.push({ name, roles });
        writeDesignPresets(file, sheets);
        return json(res, sheets, existingIdx >= 0 ? 200 : 201);
      }
      if (req.method === 'DELETE') {
        const name = url.searchParams.get('name');
        const sheets = readCastSheets(file);
        const remaining = sheets.filter(s => s.name !== name);
        if (remaining.length === sheets.length) return json(res, { error: '找不到该剧组表' }, 404);
        writeDesignPresets(file, remaining);
        return json(res, remaining);
      }
      return json(res, { error: '不支持的请求方法' }, 405);
    }
    return json(res, { error: '接口或请求方法不受支持。' }, 404);
  };
};

module.exports.validDesignOptions = validDesignOptions;
