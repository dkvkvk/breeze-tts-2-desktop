'use strict';

// Failed exports are independent of the library index and of each tool's
// current player. Never replace an earlier take or discard it on download.
(function (global) {
  const entries = new Map();
  const busy = new Set();
  const host = document.getElementById('out-pending');
  const list = document.getElementById('out-pending-list');
  const { el } = VoiceTrackCore;

  async function transaction(mode, operation) {
    const db = await new Promise((resolve, reject) => {
      const request = global.indexedDB.open('voicetrack-pending-outputs', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('takes', { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('takes', mode);
        tx.onabort = () => reject(tx.error);
        const request = operation(tx.objectStore('takes'));
        // An individual put can succeed even if the transaction later aborts.
        tx.oncomplete = () => resolve(request.result);
      });
    } finally { db.close(); }
  }

  async function discard(take) {
    if (!take.memoryOnly) await transaction('readwrite', store => store.delete(take.id));
    entries.delete(take.id);
  }

  async function retry(take) {
    if (busy.has(take.id) || take.done || !entries.has(take.id)) return;
    busy.add(take.id);
    render();
    try {
      const { item, reason } = await global.VoiceTrackOutputs.retry(take);
      if (!item || item.srtFailed) {
        take.reason = reason;
        if (item?.id) {
          // The audio step succeeded this time. Never send it a second time,
          // even if the user reloads before the next subtitle attempt.
          take.outputId = item.id;
          if (!take.memoryOnly) {
            try { await transaction('readwrite', store => store.put(take)); }
            catch { take.reason += ' 暂存状态更新失败，请保留下载备份。'; }
          }
        }
        VoiceTrackCore.toast(take.reason);
        return;
      }
      take.done = true;
      try {
        await discard(take);
        VoiceTrackCore.toast(take.outputId ? '字幕已补存。' : '作品已归档。');
      } catch {
        take.reason = '归档已完成，清理暂存失败，请手动移除暂存。';
        VoiceTrackCore.toast(take.reason);
      }
    } catch (error) {
      VoiceTrackCore.toast(error.message || '暂时无法重试，已保留暂存。');
    } finally {
      busy.delete(take.id);
      render();
    }
  }

  function render() {
    host.hidden = entries.size === 0;
    const created = take => Number.isFinite(take.created) ? take.created : 0;
    const rows = [...entries.values()].sort((a, b) => created(b) - created(a)).map(take => {
      // Treat each restored row independently. Never write repaired defaults
      // back to the database or mistake a missing attachment for a success.
      const title = typeof take.title === 'string' && take.title.trim() || '未命名作品';
      const format = ['wav', 'mp3'].includes(take.format) ? take.format : '';
      const audio = take.audioBlob instanceof Blob && take.audioBlob.size > 0;
      const captions = typeof take.srtText === 'string' && !!take.srtText.trim();
      const valid = audio && format && typeof take.id === 'string' &&
        typeof take.srtText === 'string' && (!take.outputId || captions) &&
        typeof take.reason === 'string';
      const id = typeof take.id === 'string' ? take.id.slice(0, 8).replace(/[^\w-]/g, '_') : 'unknown';
      const name = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 60) + '-' + id;
      const button = (text, onclick) => el('button', { type: 'button', class: 'btn btn-sm', onclick }, text);
      const running = busy.has(take.id);
      const subtitles = take.outputId || (!take.archiveKey && typeof take.reason === 'string' && take.reason.includes('音频已归档'));
      const retryButton = button(running ? '正在重试…' : subtitles ? '只重试字幕' : '重试归档', () => retry(take));
      retryButton.classList.add('btn-primary', 'out-retry');
      retryButton.disabled = running;
      const remove = button('移除暂存', async () => {
        if (!await VoiceTrackCore.confirmDialog({ title: '移除这份暂存？', danger: true,
          message: '请先确认文件已下载并能打开。移除后无法从此处恢复，不影响成品库。' })) return;
        if (busy.has(take.id) || !entries.has(take.id)) return;
        busy.add(take.id);
        try { await discard(take); }
        catch { VoiceTrackCore.toast('暂存移除失败，请稍后再试。'); }
        finally {
          busy.delete(take.id);
          render();
        }
      });
      remove.disabled = running;
      const warning = take.memoryOnly ? '仅在当前窗口保留，关闭前请下载' : '已暂存到本机';
      const detail = valid ? take.reason : '暂存记录不完整，已暂停重试。请先下载仍可用的文件。';
      return el('div', { class: 'out-pending-row' },
        el('strong', {}, title),
        el('small', {}, [typeof take.source === 'string' && take.source,
          created(take) && new Date(take.created).toLocaleString(), detail, warning].filter(Boolean).join(' · ')),
        el('div', { class: 'btn-row' },
          audio && button('下载 ' + (format.toUpperCase() || '音频'), () => downloadBlob(take.audioBlob, name + '.' + (format || 'bin'))),
          captions && button('下载 SRT', () =>
            downloadBlob(new Blob([take.srtText], { type: 'text/plain;charset=utf-8' }), name + '.srt')),
          valid && !take.done && retryButton, remove));
    });
    list.replaceChildren(...rows);
  }

  async function keep({ title, source, text, voice, voiceRefs, durationSec, format, audioBlob, srtText, archiveKey, outputId }, reason) {
    const take = {
      id: crypto.randomUUID(), created: Date.now(), reason, source: source || '配音',
      archiveKey: archiveKey || crypto.randomUUID(), outputId,
      text: String(text || '').slice(0, 320), voice: String(voice || '').slice(0, 60), voiceRefs, durationSec: Number(durationSec) || 0,
      title: String(title || text || source || '新录音').trim().slice(0, 80),
      format: format === 'mp3' ? 'mp3' : 'wav', audioBlob, srtText: String(srtText || '')
    };
    try { await transaction('readwrite', store => store.add(take)); }
    catch { take.memoryOnly = true; }
    entries.set(take.id, take);
    render();
    VoiceTrackCore.toast(reason + (take.memoryOnly
      ? '暂存写入失败，仅在当前窗口保留，请立即下载。'
      : '已放入成品库的「待保存」，请下载备份。'), {
      duration: 9000, actionLabel: '查看待保存', onAction: () => {
        switchTab('outputs');
        host.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  async function restore() {
    try {
      const saved = await transaction('readonly', store => store.getAll());
      for (const take of saved) entries.set(take.id, take);
      render();
    } catch { VoiceTrackCore.toast('暂存区读取失败，新作品请及时下载。'); }
  }
  global.VoiceTrackPending = { keep, restore };
})(window);
