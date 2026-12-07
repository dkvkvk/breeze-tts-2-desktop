'use strict';
/* 纯本地中英文 TTS 读音规范化引擎，同时暴露 POST /plugins/text-normalizer/api/normalize */

const ZH_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const EN_ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function zhInt(n) {
  n = Math.floor(Math.abs(n));
  if (n === 0) return '零';
  if (n < 10) return ZH_DIGITS[n];
  if (n < 20) return '十' + (n % 10 ? ZH_DIGITS[n % 10] : '');
  if (n < 100) return ZH_DIGITS[Math.floor(n / 10)] + '十' + (n % 10 ? ZH_DIGITS[n % 10] : '');
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const r = n % 100;
    if (!r) return ZH_DIGITS[h] + '百';
    return ZH_DIGITS[h] + '百' + (r < 10 ? '零' + ZH_DIGITS[r] : (r < 20 ? '一' + zhInt(r) : zhInt(r)));
  }
  if (n < 10000) {
    const t = Math.floor(n / 1000);
    const r = n % 1000;
    if (!r) return ZH_DIGITS[t] + '千';
    return ZH_DIGITS[t] + '千' + (r < 100 ? '零' + zhInt(r) : zhInt(r));
  }
  if (n < 1e8) {
    const w = Math.floor(n / 10000);
    const r = n % 10000;
    if (!r) return zhInt(w) + '万';
    return zhInt(w) + '万' + (r < 1000 ? '零' + zhInt(r) : zhInt(r));
  }
  return String(n).split('').map(d => ZH_DIGITS[Number(d)] || d).join('');
}

function zhNumber(str) {
  const neg = str.startsWith('-');
  const clean = str.replace(/^[+-]/, '');
  const [iPart, fPart] = clean.split('.');
  let out = (neg ? '负' : '') + zhInt(Number(iPart));
  if (fPart !== undefined) {
    out += '点' + fPart.split('').map(d => ZH_DIGITS[Number(d)] || d).join('');
  }
  return out;
}

function enUnder100(n) {
  if (n < 20) return EN_ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o ? (EN_TENS[t] + '-' + EN_ONES[o]) : EN_TENS[t];
}

function enInt(n) {
  n = Math.floor(Math.abs(n));
  if (n < 100) return enUnder100(n);
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const r = n % 100;
    return EN_ONES[h] + ' hundred' + (r ? ' and ' + enUnder100(r) : '');
  }
  if (n < 1000000) {
    const th = Math.floor(n / 1000);
    const r = n % 1000;
    return enInt(th) + ' thousand' + (r ? (r < 100 ? ' and ' : ' ') + enInt(r) : '');
  }
  return String(n);
}

function enYear(y) {
  const n = Number(y);
  if (n >= 2000 && n <= 2009) return 'two thousand and ' + EN_ONES[n - 2000];
  if (n >= 2010 && n <= 2099) return 'twenty ' + enUnder100(n - 2000);
  if (n >= 1100 && n <= 1999) {
    const hi = Math.floor(n / 100);
    const lo = n % 100;
    if (lo === 0) return enUnder100(hi) + ' hundred';
    if (lo < 10) return enUnder100(hi) + ' oh ' + EN_ONES[lo];
    return enUnder100(hi) + ' ' + enUnder100(lo);
  }
  return enInt(n);
}

