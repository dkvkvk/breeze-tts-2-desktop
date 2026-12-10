'use strict';
/* AI 导演 v2.0 后端：持久化配置 + 通用文档提取 + 模型扫描 + 长文分块 Agent 自动分镜 */
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { randomUUID } = require('node:crypto');
const { extractDocument } = require('./extractor');
const { createProjects, projectBoard, maximumTakeBytes } = require('./projects');
const { reviewStoryboard } = require('./critic');

const { defaultFetcher, formatNetError, sanitizeBaseUrl, extractJsonObject, normalizeStoryboard, splitArticleChunks, heuristicStoryboard, callLlm, scanModels, modelReview } = require('./llm');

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
      const file = projects.takeFile(id, shotId, takeId);
      const info = await fs.promises.stat(file);
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': info.size, 'Cache-Control': 'no-store' });
      return pipeline(fs.createReadStream(file), res);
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
          const suggestions = body.useModel === true ? await modelReview(board, readConfig(), ctx.fetcher) : [];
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
