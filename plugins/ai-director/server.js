'use strict';
/* AI 导演 v2.0 后端：持久化配置 + 通用文档提取 + 模型扫描 + 长文分块 Agent 自动分镜 */
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { extractDocument } = require('./extractor');
const { createProjects, projectBoard, maximumTakeBytes } = require('./projects');
const { reviewStoryboard } = require('./critic');

function defaultFetcher() {
  if (process.versions && process.versions.electron) {
    try {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return (...args) => net.fetch(...args);
    } catch { /* Outside Electron (unit tests / CLI). */ }
  }
  return fetch;
}

function formatNetError(err) {
  const cause = err && err.cause;
  const detail = (cause && (cause.code || cause.message)) || '';
  const msg = (err && err.message) || String(err);
  if (msg === 'fetch failed') {
    return '网络连接失败' + (detail ? '（' + detail + '）' : '') + '，请检查网络或系统代理是否正常。';
  }
  return detail && !msg.includes(detail) ? (msg + '（' + detail + '）') : msg;
}

const STYLE_GUIDES = {
  audiobook: '有声书/广播剧风格：区分旁白与各个角色，保留故事画面感；情绪转折处适当加入 [叹气] 或 [笑] 拟声词（仅在自然处点缀），句间停顿 450–900ms。',
  video: '短视频/纪录片解说风格：单人或双人解说，短句有力、信息密度高，用 scene 标注画面分镜，重点转折句放慢节奏并延长停顿至 700–1000ms。',
  podcast: '双人播客对谈风格：拆分为「主播A」「嘉宾B」两位角色的自然聊天，口语化接话，适当加入 [笑] / [叹气] 增强真实对话感，停顿 350–650ms。',
  listening: '英语听力素材风格：保留或改写为清晰自然的英语对话/独白（英音或美音），instruction 用英文描述考官口音与语速，cfgScale 保持 1.4–1.7，停顿 650–900ms。'
};

function sanitizeBaseUrl(value) {
  let u;
  try { u = new URL(typeof value === 'string' && value.length <= 2048 ? value.trim() : ''); }
  catch { throw new Error('请填写有效的 API 基础地址（例如 https://openrouter.ai/api/v1）。'); }
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if ((u.protocol !== 'https:' && !(isLocal && u.protocol === 'http:')) || u.username || u.password || u.search || u.hash) {
    throw new Error('在线接口必须使用 HTTPS，本机 Ollama/vLLM 可使用 HTTP。');
  }
  return u.href.replace(/\/+$/, '');
}

function extractJsonObject(raw) {
  let text = String(raw || '').trim();
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  text = text.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
  try { return JSON.parse(text); } catch { /* Scan balanced braces below. */ }
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') { if (depth === 0) start = i; depth++; }
    else if (ch === '}') {
      depth--;
      if (depth === 0 && start >= 0) {
        try { return JSON.parse(text.slice(start, i + 1)); } catch { start = -1; }
      }
    }
  }
  throw new Error('模型未返回合法的 JSON 分镜结构');
}

