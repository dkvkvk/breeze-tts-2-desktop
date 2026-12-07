'use strict';
/* 成品库界面与自动归档助手：永久保存各页面与插件生成的音频与字幕，支持筛选、内联试听、下载、重命名与删除 */
(function (global) {
  let cached = { items: [], totalBytes: 0, dir: '' };
  let playingId = '';

  function toBase64Utf8(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  async function saveOutput({ title, source, voice, text, durationSec, format, audioBlob, srtText }) {
    if (!audioBlob) return null;
    try {
      const meta = {
        title: title || '',
        source: source || '核心合成',
        voice: voice || '',
        text: text || '',
        durationSec: Number(durationSec) || 0,
        format: format === 'mp3' ? 'mp3' : 'wav'
      };
      const res = await fetch('/local/outputs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Output-Meta': toBase64Utf8(meta)
        },
        body: audioBlob
      });
      if (!res.ok) return null;
      const data = await res.json();
      const item = data && data.item;
      if (item && srtText && String(srtText).trim()) {
        await fetch('/local/outputs/' + encodeURIComponent(item.id) + '/srt', {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          body: String(srtText)
        }).catch(() => {});
      }
      // Refresh badge/list silently if outputs tab is open
      const panel = document.querySelector('[data-panel="outputs"]');
      if (panel && !panel.hidden) load();
      return item;
    } catch {
      return null;
    }
  }

  function fmtSize(bytes) {
    if (!bytes) return '0 KB';
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
    return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fmtDur(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function playItem(item) {
    const box = $('out-player-box');
    const player = $('out-player');
    const nowTitle = $('out-playing-title');
    if (!player || !box) return;
    if (playingId === item.id && !player.paused) {
      player.pause();
      playingId = '';
      render();
      return;
    }
    playingId = item.id;
    box.hidden = false;
    nowTitle.textContent = item.title + '（' + item.source + '）';
    player.src = '/local/outputs/' + encodeURIComponent(item.id) + '/audio?t=' + Date.now();
    player.play().catch(() => {});
    player.onended = () => { playingId = ''; render(); };
    render();
  }

  function render() {
    const listEl = $('out-list');
    const statsEl = $('out-stats');
    const filterEl = $('out-filter');
    const searchEl = $('out-search');
    if (!listEl) return;

    const kw = (searchEl ? searchEl.value : '').trim().toLowerCase();
    const src = filterEl ? filterEl.value : '';
    const items = (cached.items || []).filter(item => {
      if (src && item.source !== src) return false;
      if (kw) {
        const hay = (item.title + ' ' + item.text + ' ' + item.source + ' ' + item.voice).toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    if (statsEl) {
      statsEl.textContent = '共 ' + cached.items.length + ' 条成品 · ' + fmtSize(cached.totalBytes);
    }

    listEl.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'lib-empty';
      empty.textContent = cached.items.length
        ? '没有符合筛选条件的成品。'
        : '还没有成品记录。你在「音色设计」「表演指挥」「AI 导演」「英语听力」等页面生成的音频都会自动归档到这里。';
      listEl.appendChild(empty);
      return;
    }

    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'out-row' + (playingId === item.id ? ' is-playing' : '');

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn btn-sm out-play-btn' + (playingId === item.id ? ' btn-primary' : '');
      playBtn.textContent = playingId === item.id ? '■' : '▶';
      playBtn.title = '播放 / 暂停';
      playBtn.onclick = () => playItem(item);

      const main = document.createElement('div');
      main.className = 'out-main';
      const head = document.createElement('div');
      head.className = 'out-head';
      const title = document.createElement('strong');
      title.className = 'out-title';
      title.textContent = item.title;
      const badge = document.createElement('span');
      badge.className = 'out-badge';
      badge.textContent = item.source;
      const meta = document.createElement('span');
      meta.className = 'out-meta';
      meta.textContent = [fmtDur(item.durationSec), fmtSize(item.bytes), fmtTime(item.createdAt)].filter(Boolean).join(' · ');
      head.append(title, badge, meta);

      main.appendChild(head);
      if (item.text) {
        const snippet = document.createElement('div');
        snippet.className = 'out-snippet';
        snippet.textContent = item.text;
        main.appendChild(snippet);
      }

      const actions = document.createElement('div');
      actions.className = 'out-actions';

      const dlAudio = document.createElement('a');
      dlAudio.className = 'btn btn-sm btn-ghost';
      dlAudio.textContent = item.format === 'mp3' ? 'MP3' : 'WAV';
      dlAudio.href = '/local/outputs/' + encodeURIComponent(item.id) + '/audio?download=1';
      actions.appendChild(dlAudio);

      if (item.srtFile) {
        const dlSrt = document.createElement('a');
        dlSrt.className = 'btn btn-sm btn-ghost';
        dlSrt.textContent = 'SRT';
        dlSrt.href = '/local/outputs/' + encodeURIComponent(item.id) + '/srt';
        actions.appendChild(dlSrt);
      }

      const renBtn = document.createElement('button');
      renBtn.type = 'button';
      renBtn.className = 'btn btn-sm btn-ghost';
      renBtn.textContent = '重命名';
      renBtn.onclick = async () => {
        const next = prompt('输入新的成品名称：', item.title);
        if (!next || !next.trim() || next.trim() === item.title) return;
        const r = await fetch('/local/outputs/' + encodeURIComponent(item.id), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: next.trim() })
        });
        if (r.ok) { await load(); toast('已重命名'); }
      };
      actions.appendChild(renBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-sm btn-ghost';
      delBtn.textContent = '删除';
      delBtn.onclick = async () => {
        if (!confirm('删除成品「' + item.title + '」？（磁盘音频与字幕文件将一并删除）')) return;
        const r = await fetch('/local/outputs/' + encodeURIComponent(item.id), { method: 'DELETE' });
        if (r.ok) {
          if (playingId === item.id) {
            playingId = '';
            const p = $('out-player');
            if (p) p.pause();
          }
          await load();
          toast('已删除成品');
        }
      };
      actions.appendChild(delBtn);

      row.append(playBtn, main, actions);
      listEl.appendChild(row);
    }
  }

  async function load() {
    try {
      const res = await fetch('/local/outputs');
      if (!res.ok) return;
      cached = await res.json();
      render();
    } catch { /* Non-fatal. */ }
  }

  function bind() {
    const search = $('out-search');
    const filter = $('out-filter');
    const refreshBtn = $('out-refresh');
    const openDirBtn = $('out-open-dir');
    if (search) search.oninput = render;
    if (filter) filter.onchange = render;
    if (refreshBtn) refreshBtn.onclick = () => load().then(() => toast('成品库已刷新'));
    if (openDirBtn) openDirBtn.onclick = () => fetch('/local/outputs-dir', { method: 'POST' }).catch(() => {});
  }

  global.VoiceTrackOutputs = { bind, load, save: saveOutput };
})(window);
