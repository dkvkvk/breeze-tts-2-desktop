'use strict';

const path = require('node:path');
const { json, readBody } = require('./http-utils');
const documentTypes = new Set(['.txt', '.md', '.markdown', '.docx', '.epub', '.srt', '.vtt', '.ass', '.html', '.htm', '.json', '.csv', '.rtf']);
const audioTypes = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.ogg': 'audio/ogg' };
const maxDocumentBytes = 10 * 1024 * 1024;

function parserFor(repoPluginsDir) {
  // Always use the first-party shipped parser, never a user-installed plugin or uploaded path.
  return require(path.resolve(repoPluginsDir, 'ai-director', 'extractor.js'));
}

module.exports = function createRoutes({ repoPluginsDir }) {
  return async (req, res, url) => {
    if (req.method !== 'POST') return json(res, { error: '不支持的请求方法。' }, 405);
    const filename = url.searchParams.get('filename');
    if (!filename || filename.length > 255 || /[\u0000-\u001f\u007f\\/:]/u.test(filename)) {
      return json(res, { error: '文件名无效。' }, 400);
    }
    const ext = path.extname(filename).toLowerCase();
    if (!documentTypes.has(ext) && ext !== '.btv') return json(res, { error: '不支持此文件类型。' }, 415);
    if ((req.headers['content-type'] || '').toLowerCase() !== 'application/octet-stream') {
      return json(res, { error: '请上传文件原始数据。' }, 415);
    }
    if (Number(req.headers['content-length']) > maxDocumentBytes) {
      return json(res, { error: '单个文档或音色包不能超过 10 MiB。' }, 413);
    }
    try {
      const data = await readBody(req, maxDocumentBytes);
      if (!data.length) return json(res, { error: '文件内容为空。' }, 400);
      const { extractDocument, readZipEntries } = parserFor(repoPluginsDir);
      if (ext !== '.btv') {
        const { text, format } = extractDocument(filename, data);
        if (!text?.trim()) return json(res, { error: '文件中没有可读正文。' }, 422);
        if (text.length > 100000) return json(res, { error: '文档超过 10 万字，请拆分后再导入。' }, 422);
        return json(res, { text, format });
      }
      const entries = readZipEntries(data, {
        select: name => /(?:^|\/)voice\.json$/iu.test(name) || Object.hasOwn(audioTypes, path.extname(name).toLowerCase()),
        maxBytes: 16 * 1024 * 1024
      });
      const audio = [...entries].find(([name, bytes]) => bytes.length && Object.hasOwn(audioTypes, path.extname(name).toLowerCase()));
      if (!audio) return json(res, { error: '音色包中没有可用的参考音频。' }, 422);
      const type = path.extname(audio[0]).toLowerCase();
      let transcript = '';
      try {
        const metadata = [...entries].find(([name]) => /(?:^|\/)voice\.json$/iu.test(name))?.[1];
        const ref = metadata?.length <= 8192 ? JSON.parse(metadata.toString('utf8')).ref_text : '';
        if (typeof ref === 'string' && ref.length <= 1000) transcript = ref;
      } catch { /* Audio remains usable without metadata. */ }
      res.writeHead(200, {
        'Content-Type': audioTypes[type], 'Content-Length': audio[1].length, 'Cache-Control': 'no-store',
        'X-VoiceTrack-Audio-Extension': type,
        'X-VoiceTrack-Transcript': Buffer.from(transcript).toString('base64')
      });
      return res.end(audio[1]);
    } catch (error) {
      if (res.destroyed) return;
      return json(res, { error: error.status === 413 ? '单个文档或音色包不能超过 10 MiB。' : '文件无法解析，请检查格式和内容。' },
        error.status || 400);
    }
  };
};
