'use strict';

const VoiceConversion = (() => {
  const presets = {
    rhythm: { keep: 12, temperature: 0.2 },
    balanced: { keep: 6, temperature: 0.3 },
    transform: { keep: 0, temperature: 0.5 }
  };
  function position(seconds, from, to) {
    return from > 0 && to > 0 && Number.isFinite(seconds + from + to)
      ? Math.max(0, Math.min(1, seconds / from)) * to : 0;
  }
  function validate(files) {
    if (!files.length || files.length > 20) throw new Error('一次请选择 1–20 条录音。');
    if (files.some(f => !f.size || f.size > 32 * 1048576 || !/\.(wav|mp3|m4a|flac|ogg)$/i.test(f.name))) {
      throw new Error('请使用单个不超过 32 MiB 的 WAV、MP3、M4A、FLAC 或 OGG 文件。');
    }
  }
  function waveform(data, bins = 320) {
    const samples = new Int16Array(data, 44);
    const peaks = new Float32Array(bins);
    for (let i = 0; i < samples.length; i++) {
      const bin = Math.floor(i / samples.length * bins);
      peaks[bin] = Math.max(peaks[bin], Math.abs(samples[i]) / 32768);
    }
    return peaks;
  }
  async function run(files, signal, convert, archive, progress) {
    validate(files);
    const results = [];
    for (const [index, file] of files.entries()) {
      if (signal.aborted) break;
      progress(index, '正在转换');
      try {
        const result = await convert(file, signal);
        signal.throwIfAborted();
        // Once a completed take starts archiving, let the atomic save finish.
        try { result.item = await archive(result); } catch { result.item = null; }
        results.push(result);
        progress(index, result.item ? '已归档' : '请下载保存', result);
      } catch (error) {
        if (signal.aborted) break;
        progress(index, '未完成：' + error.message);
      }
    }
    return results;
  }
  return { presets, position, validate, waveform, run };
})();
if (typeof module === 'object') module.exports = VoiceConversion;

