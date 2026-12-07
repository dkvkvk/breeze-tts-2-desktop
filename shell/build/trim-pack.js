'use strict';
/* electron-builder afterPack 钩子：裁剪未使用的多语言包与 WebGPU 着色器编译器（本应用不使用 WebGPU） */
const fs = require('node:fs');
const path = require('node:path');

const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak']);
const UNUSED_ROOT_FILES = ['dxcompiler.dll', 'dxil.dll'];

exports.default = async function afterPack(context) {
  let savedBytes = 0;
  let removedLocales = 0;
  const localesDir = path.join(context.appOutDir, 'locales');
  if (fs.existsSync(localesDir)) {
    for (const name of fs.readdirSync(localesDir)) {
      if (KEEP_LOCALES.has(name)) continue;
      const full = path.join(localesDir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) {
          savedBytes += st.size;
          fs.unlinkSync(full);
          removedLocales++;
        }
      } catch { /* Non-fatal. */ }
    }
  }
  const removedBins = [];
  for (const name of UNUSED_ROOT_FILES) {
    const full = path.join(context.appOutDir, name);
    try {
      if (fs.existsSync(full)) {
        savedBytes += fs.statSync(full).size;
        fs.unlinkSync(full);
        removedBins.push(name);
      }
    } catch { /* Non-fatal. */ }
  }
  console.log('  • trimmed pack  locales=' + removedLocales + ' bins=' + (removedBins.join(',') || 'none') +
    ' saved=' + (savedBytes / 1048576).toFixed(1) + ' MB');
};
