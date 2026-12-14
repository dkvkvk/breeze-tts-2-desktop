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
    const tone = document.createElement('select');
    for (const [value, title] of [['raw', '原味直出'], ['warm', '温暖近讲'], ['clear', '清晰播讲']]) {
      tone.add(new Option(title, value));
    }
    label('质感', tone);
    const fx = label('戏剧滤镜', document.createElement('select'));
    for (const [id, title] of [['clean', '干声'], ['phone', '电话听筒'], ['radio', '对讲机'], ['megaphone', '广播喇叭']]) {
      fx.add(new Option(title, id));
    }
    const deEsser = document.createElement('input');
    deEsser.type = 'checkbox';
    deEsser.className = 'master-deesser';
    label('柔和去齿音（减少 s/sh 刺耳感）', deEsser);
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
    const progress = document.createElement('span');
    progress.setAttribute('role', 'status');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn-sm';
    cancel.textContent = '取消导出';
    cancel.hidden = true;
    fields.append(progress, cancel);
    let controller;
    cancel.onclick = () => controller?.abort();
    const musicDb = number('背景音量 dB', -42, 0, 1, -18);
    const duckDb = number('闪避幅度 dB', -36, 0, 1, -12);
    const attackMs = number('起效毫秒', 5, 1000, 5, 35);
    const releaseMs = number('恢复毫秒', 30, 5000, 10, 330);
    const introSec = number('音乐片头秒数', 0, 15, 0.1, 0);
    const fadeSec = number('片尾渐隐秒数', 0, 15, 0.1, 2);
    const meter = document.createElement('output');
    meter.className = 'master-meter';
    meter.title = '编码前 24 kHz 母带实测；无有效信号时显示 —';
    details.append(summary, fields, meter);
    container?.append(details);
    let decoded = null;
    let exporting = false;

    async function exportAudio(format, inputs) {
      if (exporting) throw new Error('正在导出音频，请稍候。');
      exporting = true;
      const page = container?.closest('[data-panel]')?.dataset.panel || 'outputs';
      const id = 'master';
      if (window.VoiceTrackMaster.running) {
        exporting = false;
        throw new Error('已有母带任务，请稍候。');
      }
      window.VoiceTrackMaster.running = true;
      controller = new AbortController();
      cancel.hidden = false;
      VoiceTrackCore.bus.emit('task:progress', { id, kind: 'master', label: '母带导出', page,
        count: '准备音频', done: 0, total: 8, stop: () => controller?.abort() });
      meter.textContent = '';
      progress.textContent = '正在准备音频…';
      details.setAttribute('aria-busy', 'true');
      try {
        const selected = file.files[0];
        const options = { preset: preset.value, fx: fx.value, tone: tone.value, deEsser: deEsser.checked, roomGate: !gate.disabled && gate.checked,
          musicDb: musicDb.valueAsNumber, duckDb: duckDb.valueAsNumber,
          attackMs: attackMs.valueAsNumber, releaseMs: releaseMs.valueAsNumber,
          introSec: selected ? introSec.valueAsNumber : 0, fadeSec: fadeSec.valueAsNumber };
        const form = new FormData();
        form.set('format', format);
        form.set('options', JSON.stringify(options));
        if (format === 'srt' || format === 'zip') form.set('srt', await inputs.srt());
        if (inputs.outputId) form.set('outputId', inputs.outputId);
        else if (format !== 'srt') form.set('voice', await inputs.wav(), 'voice.wav');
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
        controller.signal.throwIfAborted();
        progress.textContent = '正在渲染母带…';
        const res = await VoiceTrackCore.api('/local/master', { method: 'POST', body: form, signal: controller.signal });
        const value = inputs.outputId ? await res.json() : await res.blob();
        if (format !== 'srt') {
          const number = raw => raw != null && Number.isFinite(Number(raw)) ? Number(raw).toFixed(1) : '—';
          const lufs = inputs.outputId ? value.measuredLufs : res.headers.get('X-VoiceTrack-Measured-Lufs');
          const peak = inputs.outputId ? value.truePeakDbtp : res.headers.get('X-VoiceTrack-True-Peak-Dbtp');
          meter.textContent = '已导出 · ' + number(lufs) + ' LUFS · 峰值 ' + number(peak) + ' dBTP';
          toast(meter.textContent);
        }
        return value;
      } catch (error) {
        if (error.name === 'AbortError') throw new Error('已取消音频导出。');
        throw error;
      } finally {
        window.VoiceTrackMaster.running = false;
        VoiceTrackCore.bus.emit('task:finish', { id });
        progress.textContent = '';
        cancel.hidden = true;
        controller = null;
        exporting = false;
        details.removeAttribute('aria-busy');
      }
    }
    return { enabled: () => Boolean(file.files.length) || fx.value !== 'clean' || deEsser.checked || tone.value !== 'raw' || preset.value !== 'raw', exportAudio };
  }

  return { bind };
})();
