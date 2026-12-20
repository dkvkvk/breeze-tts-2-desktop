'use strict';
VoiceTrackPlugins.register('text-normalizer', function (root, api) {
  const q = sel => root.querySelector(sel);
  const modeSel = q('#tn-mode');
  const stripChk = q('#tn-strip');
  const inEl = q('#tn-in');
  const outEl = q('#tn-out');
  const metaEl = q('#tn-meta');

  const SAMPLE_ZH = '## 2026-04-18 晨间简报\n今早 08:30 开盘后，营收同比增长 18.5%，单价保持在 ¥129.9。详情见 [公告](https://example.com) 。';
  const SAMPLE_EN = 'Dr. Smith checked into Room 304 at 10:05 in 1998. The ticket cost £12.50, about 15% cheaper than before.';

  async function run() {
    const text = inEl.value;
    if (!text.trim()) { api.toast('请先输入原始文本'); return; }
    try {
      const res = await fetch(api.apiBase + '/normalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, mode: modeSel.value, stripMarkup: stripChk.checked })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '规范化失败');
      outEl.value = data.output;
      metaEl.textContent = '原文 ' + data.inputLength + ' 字 → 规范化后 ' + data.outputLength + ' 字';
    } catch (e) {
      api.toast('处理失败：' + e.message);
    }
  }

  q('#tn-sample-zh').onclick = () => { modeSel.value = 'zh'; inEl.value = SAMPLE_ZH; run(); };
  q('#tn-sample-en').onclick = () => { modeSel.value = 'en'; inEl.value = SAMPLE_EN; run(); };
  q('#tn-run').onclick = run;
  q('#tn-send-long').onclick = () => {
    const t = outEl.value.trim();
    if (!t) { api.toast('请先执行规范化'); return; }
    api.sendToLongform(t);
  };
  q('#tn-send-chap').onclick = () => {
    const t = outEl.value.trim();
    if (!t) { api.toast('请先执行规范化'); return; }
    api.sendToChapter(t, '规范化文稿');
  };
  q('#tn-copy').onclick = async () => {
    if (!outEl.value.trim()) {
      inEl.focus();
      return api.toast('请先执行规范化，再复制结果。');
    }
    try {
      await navigator.clipboard.writeText(outEl.value);
      api.toast('已复制到剪贴板');
    } catch {
      outEl.focus();
      outEl.select();
      api.toast('复制失败，已选中结果，请按 Ctrl+C 手动复制。');
    }
  };

  inEl.value = SAMPLE_ZH;
});