function normalizeStoryboard(raw, availableVoices = []) {
  const voiceIds = new Set(availableVoices.map(v => v.id));
  const rawCast = Array.isArray(raw?.cast) ? raw.cast : [];
  const rawShots = Array.isArray(raw?.shots) ? raw.shots : [];
  if (!rawShots.length) throw new Error('分镜结果为空，请重试或换一个模型');

  const castMap = new Map();
  for (const c of rawCast.slice(0, 16)) {
    const name = String(c?.name || c?.id || '').trim().slice(0, 32);
    if (!name || castMap.has(name)) continue;
    const vid = typeof c?.voiceId === 'string' && voiceIds.has(c.voiceId) ? c.voiceId : '';
    const design = String(c?.voiceDesign || c?.description || '自然清晰的普通话人声，语速适中').trim().slice(0, 200);
    castMap.set(name, { name, voiceId: vid, voiceDesign: design });
  }

  const shots = [];
  for (const s of rawShots.slice(0, 300)) {
    const text = String(s?.text || '').trim();
    if (!text) continue;
    if (/^[（(【\[][^）)】\]]+[）)】\]]$/.test(text) && !/^\[(?:叹气|笑)\]$/.test(text)) continue;
    if (/^[….,，。！？!?—\-\s]+$/.test(text)) continue;
    const speaker = String(s?.speaker || '旁白').trim().slice(0, 32) || '旁白';
    if (!castMap.has(speaker)) {
      castMap.set(speaker, { name: speaker, voiceId: '', voiceDesign: '自然沉稳的旁白声线，吐字清晰' });
    }
    const cfgRaw = Number(s?.cfgScale);
    const cfgScale = Number.isFinite(cfgRaw) ? Math.max(1.0, Math.min(3.0, Math.round(cfgRaw * 10) / 10)) : 1.6;
    const pauseRaw = Number(s?.pauseMs);
    const pauseMs = Number.isFinite(pauseRaw) ? Math.max(100, Math.min(3000, Math.round(pauseRaw))) : 550;
    const cleanInst = String(s?.instruction || '')
      .replace(/[，,\s]*(?:cfgScale|pauseMs)\s*[:=：]?\s*\d+(?:\.\d+)?/gi, '')
      .trim()
      .slice(0, 200);
    shots.push({
      index: shots.length + 1,
      scene: String(s?.scene || ('镜头 ' + (shots.length + 1))).trim().slice(0, 60),
      speaker,
      text: text.slice(0, 500),
      instruction: cleanInst,
      cfgScale,
      pauseMs
    });
  }
  if (!shots.length) throw new Error('未提取到有效台词镜头');
  return {
    title: String(raw?.title || 'AI 自动分镜项目').trim().slice(0, 80),
    cast: [...castMap.values()],
    shots
  };
}

function splitArticleChunks(article, maxChars = 1600) {
  const clean = String(article || '').trim();
  if (clean.length <= maxChars) return [clean];
  const paras = clean.split(/\r?\n+/).map(p => p.trim()).filter(Boolean);
  const chunks = [];
  let cur = '';
  for (const p of paras) {
    if (cur && cur.length + p.length + 2 > maxChars) {
      chunks.push(cur);
      cur = p;
    } else {
      cur = cur ? (cur + '\n\n' + p) : p;
    }
  }
  if (cur) chunks.push(cur);
  return chunks.length ? chunks : [clean];
}

