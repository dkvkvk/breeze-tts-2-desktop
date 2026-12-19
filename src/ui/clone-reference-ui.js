'use strict';

function bindCloneReference({ $, toast, ui, busy, resetPlayback, trialForm }) {
  const { api, bus, blobRegistry } = VoiceTrackCore;
  const { rate, limit, firstSentence, overview, inspect, select } = CloneReference;
  const input = $('c-file'), start = $('c-start'), end = $('c-end'), wave = $('c-wave');
  const original = $('c-original'), sample = $('c-sample'), quality = $('c-quality');
  const sentence = $('c-sentence'), trial = $('c-audition'), status = $('c-trial-status');
  let source, samples, peaks, suggestion, clip, active, drag, generation = 0, manual = false;
  const duration = () => samples.length / rate;
  const seconds = value => Number(value.toFixed(3));
  const level = db => Number.isFinite(db) ? db.toFixed(1) + ' dBFS' : '静音';

  function clearAudio(player) {
    player.hidden = true;
    if (!player.hasAttribute('src')) return;
    player.pause();
    blobRegistry.revoke(player.src);
    player.removeAttribute('src');
    player.load();
  }

  function stopTrial() {
    active?.abort();
    active = null;
    trial.textContent = '生成试读';
  }

  function invalidate() {
    stopTrial();
    clearAudio(sample);
    $('c-replay').hidden = true;
    status.textContent = '';
  }

  function pause() {
    if (active) { stopTrial(); status.textContent = '试读已停止。'; }
    original.pause();
    sample.pause();
  }

  function message(text, tone) {
    quality.textContent = text;
    quality.dataset.tone = tone;
  }

  function draw(from = start.valueAsNumber, to = end.valueAsNumber) {
    if (!samples) return;
    const ctx = wave.getContext('2d');
    const { width, height } = wave;
    const colors = getComputedStyle(wave);
    const x1 = width * from / duration(), x2 = width * to / duration();
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = colors.getPropertyValue('--accent-soft');
    ctx.fillRect(x1, 0, x2 - x1, height);
    const accent = colors.getPropertyValue('--wave-active');
    const muted = colors.getPropertyValue('--wave-inactive');
    for (let x = 0; x < width; x += 5) {
      const first = Math.floor(x / width * peaks.length);
      const last = Math.ceil((x + 5) / width * peaks.length);
      let peak = 0;
      for (let i = first; i < last; i++) peak = Math.max(peak, peaks[i]);
      const h = Math.max(2, Math.min(1, Math.sqrt(peak)) * (height - 8));
      ctx.fillStyle = x >= x1 && x < x2 ? accent : muted;
      ctx.fillRect(x, (height - h) / 2, 3, h);
    }
    ctx.fillStyle = accent;
    for (const x of [x1, x2]) ctx.fillRect(Math.min(width - 4, x), 0, 4, height);
  }

  function updateRange() {
    invalidate();
    clearAudio(original);
    clip = null;
    $('c-selection').textContent = '';
    $('c-listen').disabled = trial.disabled = true;
    if (!samples) return;
    const a = start.valueAsNumber, b = end.valueAsNumber;
    try {
      const selected = select(samples, a, b);
      const { seconds: length, rmsDb, peakDb, issues } = inspect(selected);
      clip = new File([BreezeAudio.encodeWav(selected)], 'reference.wav', { type: 'audio/wav' });
      original.src = blobRegistry.create(clip, original);
      original.hidden = false;
      $('c-listen').disabled = trial.disabled = false;
      $('c-selection').textContent = '采用 ' + a + '–' + b + ' 秒 · 共 ' + seconds(length) +
        ' 秒 · 平均电平 ' + level(rmsDb) + ' · 峰值 ' + level(peakDb);
      message(issues.join(' ') || '未发现明显音量或静音问题。请回听确认人声清晰、逐字稿一致。', issues.length ? 'warn' : 'ok');
      draw();
    } catch (error) {
      message(error.message, 'error');
      draw(0, 0);
    }
  }

  function setRange(a, b) {
    start.value = seconds(a);
    end.value = b >= duration() ? Math.floor(duration() * 1000) / 1000 : seconds(b);
    updateRange();
  }

  async function load() {
    const token = ++generation;
    const file = source = input.files[0];
    samples = peaks = suggestion = drag = null;
    updateRange();
    $('c-check').hidden = !file;
    $('c-range').hidden = $('c-trial').hidden = true;
    $('c-duration').textContent = '';
    if (!file) return;
    message('正在读取录音…', '');
    try {
      const buffer = await BreezeAudio.decode(await file.arrayBuffer());
      if (token !== generation) return;
      const mono = await BreezeAudio.toMono24k(buffer);
      if (token !== generation) return;
      samples = mono.getChannelData(0);
      ({ peaks, suggestion } = overview(samples));
      $('c-duration').textContent = '原录音 ' + seconds(duration()) + ' 秒 · ' +
        (duration() > limit ? '默认仅取前 30 秒，可调整' : '可拖动波形截取，最长 30 秒');
      start.max = end.max = duration();
      const suggest = $('c-suggest');
      suggest.hidden = !suggestion;
      if (suggestion) suggest.textContent = '采用建议段 ' + suggestion.map(seconds).join('–') + ' 秒';
      $('c-range').hidden = false;
      $('c-trial').hidden = $('c-upload').hidden;
      setRange(0, Math.min(limit, duration()));
      syncSentence();
    } catch (error) {
      if (token === generation) message('无法读取参考录音，请更换文件。' + error.message, 'error');
    }
  }

  function reference() {
    if (!input.files[0]) throw new Error('请先选择参考录音。');
    if (source !== input.files[0]) throw new Error('参考录音已更换，请重新选择文件。');
    if (!clip) throw new Error(quality.textContent || '请先选择有效录音范围。');
    return clip;
  }

  function syncSentence() {
    if (manual) return;
    const text = firstSentence($('c-text').value);
    if (sentence.value !== text) {
      sentence.value = text;
      invalidate();
    }
  }

  function play(player) {
    player.currentTime = 0;
    player.play().catch(error => { if (error.name !== 'AbortError') toast('无法自动播放，请点击播放器试听。'); });
  }

  async function audition() {
    if (active) { pause(); return; }
    if (busy()) return toast('已有合成任务，请稍后试读。');
    const transcript = $('c-reftext').value.trim();
    if (!transcript) { $('c-reftext').focus(); return toast('请先填写与选区一致的逐字稿。'); }
    syncSentence();
    const text = sentence.value.trim();
    if (!text) { sentence.focus(); return toast('请填写试读短句或输入台词。'); }
    invalidate();
    original.pause();
    ui.player?.pause();
    resetPlayback();
    const controller = active = new AbortController();
    trial.textContent = '停止试读';
    status.textContent = '正在生成小样…';
    try {
      const body = trialForm(text, reference(), transcript);
      const { signal } = controller;
      const response = await api('/api/speech', { method: 'POST', body, signal });
      const part = await BreezeLongform.readPcm(response, rate * 60, signal);
      signal.throwIfAborted();
      sample.src = blobRegistry.create(BreezeLongform.wav([part], 0), sample);
      sample.hidden = $('c-replay').hidden = false;
      status.textContent = '试读 ' + (part.samples / rate).toFixed(1) + ' 秒。确认后可生成正文，或保存音色用于长文。';
      play(sample);
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = '试读失败。' + error.message;
    } finally {
      if (active === controller) {
        active = null;
        trial.textContent = '生成试读';
      }
    }
  }

  function mode(upload) {
    $('c-trial').hidden = !upload || !samples;
    if (!upload) pause();
  }

  input.addEventListener('change', load);
  for (const field of [start, end]) field.oninput = updateRange;
  $('c-suggest').onclick = () => setRange(...suggestion);
  $('c-reset').onclick = () => setRange(0, Math.min(limit, duration()));
  const position = e => {
    const box = wave.getBoundingClientRect();
    return duration() * Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
  };
  wave.onpointerdown = e => {
    if (!samples || e.button !== 0 || !e.isPrimary) return;
    wave.setPointerCapture(e.pointerId);
    drag = position(e);
  };
  wave.onpointermove = e => {
    if (drag == null || !e.isPrimary) return;
    const current = position(e);
    draw(Math.min(drag, current), Math.max(drag, current));
  };
  wave.onpointerup = e => {
    if (drag == null || !e.isPrimary) return;
    const current = position(e);
    if (Math.abs(current - drag) >= 0.01) setRange(Math.min(drag, current), Math.max(drag, current));
    else draw();
    drag = null;
  };
  wave.onpointercancel = () => { drag = null; draw(); };
  $('c-text').addEventListener('input', syncSentence);
  sentence.oninput = () => { manual = Boolean(sentence.value.trim()); invalidate(); };
  $('c-first').onclick = () => { manual = false; syncSentence(); };
  for (const field of [$('c-reftext'), $('c-cfg'), $('c-temp'), $('c-seed')]) field.addEventListener('input', invalidate);
  $('c-rand').addEventListener('click', invalidate);
  for (const player of [original, sample]) {
    player.onplay = () => {
      if ($('c-upload').hidden || input.closest('[data-panel]').hidden) return player.pause();
      (player === original ? sample : original).pause();
      ui.player?.pause();
      resetPlayback();
    };
  }
  $('c-listen').onclick = () => play(original);
  $('c-replay').onclick = () => play(sample);
  trial.onclick = audition;
  bus.on('theme:changed', () => draw());
  bus.on('page:changed', page => { if (page !== 'clone') pause(); });
  bus.on('lexicon:changed', invalidate);
  bus.on('models:changed', invalidate);
  return { reference, mode, pause, busy: () => Boolean(active), isCurrent: file => file === clip && source === input.files[0] };
}
