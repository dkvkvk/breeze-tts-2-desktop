'use strict';
/* electron-builder afterPack 钩子：裁剪未使用的 Chromium 多语言包，仅保留 zh-CN 与 en-US */
const fs = require('node:fs');
const path = require('node:path');

const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak']);

exports.default = async function afterPack(context) {
  const localesDir = path.join(context.appOutDir, 'locales');
  if (!fs.existsSync(localesDir)) return;
  let removed = 0;
  let savedBytes = 0;
  for (const name of fs.readdirSync(localesDir)) {
    if (KEEP_LOCALES.has(name)) continue;
    const full = path.join(localesDir, name);
    try {
      const st = fs.statSync(full);
      if (st.isFile()) {
        savedBytes += st.size;
        fs.unlinkSync(full);
        removed++;
      }
    } catch { /* Non-fatal. */ }
  }
  if (removed > 0) {
    console.log('  • trimmed locales  removed=' + removed + ' saved=' + (savedBytes / 1048576).toFixed(1) + ' MB');
  }
};
