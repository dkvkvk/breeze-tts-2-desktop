'use strict';

function bindStudioBackup() {
  const { api, el, modal, toast, bus } = VoiceTrackCore;
  const file = $('backup-file');
  const preview = $('backup-preview');
  const status = $('backup-status');
  const confirm = $('backup-confirm');
  const buttons = [...document.querySelectorAll('[data-backup]')];
  const titles = new Map([
    ['lexicon.json', '发音词条'], ['cast-sheets.json', '跨章剧组'],
    ['design-presets.json', '文字捏声预设'], ['voices-meta.json', '音色标签与收藏'],
    ['runtime-settings.json', '设备偏好'], ['director-projects', 'AI 导演工程']
  ]);
  let running = false;
  let pending;

  function setBusy(value) {
    running = value;
    for (const button of buttons) button.disabled = value;
    confirm.disabled = value || !pending;
    $('backup-close').disabled = value;
  }

  async function exportStudio() {
    if (running || pending) return;
    setBusy(true);
    try {
      await VoiceTrackPlugins.flush('ai-director');
      const response = await api('/local/backup/export');
      const archive = await response.blob();
      const time = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
      downloadBlob(archive, 'VoiceTrack-' + time + '.vtbak');
      toast('已生成工作室备份。包内含文稿和备注，请妥善保管。');
    } catch (err) { toast('未能导出：' + err.message, { type: 'error' }); }
    finally { setBusy(false); }
  }

  function request(archive, previewId) {
    const headers = { 'Content-Type': 'application/octet-stream' };
    if (previewId) headers['X-VoiceTrack-Preview'] = previewId;
    return api.json('/local/backup/' + (previewId ? 'import' : 'preview'), {
      method: 'POST', body: archive, headers
    });
  }

  file.onchange = async () => {
    const archive = file.files[0];
    file.value = '';
    if (!archive || running || pending) return;
    if (!/\.vtbak$/i.test(archive.name) || !archive.size || archive.size > 16 * 1024 * 1024) {
      return toast('请选择不超过 16 MiB 的 .vtbak 工作室备份。');
    }
    setBusy(true);
    try {
      await VoiceTrackPlugins.flush('ai-director');
      const { previewId, summary, projectCopies } = await request(archive);
      if (!previewId || !Array.isArray(summary)) throw new Error('备份预览无效。');
      const rows = summary.map(({ name, added, updated, unchanged }) => el('tr', {},
        el('th', { scope: 'row' }, titles.get(name) || name),
        ...[added, updated, unchanged].map(value => el('td', {}, String(value)))));
      $('backup-counts').replaceChildren(...rows);
      $('backup-name').textContent = archive.name;
      status.textContent = projectCopies ? projectCopies + ' 个冲突工程将另建副本，保留本机录音。' : '';
      pending = { archive, previewId };
      modal.open(preview, () => { pending = null; });
    } catch (err) { toast('未能打开备份：' + err.message, { type: 'error' }); }
    finally { setBusy(false); }
  };

  confirm.onclick = async () => {
    if (!pending || running) return;
    setBusy(true);
    const { archive, previewId } = pending;
    status.textContent = '正在核对预览并恢复…';
    try {
      await VoiceTrackPlugins.flush('ai-director');
      await request(archive, previewId);
    } catch (err) {
      pending = null;
      status.textContent = '导入未完成：' + err.message + ' 请关闭后重新预览。';
      return;
    } finally { setBusy(false); }
    pending = null;
    status.textContent = '已合并工作室配置。';
    modal.close(preview);
    modal.close($('diagnostics-modal'));
    modal.close($('help-modal'));
    bus.emit('design:presets-changed', {});
    bus.emit('backup:restored');
    bus.emit('lexicon:changed');
    loadVoices().catch(() => {});
    toast('已合并工作室配置。重启应用以重新载入设备偏好与导演工程。', { duration: 6000 });
  };
  $('backup-close').onclick = () => modal.close(preview);
  for (const button of buttons) {
    button.onclick = button.dataset.backup === 'export' ? exportStudio : () => file.click();
  }
}