function cleanMarkup(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_~`#>]+/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeZh(text, opts = {}) {
  let s = opts.stripMarkup !== false ? cleanMarkup(text) : String(text || '');
  // YYYY-MM-DD / YYYY/MM/DD
  s = s.replace(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/g, (_, y, m, d) =>
    y.split('').map(c => ZH_DIGITS[Number(c)]).join('') + '年' + zhInt(Number(m)) + '月' + zhInt(Number(d)) + '日'
  );
  // 4-digit year followed by 年
  s = s.replace(/\b(\d{4})年/g, (_, y) => y.split('').map(c => ZH_DIGITS[Number(c)]).join('') + '年');
  // Currency
  s = s.replace(/[¥￥](\d+(?:\.\d+)?)/g, (_, n) => zhNumber(n) + '元');
  s = s.replace(/\$(\d+(?:\.\d+)?)/g, (_, n) => zhNumber(n) + '美元');
  // Percentage
  s = s.replace(/(-?\d+(?:\.\d+)?)%/g, (_, n) => '百分之' + zhNumber(n));
  // Time HH:MM
  s = s.replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h, m) => {
    const mm = Number(m);
    if (mm === 0) return zhInt(Number(h)) + '点整';
    if (mm === 30) return zhInt(Number(h)) + '点半';
    return zhInt(Number(h)) + '点' + (mm < 10 ? '零' + ZH_DIGITS[mm] : zhInt(mm)) + '分';
  });
  // General numbers (skip numbers inside English identifiers)
  s = s.replace(/(?<![A-Za-z0-9_])-?\d+(?:\.\d+)?(?![A-Za-z0-9_])/g, m => {
    if (m.length >= 7 && !m.includes('.')) return m.split('').map(d => ZH_DIGITS[Number(d)] || d).join('');
    return zhNumber(m);
  });
  return s;
}

function normalizeEn(text, opts = {}) {
  let s = opts.stripMarkup !== false ? cleanMarkup(text) : String(text || '');
  // Room / Gate / Flight numbers -> digit by digit
  s = s.replace(/\b(Room|Gate|Platform|Flight|Ext\.?)\s+(\d{2,5})\b/gi, (_, label, digits) =>
    label + ' ' + digits.split('').map(d => d === '0' ? 'zero' : EN_ONES[Number(d)]).join(' ')
  );
  // Currency
  s = s.replace(/£(\d+)(?:\.(\d{2}))?/g, (_, p, c) => enInt(Number(p)) + ' pounds' + (c && Number(c) ? ' ' + enUnder100(Number(c)) : ''));
  s = s.replace(/\$(\d+)(?:\.(\d{2}))?/g, (_, d, c) => enInt(Number(d)) + ' dollars' + (c && Number(c) ? ' ' + enUnder100(Number(c)) : ''));
  // Percentage
  s = s.replace(/(\d+(?:\.\d+)?)%/g, (_, n) => {
    if (!n.includes('.')) return enInt(Number(n)) + ' percent';
    const [a, b] = n.split('.');
    return enInt(Number(a)) + ' point ' + b.split('').map(d => EN_ONES[Number(d)]).join(' ') + ' percent';
  });
  // Time HH:MM
  s = s.replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h, m) => {
    const hh = Number(h);
    const mm = Number(m);
    if (mm === 0) return enUnder100(hh) + " o'clock";
    if (mm < 10) return enUnder100(hh) + ' oh ' + EN_ONES[mm];
    return enUnder100(hh) + ' ' + enUnder100(mm);
  });
  // Years 1900-2099
  s = s.replace(/\b(19\d{2}|20\d{2})\b/g, (_, y) => enYear(y));
  // Common abbreviations
  s = s.replace(/\bMr\./g, 'Mister').replace(/\bMrs\./g, 'Missus').replace(/\bDr\./g, 'Doctor')
    .replace(/\bSt\./g, 'Street').replace(/\be\.g\./gi, 'for example').replace(/\bi\.e\./gi, 'that is');
  return s;
}

function normalizeText(text, { mode = 'zh', stripMarkup = true } = {}) {
  return mode === 'en' ? normalizeEn(text, { stripMarkup }) : normalizeZh(text, { stripMarkup });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(new Error('JSON 格式无效')); }
    });
    req.on('error', reject);
  });
}

module.exports = function createTextNormalizerHandler() {
  return {
    normalizeText,
    async handle(req, res, url, routePath) {
      const subPath = typeof routePath === 'string' ? routePath : (typeof url === 'string' ? url : '');
      if (subPath === '/normalize' && req.method === 'POST') {
        try {
          const body = await readJson(req);
          const text = typeof body.text === 'string' ? body.text : '';
          const mode = body.mode === 'en' ? 'en' : 'zh';
          const stripMarkup = body.stripMarkup !== false;
          const output = normalizeText(text, { mode, stripMarkup });
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, mode, inputLength: text.length, outputLength: output.length, output }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: e.message }));
        }
        return true;
      }
      return false;
    }
  };
};