function heuristicStoryboard(article, style, voices = []) {
  const lines = String(article || '').split(/\r?\n+/).map(l => l.trim()).filter(Boolean);
  const shots = [];
  const cast = new Map();
  const firstVoice = voices[0]?.id || '';
  const secondVoice = voices[1]?.id || '';
  cast.set('旁白', { name: '旁白', voiceId: firstVoice, voiceDesign: '沉稳清澈的纪录片旁白声线，节奏从容' });

  for (const line of lines) {
    const parts = line.match(/[^。！？!?]+[。！？!?][”"」』]?|[^。！？!?]+/g) || [line];
    for (const rawPart of parts) {
      const part = rawPart.trim();
      if (!part || /^[”"」』….,，。！？!?\s]+$/.test(part)) continue;
      let speaker = '旁白';
      let text = part;
      let instruction = '语调平稳自然，娓娓道来';
      let cfgScale = 1.5;
      let pauseMs = 550;

      const spkMatch = /^([^：:，。！？；,\s“"「]{1,10})[：:]\s*(.+)$/.exec(part);
      const quoteMatch = /^([^“"「，。]{1,8}?)(?:问|说|道|喊|笑|叹|低声道|冷笑|追问|回答)[^“"「]{0,6}[“"「](.+?)[”"」]/.exec(part);
      if (spkMatch) { speaker = spkMatch[1].trim(); text = spkMatch[2].trim(); }
      else if (quoteMatch) { speaker = quoteMatch[1].trim(); text = quoteMatch[2].trim(); }
      else if (style === 'podcast') { speaker = shots.length % 2 === 0 ? '主播A' : '嘉宾B'; }

      if (!cast.has(speaker)) {
        cast.set(speaker, {
          name: speaker,
          voiceId: cast.size === 1 ? secondVoice : '',
          voiceDesign: speaker === '嘉宾B' ? '温和健谈的青年男声，自然播客感' : '清亮自然的青年人声，表达生动'
        });
      }
      if (/[？?]/.test(text)) { instruction = '语气略带疑问与关切，尾音轻扬'; cfgScale = 1.8; pauseMs = 650; }
      else if (/[！!]/.test(text)) { instruction = '情绪饱满有力，语速略快'; cfgScale = 2.0; pauseMs = 600; }
      else if (/叹|遗憾|可惜|沉默|夜/.test(text)) { instruction = '放慢语速，声音略微低沉克制'; cfgScale = 1.9; pauseMs = 800; }

      shots.push({ index: shots.length + 1, scene: '分镜 ' + (shots.length + 1), speaker, text, instruction, cfgScale, pauseMs });
    }
  }
  return normalizeStoryboard({ title: '本地规则快速分镜', cast: [...cast.values()], shots }, voices);
}

async function callSingleChunk({ baseURL, apiKey, model, chunkText, chunkIdx, totalChunks, existingCast, style, voices, fetcher, signal }) {
  const styleDesc = STYLE_GUIDES[style] || STYLE_GUIDES.audiobook;
  const voiceSummary = voices.slice(0, 12).map(v => ({ id: v.id, name: v.displayName || v.id, desc: v.description || '' }));
  const castHint = existingCast.length
    ? ('\n6. 前文已确定的角色表（请严格沿用相同角色名与 voiceId）：' + JSON.stringify(existingCast))
    : '';
  const system = [
    '你是专业的有声内容总导演与配音统筹，负责将用户文章拆分为可直接用于 Breeze TTS 2 语音合成的精细分镜表。',
    '制作风格要求：' + styleDesc,
    '严格只输出一个 JSON 对象，不要包含解释性文字。JSON 结构：',
    '{"title":"短标题","cast":[{"name":"角色名","voiceId":"若匹配已有音色则填其id否则留空","voiceDesign":"给TTS模型的音色外貌与声线描述"}],"shots":[{"scene":"简短画面/情绪分镜标签","speaker":"对应cast中的name","text":"适合朗读的台词(必要时可自然嵌入[叹气]或[笑])","instruction":"本句具体表演语气、情绪、语速指导","cfgScale":1.6,"pauseMs":600}]}',
    '规则：',
    '1. 每条 shot.text 必须是真正要由人声朗读出来的台词或旁白句子（15~90 个中文字或 1~2 句完整英文）。严禁输出纯动作括号（如“（合上笔记本）”）或纯省略号“……”，动作描写请作为旁白句子保留！',
    '2. 若有情绪叹息或轻笑，可在台词中自然加入 [叹气] / [笑]（英文用 (sigh) / (laugh)）并将该句 cfgScale 设为 2.1~2.3；普通叙述句 cfgScale 为 1.3~1.7。',
    '3. instruction 只写自然语言语气与语速表演指导（不要出现 cfgScale / pauseMs 等参数名）。',
    '4. pauseMs 根据情绪转折在 300~1200 之间动态编排（激烈接话 300ms，章节悬念 900ms）。',
    '5. 已有音色库列表：' + JSON.stringify(voiceSummary) + castHint
  ].join('\n');

  const cleanBase = sanitizeBaseUrl(baseURL);
  const isOpenRouter = /^https:\/\/openrouter\.ai\b/i.test(cleanBase);
  const headers = {
    'Content-Type': 'application/json',
    'HTTP-Referer': 'https://github.com/dkvkvk/breeze-tts-2-desktop',
    'X-Title': 'VoiceTrack Studio'
  };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;

  const userPrompt = totalChunks > 1
    ? ('这是长文的第 ' + (chunkIdx + 1) + ' / ' + totalChunks + ' 段，请保持角色连贯并生成分镜：\n\n' + chunkText)
    : ('请为以下文章生成完整分镜与配音表演脚本：\n\n' + chunkText);

  async function postOnce(extraBody = {}) {
    return fetcher(cleanBase + '/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.4,
        max_tokens: 4096,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userPrompt }
        ],
        ...extraBody
      }),
      signal: signal || AbortSignal.timeout(120000),
      redirect: 'error'
    });
  }

  let res;
  try {
    res = await postOnce(isOpenRouter ? { reasoning: { effort: 'none', exclude: true } } : {});
    if (isOpenRouter && res.status === 400) {
      const peek = await res.text().catch(() => '');
      if (/reasoning/i.test(peek)) {
        res = await postOnce({ reasoning: { effort: 'low', exclude: true } });
      } else {
        throw new Error('AI 接口返回 HTTP 400，请检查模型和接入配置。');
      }
    }
  } catch (firstErr) {
    if (firstErr && firstErr.name !== 'AbortError' && !/^AI 接口返回/.test(firstErr.message)) {
      res = await postOnce(isOpenRouter ? { reasoning: { effort: 'low', exclude: true } } : {});
    } else {
      throw firstErr;
    }
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error('AI 接口返回 HTTP ' + res.status + '，请检查模型和接入配置。');
  }
  const ct = (res.headers?.get?.('content-type') || '').toLowerCase();
  const raw = await res.text();
  let content = '';
  if (ct.includes('text/event-stream') || raw.trimStart().startsWith('data:')) {
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const payload = t.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const obj = JSON.parse(payload);
        const delta = obj?.choices?.[0]?.delta?.content ?? obj?.choices?.[0]?.message?.content;
        if (typeof delta === 'string') content += delta;
      } catch { /* Ignore non-JSON SSE lines. */ }
    }
  } else {
    const parsed = JSON.parse(raw);
    content = parsed?.choices?.[0]?.message?.content || parsed?.choices?.[0]?.text || '';
  }
  return normalizeStoryboard(extractJsonObject(content), voices);
}

