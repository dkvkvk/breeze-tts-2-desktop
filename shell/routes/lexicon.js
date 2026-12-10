'use strict';

const { MAX_TEXT } = require('../lexicon');
const { json, readBody } = require('./http-utils');

module.exports = function createRoutes({ lexicon, spokenSnapshot }) {
  return async (req, res, url) => {
    const p = url.pathname;
    const lexRoute = /^\/local\/lexicon(?:\/([a-zA-Z0-9_-]{1,48}))?$/.exec(p);
    if (lexRoute) {
      const dict = lexicon();
      const id = lexRoute[1];
      if (!dict) return json(res, { error: '发音词典未就绪。' }, 503);
      if (req.method === 'GET' && !id) return json(res, dict.list());
      if (req.method === 'DELETE' && id) return json(res, dict.remove(id));
      if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') {
        let body;
        const raw = await readBody(req);
        try { body = JSON.parse(raw); }
        catch { return json(res, { error: '请输入有效的 JSON。' }, 400); }
        if (req.method === 'POST' && !id) return json(res, dict.add(body), 201);
        if (req.method === 'PUT' && !id) return json(res, dict.replace(body));
        if (req.method === 'PATCH' && id) return json(res, dict.update(id, body));
        if (req.method === 'POST' && id === 'templates') return json(res, dict.addTemplates());
        if (req.method === 'POST' && id === 'preview') {
          if (typeof body?.text !== 'string' || body.text.length > MAX_TEXT) {
            return json(res, { error: '预览最多支持 65536 个字符。' }, 400);
          }
          return json(res, { original: body.text, spoken: spokenSnapshot()(body.text) });
        }
      }
      return json(res, { error: '不支持的请求方法。' }, 405);
    }
    return json(res, { error: '接口或请求方法不受支持。' }, 404);
  };
};