function bindConvertUI({ $, toast, speech }) {
  const { bus, el, blobRegistry } = VoiceTrackCore;
  const get = key => $('v-' + key);
  const source = get('file'), go = get('go'), stop = get('stop'), out = get('out');
  const master = VoiceTrackMaster.bind(get('master'));
  const rows = get('queue'), status = get('status'), save = get('save'), zip = get('zip');
  const buttons = [get('original'), get('converted')];
  const players = [get('a'), get('b')];
  const waves = [get('wave-a'), get('wave-b')];
  const presetButtons = [...get('presets').querySelectorAll('button')];
  let controller, selected, side = 1, rowsDone = [], masterBusy = false;
  function preset(name) {
    const settings = VoiceConversion.presets[name];
    if (settings) {
      get('keep').value = settings.keep;
      get('temp').value = settings.temperature;
    }
    for (const button of presetButtons) button.setAttribute('aria-pressed', String(button.dataset.style === name));
  }
  for (const button of presetButtons) button.onclick = () => preset(button.dataset.style);
  get('keep').oninput = get('temp').oninput = () => preset('');
  preset('balanced');

  function paint() {
    if (!selected) return;
    const player = players[side];
    const fraction = VoiceConversion.position(player.currentTime, player.duration, 1);
    waves.forEach((canvas, index) => {
      const context = canvas.getContext('2d');
      const style = getComputedStyle(canvas);
      const active = style.getPropertyValue('--wave-active'), inactive = style.getPropertyValue('--wave-inactive');
      const { width, height } = canvas;
      const peaks = selected.peaks[index];
      context.clearRect(0, 0, width, height);
      context.globalAlpha = index === side ? 1 : 0.6;
      peaks.forEach((peak, i) => {
        const size = Math.max(2, peak * height);
        context.fillStyle = i / peaks.length <= fraction ? active : inactive;
        context.fillRect(i * width / peaks.length, (height - size) / 2, width / peaks.length - 1, size);
      });
    });
  }
  function choose(index) {
    const before = players[side], next = players[index];
    const resume = !before.paused;
    const seconds = VoiceConversion.position(before.currentTime, before.duration, next.duration);
    before.pause();
    side = index;
    players.forEach((audio, i) => {
      audio.hidden = i !== index;
      buttons[i].setAttribute('aria-pressed', String(i === index));
    });
    next.currentTime = seconds;
    next.volume = before.volume;
    next.playbackRate = before.playbackRate;
    next.muted = before.muted;
    if (resume) next.play().catch(() => toast('请点播放继续试听。'));
    paint();
  }
  buttons.forEach((button, i) => {
    button.onclick = () => choose(i);
    players[i].ontimeupdate = paint;
    players[i].onloadedmetadata = () => {
      if (players.every(p => p.duration > 0)) buttons.forEach(b => { b.disabled = false; });
    };
  });
  function clear() {
    selected = null;
    out.hidden = true;
    players.forEach(audio => { audio.pause(); audio.removeAttribute('src'); audio.load(); });
    blobRegistry.clear(out);
  }
  function show(result) {
    clear();
    selected = result;
    get('title').textContent = result.name + ' · ' + result.voice;
    out.hidden = false;
    side = 1;
    players.forEach((audio, i) => {
      audio.hidden = i !== side;
      buttons[i].setAttribute('aria-pressed', String(i === side));
      buttons[i].disabled = true;
      audio.src = blobRegistry.create(i ? result.audio : result.source, out);
    });
    paint();
  }
  bus.on('theme:changed', paint);
  bus.on('page:changed', page => { if (page !== 'convert') players.forEach(p => p.pause()); else paint(); });
  function filesChanged() {
    const files = [...source.files];
    try { VoiceConversion.validate(files); }
    catch (error) { source.value = ''; toast(error.message); return; }
    get('text').disabled = files.length > 1;
    get('text').placeholder = files.length > 1 ? '批量转换按各条录音自动匹配时长。' : '可选，填写与录音一致的文字。';
    status.textContent = '已选 ' + files.length + ' 条 · ' + files.map(f => f.name).join('、');
  }
  source.onchange = filesChanged;
  function accept(files) {
    if (controller) throw new Error('请先停止当前变声任务。');
    VoiceConversion.validate(files);
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    source.files = transfer.files;
    filesChanged();
  }
  VoiceTrackMicrophone.bind(get('mic'), file => accept([file]), { source: true });
  const drop = get('drop');
  drop.ondragover = event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; };
  drop.ondrop = event => {
    event.preventDefault();
    try { accept([...event.dataTransfer.files]); } catch (error) { toast(error.message); }
  };
  VoiceTrackCore.handoff.receive('convert', files => {
    accept(files);
    switchTab('convert');
  });
  bus.on('convert:files', files => { try { accept(files); } catch (error) { toast(error.message); } });
  const archive = result => VoiceTrackOutputs.save({ source: '变声转换', title: result.name, voice: result.voice,
    voiceRefs: [{ voiceId: result.voiceId, displayName: result.voice }],
    durationSec: result.seconds, text: result.text, audioBlob: result.audio });
  function lock(value) {
    go.disabled = source.disabled = get('voice').disabled = get('options').disabled = value;
    stop.disabled = !value;
  }
  go.onclick = async () => {
    if (controller || masterBusy || speech.busy()) return toast('请先等待当前音频任务结束。');
    const files = [...source.files];
    try { VoiceConversion.validate(files); } catch (error) { return toast(error.message); }
    if (get('voice').selectedOptions[0]?.dataset.missing) return toast('原音色缺失，请重新选择。');
    const voice = get('voice').value;
    if (!voice) return toast('请先选择目标音色。');
    if (['keep', 'temp', 'seed'].some(key => !get(key).checkValidity())) return toast('请检查高级参数的填写范围。');
    const displayVoice = state.voices.find(v => v.id === voice)?.metadata?.display_name || voice;
    const text = files.length === 1 ? get('text').value.trim() : '';
    const fields = { voice_id: voice, keep_acoustic: get('keep').value, temperature: get('temp').value, seed: get('seed').value };
    if (text) fields.text = text;
    const task = controller = new AbortController();
    const id = 'convert';
    stop.onclick = () => task.abort();
    clear();
    lock(true);
    zip.disabled = true;
    rowsDone = [];
    const entries = files.map(file => el('li', {}, el('span', {}, file.name), el('small', {}, '等待中')));
    rows.replaceChildren(...entries);
    async function convert(file, signal) {
      const original = await BreezeAudio.prepare(file, 120);
      if (original.trimmed) throw new Error('单条录音限 120 秒，请分段后重试。');
      signal.throwIfAborted();
      const name = file.name.replace(/\.[^.]+$/, '');
      const form = new FormData();
      form.set('source', original.blob, name + '.wav');
      for (const [key, value] of Object.entries(fields)) form.set(key, value);
      const response = await fetch('/api/convert', { method: 'POST', body: form, signal });
      const clip = await BreezeLongform.readPcm(response, 120 * 24000, signal);
      const audio = BreezeLongform.wav([{ ...clip, start: 0 }], 0);
      const peaks = await Promise.all([original.blob, audio].map(async blob => VoiceConversion.waveform(await blob.arrayBuffer())));
      return { name, source: original.blob, audio, peaks, seconds: clip.samples / 24000, voice: displayVoice, voiceId: voice, text };
    }
    function progress(index, label, result) {
      status.textContent = '第 ' + (index + 1) + ' / ' + files.length + ' 条 · ' + label;
      const row = entries[index];
      row.querySelector('small').textContent = label;
      const done = index + Number(label !== '正在转换');
      bus.emit('task:progress', { id, page: 'convert', label: '变声转换', count: (index + 1) + '/' + files.length + ' 条',
        total: files.length, done, stop: () => task.abort() });
      if (result) {
        row.append(el('button', { type: 'button', class: 'btn btn-sm', onclick: () => show(result) }, '对比试听'));
        if (!selected) show(result);
      }
    }
    try {
      rowsDone = await VoiceConversion.run(files, task.signal, convert, archive, progress);
      const archived = rowsDone.filter(row => row.item).length;
      status.textContent = (task.signal.aborted ? '已停止' : '处理结束') + ' · 完成 ' + rowsDone.length +
        '/' + files.length + ' 条，已归档 ' + archived + ' 条。' + (archived < rowsDone.length ? '未归档的成品请下载。' : '');
    } catch (error) { toast(error.message); }
    finally {
      bus.emit('task:finish', { id });
      controller = null;
      lock(false);
      zip.disabled = !rowsDone.length;
    }
  };
  zip.onclick = async () => {
    zip.disabled = go.disabled = true;
    try {
      const entries = [];
      for (const [i, item] of rowsDone.entries()) {
        const name = String(i + 1).padStart(2, '0') + '_' + item.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80) + '.wav';
        entries.push({ name, data: new Uint8Array(await item.audio.arrayBuffer()) });
      }
      downloadBlob(BreezeAudio.buildZip(entries), '变声成品.zip');
    } catch (error) { toast(error.message); }
    finally { zip.disabled = go.disabled = false; }
  };
  get('download').onclick = () => { if (selected) downloadBlob(selected.audio, selected.name + '.wav'); };
  save.onclick = async () => {
    const target = selected;
    if (!target || masterBusy) return;
    if (!master.enabled()) return toast('请选择母带预设或背景音乐。');
    masterBusy = save.disabled = true;
    try {
      const audio = await master.exportAudio('wav', { wav: () => target.audio });
      const name = target.name + ' · 母带';
      const item = await archive({ ...target, name, audio, seconds: (audio.size - 44) / 48000 });
      if (item) toast('母带已另存至成品库。');
      else { downloadBlob(audio, name + '.wav'); toast('未能归档，已导出 WAV。'); }
    } catch (error) { toast(error.message); }
    finally { masterBusy = save.disabled = false; }
  };
}