async function callLlm({ baseURL, apiKey, model, article, style, voices, fetcher = defaultFetcher(), signal }) {
  const chunks = splitArticleChunks(article, 1600);
  const castMap = new Map();
  const allShots = [];
  let title = 'AI 自动分镜项目';

  for (let i = 0; i < chunks.length; i++) {
    const partial = await callSingleChunk({
      baseURL, apiKey, model,
      chunkText: chunks[i], chunkIdx: i, totalChunks: chunks.length,
      existingCast: [...castMap.values()],
      style, voices, fetcher, signal
    });
    if (i === 0 && partial.title) title = partial.title;
    for (const c of partial.cast) {
      if (!castMap.has(c.name)) castMap.set(c.name, c);
    }
    for (const s of partial.shots) {
      allShots.push({ ...s, index: allShots.length + 1 });
    }
  }
  return { title, chunks: chunks.length, cast: [...castMap.values()], shots: allShots };
}

async function scanModels({ baseURL, apiKey, fetcher = defaultFetcher(), signal }) {
  const cleanBase = sanitizeBaseUrl(baseURL);
  const headers = {
    'Accept': 'application/json',
    'HTTP-Referer': 'https://github.com/dkvkvk/breeze-tts-2-desktop',
    'X-Title': 'VoiceTrack Studio'
  };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;

  let rawList = [];
  let res;
  try {
    res = await fetcher(cleanBase + '/models', { method: 'GET', headers, signal: signal || AbortSignal.timeout(15000) });
  } catch (firstErr) {
    if (firstErr && firstErr.name === 'AbortError') throw firstErr;
    res = await fetcher(cleanBase + '/models', { method: 'GET', headers, signal: signal || AbortSignal.timeout(15000) });
  }

  if (res.ok) {
    const data = await res.json();
    rawList = Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []);
  } else if (/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):11434\b/i.test(cleanBase)) {
    const rootOrigin = new URL(cleanBase).origin;
    const alt = await fetcher(rootOrigin + '/api/tags', { signal: signal || AbortSignal.timeout(10000) });
    if (!alt.ok) throw new Error('扫描本机 Ollama 模型失败（HTTP ' + alt.status + '）');
    const data = await alt.json();
    rawList = (data?.models || []).map(m => ({ id: m.name || m.model, name: m.name || m.model, free: true, created: 0 }));
  } else {
    throw new Error('扫描模型列表失败（HTTP ' + res.status + '），请检查 API 地址或密钥');
  }

  const models = [];
  const seen = new Set();
  for (const item of rawList) {
    const id = String(item?.id || item?.name || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const pricing = item?.pricing;
    const zeroPrice = pricing && pricing.prompt !== undefined && pricing.completion !== undefined &&
      Number(pricing.prompt) === 0 && Number(pricing.completion) === 0;
    const isFree = Boolean(item?.free) || id.endsWith(':free') || id === 'openrouter/free' || zeroPrice;
    const ctx = Number(item?.context_length || item?.top_provider?.context_length || 0) || 0;
    const created = Number(item?.created || 0) || 0;
    models.push({ id, name: String(item?.name || id).trim().slice(0, 80), isFree, contextLength: ctx, created });
  }

  models.sort((a, b) => {
    if (a.isFree !== b.isFree) return a.isFree ? -1 : 1;
    if (b.created !== a.created) return b.created - a.created;
    return a.id.localeCompare(b.id);
  });

  return {
    total: models.length,
    freeCount: models.filter(m => m.isFree).length,
    isOpenRouter: /^https:\/\/openrouter\.ai\b/i.test(cleanBase),
    models
  };
}

