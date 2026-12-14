'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { MIME, json } = require('./http-utils');

/* /api/xxx -> 后端 /v1/xxx 的显式映射（其余按 /api/ -> /v1/ 替换） */
function upstreamPath(p) {
  if (p === '/api/health') return '/health';
  if (p === '/api/speech') return '/v1/audio/speech';
  if (p === '/api/convert') return '/v1/audio/convert';
  if (p.startsWith('/api/voices')) return '/v1/voices' + p.slice('/api/voices'.length);
  return p.replace('/api/', '/v1/');
}

function proxy(req, res, url, srvPort, rewritten) {
  const { key, cache } = rewritten || {};
  const generation = cache?.generation;
  const hit = key && cache.get(key);
  if (hit) {
    if (rewritten.spokenHeader) res.setHeader('X-VoiceTrack-Spoken', rewritten.spokenHeader);
    res.writeHead(200, { 'Content-Type': 'audio/pcm', 'Content-Length': hit.length,
      'Cache-Control': 'no-store', 'X-VoiceTrack-Cache': 'hit' });
    return res.end(hit);
  }
  const up = upstreamPath(url.pathname);
  const opts = {
    host: '127.0.0.1', port: srvPort, path: up + (url.search || ''), method: req.method,
    headers: { ...req.headers, host: '127.0.0.1:' + srvPort }
  };
  delete opts.headers['accept-encoding'];
  delete opts.headers['connection'];
  delete opts.headers['x-voicetrack-desktop'];
  delete opts.headers['x-voicetrack-spoken'];
  if (rewritten) {
    opts.headers['content-type'] = rewritten.type;
    opts.headers['content-length'] = rewritten.body.length;
    delete opts.headers['transfer-encoding'];
  }

  const upReq = http.request(opts, upRes => {
    const headers = { ...upRes.headers, 'Cache-Control': 'no-store' };
    delete headers['x-voicetrack-spoken'];
    if (rewritten?.spokenHeader) headers['x-voicetrack-spoken'] = rewritten.spokenHeader;
    delete headers['transfer-encoding'];
    delete headers['connection'];
    res.writeHead(upRes.statusCode || 502, headers);
    upRes.on('error', error => res.destroy(error));
    if (key && upRes.statusCode === 200 && /^(audio\/(?:pcm|raw)|application\/octet-stream)(?:;|$)/i.test(headers['content-type'] || '') &&
        !headers['content-encoding']) {
      const { maxEntry } = require('../synth-cache');
      const chunks = [];
      let size = 0;
      upRes.on('data', chunk => {
        size += chunk.length;
        if (size <= maxEntry) chunks.push(chunk);
        else chunks.length = 0;
      });
      upRes.once('end', () => {
        if (upRes.complete && size <= maxEntry && !res.destroyed) cache.put(key, Buffer.concat(chunks), generation);
      });
    }
    upRes.pipe(res);
  });
  res.once('close', () => {
    if (!res.writableEnded) upReq.destroy();
  });
  upReq.setTimeout(600000, () => upReq.destroy(new Error('upstream timeout')));
  upReq.on('error', e => {
    if (res.destroyed) return;
    if (res.headersSent) { res.destroy(); return; }
    json(res, { error: '后端未就绪: ' + e.message }, 502);
  });
  if (rewritten) upReq.end(rewritten.body);
  else req.pipe(upReq);
}

function serveStatic(res, uiDir, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch (e) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('bad request'); return; }
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const root = path.resolve(uiDir);
  const file = path.resolve(root, rel);
  const check = path.relative(root, file);
  if (check.startsWith('..') || path.isAbsolute(check)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Cache-Control': 'no-store'
    });
    res.end(buf);
  });
}

module.exports = { upstreamPath, proxy, serveStatic };
