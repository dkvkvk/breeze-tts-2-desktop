'use strict';

function createChapterExports({ view, request, jobPath, getJob, getTitle, dirty, refresh, toast }) {
  const player = generatedAudio(view('player'));
  const master = VoiceTrackMaster.bind(view('master'));

  async function play(route, full = false) {
    const id = getJob().id;
    try {
      const audio = full ? await exportOutput('wav') : await (await request(route)).blob();
      if (getJob()?.id === id && !dirty()) player.listen(audio);
    } catch (error) { toast(error.message); }
  }

  function partial(name) {
    const params = new URLSearchParams();
    if (view('include-speakers').checked) params.set('speakers', '1');
    if (view('polish')?.checked) params.set('polish', '1');
    const maxChars = Number(view('srt-max')?.value || 0);
    if (name === 'srt' && maxChars > 0) params.set('maxChars', String(maxChars));
    const query = params.toString();
    return jobPath() + '/partial/chapter.' + name + (query ? '?' + query : '');
  }

  async function download(ext) {
    const filename = (getTitle().trim() || getJob().title).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || '多角色章节';
    try { downloadBlob(await exportOutput(ext), filename + '.' + ext); }
    catch (error) { toast(error.message); }
  }

  function stemsRoute() {
    const params = new URLSearchParams();
    if (view('include-speakers').checked) params.set('speakers', '1');
    if (view('polish')?.checked) params.set('polish', '1');
    const maxChars = Number(view('srt-max')?.value || 0);
    if (maxChars > 0) params.set('maxChars', String(maxChars));
    const query = params.toString();
    return jobPath() + '/stems' + (query ? '?' + query : '');
  }

  function exportOutput(ext) {
    if (!master.enabled()) return request(ext === 'zip' ? stemsRoute() : partial(ext)).then(res => res.blob());
    const wav = partial('wav');
    const srt = partial('srt');
    const stems = stemsRoute();
    return master.exportAudio(ext, {
      wav: () => request(wav).then(res => res.blob()),
      srt: () => request(srt).then(res => res.text()),
      stems: () => request(stems).then(res => res.blob())
    });
  }

  async function downloadStems() {
    const filename = (getTitle().trim() || getJob().title).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || '多角色章节';
    const btn = view('stems');
    if (btn) btn.disabled = true;
    try {
      downloadBlob(await exportOutput('zip'), filename + '-分轨.zip');
    } catch (error) { toast(error.message); }
    finally { refresh(); }
  }

  const menu = VoiceTrackCore.subtitleMenu(async () => {
    const target = new URL(partial('srt'), location.href);
    target.searchParams.set('speakers', '1');
    target.searchParams.delete('maxChars');
    const srt = () => request(target.href).then(res => res.text());
    return master.enabled() ? master.exportAudio('srt', { srt }) : srt();
  }, 'chapter', [['save', '保存 WAV 到导出目录', async () => {
    await VoiceTrackCore.quickSave(await exportOutput('wav'), (getTitle().trim() || 'chapter') + '.wav');
  }], ['mix', '在场景混音台打开分轨', async () => {
    const blob = await exportOutput('zip');
    await VoiceTrackCore.handoff.send('plugin:soundscape-mixer', [new File([blob], 'chapter.zip')]);
  }]]);
  menu.id = 'chapter-deliver';
  view('srt').after(menu);
  return { player, play, partial, download, downloadStems };
}
