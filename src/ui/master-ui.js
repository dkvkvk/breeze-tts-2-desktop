'use strict';

window.VoiceTrackMaster = (() => {
  function bind(container) {
    const details = document.createElement('details');
    details.className = 'master-settings';
    const summary = document.createElement('summary');
    summary.textContent = '母带与背景音乐';
    const fields = document.createElement('div');
    fields.className = 'master-fields';
    function label(text, control) {
      const element = document.createElement('label');
      element.append(text + ' ', control);
      fields.append(element);
      return control;
    }
    function number(text, min, max, step, value) {
      const input = document.createElement('input');
      Object.assign(input, { type: 'number', min, max, step, value });
      return label(text, input);
    }
    const preset = document.createElement('select');
    for (const [value, title] of [['raw', '原始直出'], ['audiobook', '有声书标准 −18 LUFS'], ['podcast', '播客饱满 −16 LUFS']]) {
      preset.add(new Option(title, value));
    }
    label('预设', preset);
    const gate = document.createElement('input');
    gate.type = 'checkbox';
    gate.disabled = true;
    preset.onchange = () => { gate.disabled = preset.value === 'raw'; };
    label('平滑底噪', gate);
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = '.wav,.mp3,audio/wav,audio/mpeg';
    label('背景音乐', file);
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'btn btn-sm';
    clear.textContent = '移除音乐';
    clear.onclick = () => { file.value = ''; decoded = null; };
    fields.append(clear);
    const musicDb = number('背景音量 dB', -42, 0, 1, -18);
    const duckDb = number('闪避幅度 dB', -36, 0, 1, -12);
    const attackMs = number('起效毫秒', 5, 1000, 5, 35);
    const releaseMs = number('恢复毫秒', 30, 5000, 10, 330);
    const introSec = number('音乐片头秒数', 0, 15, 0.1, 0);
    const fadeSec = number('片尾渐隐秒数', 0, 15, 0.1, 2);
    details.append(summary, fields);
    container?.append(details);
    let decoded = null;
    let exporting = false;

    async function exportAudio(format, inputs) {
      if (exporting) throw new Error('正在导出音频，请稍候。');
      exporting = true;
      details.setAttribute('aria-busy', 'true');
      try {
        const selected = file.files[0];
        const options = { preset: preset.value, roomGate: gate.checked,
          musicDb: musicDb.valueAsNumber, duckDb: duckDb.valueAsNumber,
          attackMs: attackMs.valueAsNumber, releaseMs: releaseMs.valueAsNumber,
          introSec: selected ? introSec.valueAsNumber : 0, fadeSec: fadeSec.valueAsNumber };
        const form = new FormData();
        form.set('format', format);
        form.set('options', JSON.stringify(options));
        if (format === 'srt' || format === 'zip') form.set('srt', await inputs.srt());
        if (format !== 'srt') form.set('voice', await inputs.wav(), 'voice.wav');
        if (selected && format !== 'srt') {
          if (selected.size > 32 * 1024 * 1024) throw new Error('请选择 32 MB 以内的背景音乐。');
          if (decoded?.file !== selected) {
            const prepared = await BreezeAudio.prepare(selected, 600);
            decoded = { file: selected, wav: prepared.blob };
            if (prepared.trimmed) toast('已使用背景音乐的前 10 分钟。');
          }
          form.set('music', decoded.wav, 'music.wav');
        }
        if (format === 'zip' && inputs.stems) form.set('stems', await inputs.stems(), 'stems.zip');
        const res = await fetch('/local/audio-export', { method: 'POST', body: form });
        if (!res.ok) throw new Error((await res.json()).error || '音频导出失败。');
        return res.blob();
      } finally {
        exporting = false;
        details.removeAttribute('aria-busy');
      }
    }
    return { enabled: () => Boolean(file.files.length) || preset.value !== 'raw', exportAudio };
  }

  return { bind };
})();
