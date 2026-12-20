'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { timingSafeEqual } = require('node:crypto');
const { pipeline } = require('node:stream/promises');

const MAX_LOCAL_BODY = 1024 * 1024;

function equalToken(expected, received) {
  const bytes = Buffer.from(received);
  return bytes.length === expected.length && timingSafeEqual(expected, bytes);
}

function isAllowedLoopback(req) {
  const host = req.headers.host;
  const localPort = req.socket?.localPort;
  const allowed = ['127.0.0.1:' + localPort, 'localhost:' + localPort];
  if (!allowed.includes(host)) return false;
  if (req.headers.origin && !allowed.some(entry => req.headers.origin === 'http://' + entry)) {
    return false;
  }
  return true;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml'
};

function json(res, body, code) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(code || 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}

function readBody(req, maxBytes = MAX_LOCAL_BODY) {
  return new Promise((ok, bad) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', c => {
      if (failed) return;
      size += c.length;
      if (size > maxBytes) {
        failed = true;
        req.resume();
        const err = new Error('请求超过体积限制');
        err.status = 413;
        bad(err);
        return;
      }
      chunks.push(c);
    });
    req.once('aborted', () => { if (!failed) { failed = true; bad(new Error('请求已中止')); } });
    req.on('end', () => { if (!failed) ok(Buffer.concat(chunks)); });
    req.on('error', err => { if (!failed) { failed = true; bad(err); } });
  });
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "media-src 'self' blob: data:",
    "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"
  ].join('; '));
}

function authorize(req, pathname, desktopBytes) {
  if (!isAllowedLoopback(req)) return '接口仅接受本机请求。';
  if (!/^\/(?:local|plugins)\//.test(pathname)) return '';
  const received = req.headers['x-voicetrack-desktop'];
  return desktopBytes.length && typeof received === 'string' && equalToken(desktopBytes, received)
    ? '' : '仅限桌面应用内部调用。';
}

function respondError(res, error) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) return res.destroy();
  json(res, { error: error.message }, error.status || 500);
}

async function readJson(req, maxBytes) {
  const raw = await readBody(req, maxBytes);
  try {
    const data = JSON.parse(raw.toString('utf8') || '{}');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  }
  catch { throw Object.assign(new Error('请求 JSON 无效。'), { status: 400 }); }
}

function attachment(name) {
  return "attachment; filename*=UTF-8''" + encodeURIComponent(name.toWellFormed());
}

async function streamFile(req, res, file, headers, ranges = false) {
  const { size } = await fs.promises.stat(file);
  const range = ranges && req.headers.range;
  let start = 0;
  let end = size - 1;
  if (ranges) headers = { ...headers, 'Accept-Ranges': 'bytes' };
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) start = Math.max(0, size - Number(match[2]));
    if (!match || !(match[1] || match[2]) || !Number.isSafeInteger(start) || start > end) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size });
      return res.end();
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  }
  res.writeHead(range ? 206 : 200, { 'Cache-Control': 'no-store', ...headers, 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD' || !size) return res.end();
  await pipeline(fs.createReadStream(file, { start, end }), res).catch(error => {
    if (!res.destroyed) res.destroy(error);
  });
}

function meterHeaders({ measuredLufs, truePeakDbtp }) {
  const format = n => Number.isFinite(n) ? n.toFixed(3) : 'null';
  return {
    'X-VoiceTrack-Measured-Lufs': format(measuredLufs),
    'X-VoiceTrack-True-Peak-Dbtp': format(truePeakDbtp)
  };
}

// Electron openPath resolves with an error string, while openExternal rejects.
async function openDesktop(res, open, label, extra = {}) {
  if (!open) return json(res, { ok: false, error: '请在桌面端打开' + label + '。' }, 501);
  try {
    const result = await open();
    if (result === false || (typeof result === 'string' && result)) throw new Error();
  } catch {
    return json(res, { ok: false, error: '无法打开' + label + '，请检查系统设置或访问权限。' }, 500);
  }
  return json(res, { ok: true, ...extra });
}

module.exports = { meterHeaders, MIME, json, openDesktop, readBody, readJson, securityHeaders, authorize, respondError, streamFile, attachment };