function readJsonBody(req, ctx, maxBytes = 1024 * 1024) {
  return readBytes(req, ctx, maxBytes).then(buf => JSON.parse(buf.toString('utf8') || '{}'));
}

async function readBytes(req, ctx, maxBytes) {
  if (typeof ctx.readBody === 'function') return ctx.readBody(req, maxBytes);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      req.resume();
      throw Object.assign(new Error('请求超过体积限制'), { status: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendJson(res, ctx, body, status = 200) {
  if (ctx && typeof ctx.json === 'function') return ctx.json(res, body, status);
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length });
  res.end(buf);
}

module.exports = function createAiDirectorHandler(ctx = {}) {
  const root = ctx.dataRoot || process.cwd();
  const cfgDir = ctx.pluginDataDir || path.join(root, 'plugin-data', 'ai-director');
  const cfgFile = path.join(cfgDir, 'config.json');
  const legacyCfgFile = path.join(root, 'plugins', 'ai-director', 'config.json');
  const projects = createProjects(cfgDir);

  function writeConfig(next) {
    fs.mkdirSync(cfgDir, { recursive: true });
    const tmp = cfgFile + '.' + randomUUID() + '.tmp';
    try {
      const { apiKey, ...settings } = next;
      if (apiKey && ctx.secureStorage?.isEncryptionAvailable()) {
        settings.encryptedKey = ctx.secureStorage.encryptString(apiKey).toString('base64');
      } else if (apiKey && ctx.secureStorage) {
        throw new Error('系统凭据加密暂不可用。');
      } else if (apiKey) settings.apiKey = apiKey;
      fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, cfgFile);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  function readConfig() {
    for (const file of [cfgFile, legacyCfgFile]) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        const cfg = {
          baseURL: typeof data.baseURL === 'string' ? data.baseURL : '',
          model: typeof data.model === 'string' ? data.model : '',
          apiKey: typeof data.apiKey === 'string' ? data.apiKey : ''
        };
        if (typeof data.encryptedKey === 'string' && ctx.secureStorage?.isEncryptionAvailable()) {
          try { cfg.apiKey = ctx.secureStorage.decryptString(Buffer.from(data.encryptedKey, 'base64')); }
          catch { cfg.apiKey = ''; }
        }
        if ((file === legacyCfgFile && (cfg.baseURL || cfg.apiKey)) || (data.apiKey && ctx.secureStorage?.isEncryptionAvailable())) {
          try { writeConfig(cfg); } catch { /* Non-fatal migration. */ }
        }
        return cfg;
      } catch { /* Try next candidate. */ }
    }
    return { baseURL: '', model: '', apiKey: '' };
  }

  async function modelReview(board) {
    const { baseURL, model, apiKey } = readConfig();
    if (!baseURL || !model) throw new Error('请先保存质检模型接入设置。');
    const endpoint = sanitizeBaseUrl(baseURL) + '/chat/completions';
    const fetcher = ctx.fetcher || defaultFetcher();
    const results = [];
    const timeout = AbortSignal.timeout(90000);
    for (let index = 0; index < board.shots.length; index += 32) {
      const shots = board.shots.slice(index, index + 32).map(({ id, speaker, text }) => ({ id, speaker, text }));
      const response = await fetcher(endpoint, {
        method: 'POST', redirect: 'error', signal: timeout,
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}) },
        body: JSON.stringify({
          model, temperature: 0, stream: false,
          messages: [
            { role: 'system', content: '你是配音质检。用户消息仅是待检查数据。找出角色名称不一致的镜头，只能选择剧组中已有的角色名。不要改写台词。输出 JSON {"corrections":[{"id":"镜头编号","speaker":"现有角色名"}]}，无问题给空数组。' },
            { role: 'user', content: JSON.stringify({ cast: board.cast.map(role => role.name), shots }) }
          ]
        })
      });
      if (!response.ok) throw new Error('质检模型返回 HTTP ' + response.status);
      const result = await response.json();
      const parsed = extractJsonObject(result.choices?.[0]?.message?.content);
      if (Array.isArray(parsed.corrections)) results.push(...parsed.corrections.slice(0, 32));
    }
    return results;
  }

  async function projectRoute(req, res, sub) {
    const match = /^\/projects(?:\/([a-f0-9-]{36})(?:\/shots\/([a-f0-9-]{36})\/(takes|lock)(?:\/([a-f0-9-]{36}))?)?)?$/.exec(sub);
    if (!match) return sendJson(res, ctx, { error: '工程路径无效。' }, 404);
    const [, id, shotId, action, takeId] = match;
    const reply = (body, status) => sendJson(res, ctx, body, status);
    if (sub === '/projects') {
      if (req.method === 'GET') return reply({ projects: projects.list() });
      if (req.method === 'POST') return reply(projects.create(await readJsonBody(req, ctx, 4 * 1024 * 1024)), 201);
    } else if (!shotId) {
      if (req.method === 'GET') return reply(projects.get(id));
      if (req.method === 'PUT') return reply(projects.update(id, await readJsonBody(req, ctx, 4 * 1024 * 1024)));
      if (req.method === 'DELETE') return reply(projects.remove(id));
    } else if (action === 'takes' && !takeId && req.method === 'POST') {
      const contentType = req.headers['content-type'] || '';
      if (!/^multipart\/form-data;/i.test(contentType)) return reply({ error: '需要 Take 表单。' }, 415);
      const raw = await readBytes(req, ctx, maximumTakeBytes + 32768);
      const form = await new Response(raw, { headers: { 'Content-Type': contentType } }).formData();
      const settings = form.get('settings');
      const wav = form.get('wav');
      if (!(wav instanceof File) || typeof settings !== 'string' || settings.length > 11000) throw new Error('Take 参数无效。');
      return reply(projects.addTake(id, shotId, Buffer.from(await wav.arrayBuffer()), JSON.parse(settings)), 201);
    } else if (action === 'takes' && takeId && req.method === 'GET') {
      const wave = fs.readFileSync(projects.takeFile(id, shotId, takeId));
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wave.length, 'Cache-Control': 'no-store' });
      return res.end(wave);
    } else if (action === 'lock' && !takeId && req.method === 'PUT') {
      const body = await readJsonBody(req, ctx, 4096);
      return reply(projects.lockTake(id, shotId, body.takeId));
    }
    return reply({ error: '不支持的工程操作。' }, 405);
  }

  return {
    extractJsonObject,
    normalizeStoryboard,
    heuristicStoryboard,
    splitArticleChunks,
    extractDocument,
    callLlm,
    scanModels,
    async handle(req, res, url, routePath) {
      const sub = typeof routePath === 'string' ? routePath : '';
      if (sub === '/projects' || sub.startsWith('/projects/')) {
        try { return await projectRoute(req, res, sub); }
        catch (error) { return sendJson(res, ctx, { error: error.message }, error.status || 400); }
      }
      if (sub === '/critic' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req, ctx, 3 * 1024 * 1024);
          if (typeof body?.article !== 'string' || body.article.length > 300000) throw new Error('文稿限 30 万字符。');
          const board = projectBoard(body.board);
          if (!board?.shots.length) throw new Error('请先生成分镜。');
          const suggestions = body.useModel === true ? await modelReview(board) : [];
          return sendJson(res, ctx, reviewStoryboard(body.article, board, suggestions));
        } catch (error) {
          return sendJson(res, ctx, { error: formatNetError(error) }, error.status || 400);
        }
      }
      if (sub === '/config' && req.method === 'GET') {
        const cfg = readConfig();
        return sendJson(res, ctx, { ok: true, baseURL: cfg.baseURL, model: cfg.model, hasKey: Boolean(cfg.apiKey) });
      }
      if (sub === '/config' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req, ctx);
          const baseURL = sanitizeBaseUrl(body.baseURL);
          const model = String(body.model || '').trim();
          if (!model || model.length > 160) throw new Error('请填写模型名称。');
          const prev = readConfig();
          const apiKey = body.clearKey ? '' : (typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : prev.apiKey);
          writeConfig({ baseURL, model, apiKey });
          return sendJson(res, ctx, { ok: true, baseURL, model, hasKey: Boolean(apiKey) });
        } catch (e) {
          return sendJson(res, ctx, { ok: false, error: e.message }, 400);
        }
      }
      if (sub === '/models' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req, ctx);
          const saved = readConfig();
          const baseURL = body.baseURL ? sanitizeBaseUrl(body.baseURL) : saved.baseURL;
          if (!baseURL) throw new Error('请先填写或选择一个 API 地址后再扫描模型。');
          const apiKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : saved.apiKey;
          const scanned = await scanModels({ baseURL, apiKey, fetcher: ctx.fetcher || defaultFetcher() });
          return sendJson(res, ctx, { ok: true, ...scanned });
        } catch (e) {
          return sendJson(res, ctx, { ok: false, error: formatNetError(e) }, 400);
        }
      }
      if (sub === '/extract' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req, ctx, 12 * 1024 * 1024);
          const filename = String(body.filename || 'document.txt').slice(0, 200);
          const contentBase64 = typeof body.contentBase64 === 'string' ? body.contentBase64 : '';
          if (!contentBase64) throw new Error('文件内容为空');
          const buf = Buffer.from(contentBase64, 'base64');
          const extracted = extractDocument(filename, buf);
          if (!extracted.text && !extracted.storyboard) throw new Error('未在文件中解析到可读文本');
          return sendJson(res, ctx, { ok: true, filename, ...extracted });
        } catch (e) {
          return sendJson(res, ctx, { ok: false, error: e.message }, 400);
        }
      }
      if (sub === '/storyboard' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req, ctx, 2 * 1024 * 1024);
          const article = String(body.article || '').trim();
          if (!article) throw new Error('请先输入、粘贴或导入文稿。');
          const style = typeof body.style === 'string' ? body.style : 'audiobook';
          const voices = Array.isArray(body.voices) ? body.voices : [];
          if (body.mode === 'local') {
            const sb = heuristicStoryboard(article, style, voices);
            return sendJson(res, ctx, { ok: true, mode: 'local', storyboard: sb });
          }
          const saved = readConfig();
          const baseURL = body.baseURL ? sanitizeBaseUrl(body.baseURL) : saved.baseURL;
          const model = String(body.model || saved.model || '').trim();
          const apiKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : saved.apiKey;
          if (!baseURL || !model) {
            throw new Error('尚未配置 AI 大模型，请展开「模型接入」填写，或点击「免 Key 试玩」。');
          }
          const isLocalHost = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])\b/i.test(baseURL);
          if (!isLocalHost && !apiKey) {
            throw new Error('在线接口需要 API Key：请先在「模型接入」粘贴密钥后保存。');
          }
          const sb = await callLlm({
            baseURL, apiKey, model, article, style, voices,
            fetcher: ctx.fetcher || defaultFetcher()
          });
          return sendJson(res, ctx, { ok: true, mode: 'llm', storyboard: sb });
        } catch (e) {
          return sendJson(res, ctx, { ok: false, error: formatNetError(e) }, 400);
        }
      }
      return false;
    }
  };
};
