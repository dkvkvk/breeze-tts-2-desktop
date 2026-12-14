'use strict';

export function bindExport(q, api, master, current) {
  async function makeStems(clips, samples) {
    const tracks = Map.groupBy(clips, clip => clip.speaker);
    if (tracks.size * samples * 2 > 120 * 1024 * 1024) throw new Error('分轨过大，请分段导出。');
    const entries = [];
    for (const [speaker, lines] of tracks) {
      const pcm = new Uint8Array(samples * 2);
      for (const line of lines) {
        let offset = line.start * 2;
        for (const chunk of line.chunks) {
          pcm.set(chunk, offset);
          offset += chunk.byteLength;
        }
      }
      const wav = new Blob([api.longform.wavHeader(pcm.length), pcm]);
      const name = speaker.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
      entries.push({ name: String(entries.length + 1).padStart(2, '0') + '-' + name + '.wav', data: new Uint8Array(await wav.arrayBuffer()) });
    }
    return api.audio.buildZip(entries);
  }

  async function exportAudio(format) {
    const { finalWav, finalSrt, finalTracks, finalSamples } = current();
    if (!finalWav) return;
    const wav = finalWav;
    const srt = finalSrt;
    const tracks = finalTracks;
    const samples = finalSamples;
    try {
      const blob = master && (master.enabled() || format === 'mp3' || format === 'zip')
        ? await master.exportAudio(format, { wav: () => wav, srt: () => srt, stems: () => makeStems(tracks, samples) })
        : format === 'wav' ? wav : new Blob([srt], { type: 'text/plain;charset=utf-8' });
      api.downloadBlob(blob, 'ai-director.' + format);
    } catch (error) {
      api.toast(error.message);
    }
  }
  if (api.core?.subtitleMenu) {
    function labelled() {
      const { finalTracks } = current();
      return api.longform.srt(finalTracks.map(clip => ({ ...clip, text: '[' + clip.speaker + '] ' + clip.text })));
    }
    q('#aid-dl-stems').after(api.core.subtitleMenu(() => master?.enabled()
      ? master.exportAudio('srt', { srt: labelled }) : labelled(), 'ai-director', [
      ['mix', '在场景混音台打开分轨', async () => {
        const { finalWav, finalTracks, finalSamples } = current();
        if (!finalWav) throw Error('请先完成合成。');
        const blob = await master.exportAudio('zip', { wav: () => finalWav, srt: labelled,
          stems: () => makeStems(finalTracks, finalSamples) });
        await api.core.handoff.send('plugin:soundscape-mixer', [new File([blob], 'director.zip')]);
      }]
    ]));
  }
  for (const [format, button] of [['wav', 'wav'], ['srt', 'srt'], ['mp3', 'mp3'], ['zip', 'stems']]) {
    const element = q('#aid-dl-' + button);
    if (!element) continue;
    element.hidden = !master && (format === 'mp3' || format === 'zip');
    element.onclick = () => exportAudio(format);
  }
}
