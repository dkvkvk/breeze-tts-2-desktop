'use strict';

(function (global) {
  const rate = 24000;
  const limitSeconds = 30;

  // Detect sustained speech in 10 ms windows. Keep 80 ms of padding at each
  // edge so quiet consonants survive. Do not trim internal pauses.
  function trimEdges(samples, sampleRate) {
    const step = Math.max(1, Math.round(sampleRate / 100));
    const scan = [];
    let peak = 0;
    for (let i = 0; i < samples.length; i += step) {
      let power = 0;
      const end = Math.min(i + step, samples.length);
      for (let j = i; j < end; j++) power += samples[j] * samples[j];
      const level = Math.sqrt(power / (end - i));
      scan.push(level);
      peak = Math.max(peak, level);
    }
    const threshold = Math.max(0.003, Math.min(0.012, peak * 0.045));
    const isSpeech = (value, i) => value >= threshold &&
      (scan[i + 1] >= threshold || scan[i - 1] >= threshold);
    const first = scan.findIndex(isSpeech);
    if (first === -1) return samples.subarray(0, 0);
    const last = scan.findLastIndex(isSpeech);
    return samples.subarray(Math.max(0, first - 8) * step, (last + 9) * step);
  }

  async function render24k(samples, sourceRate) {
    if (sourceRate === rate) return samples;
    const offline = new OfflineAudioContext(1, Math.max(1, Math.round(samples.length * rate / sourceRate)), rate);
    const node = offline.createBufferSource();
    node.buffer = offline.createBuffer(1, samples.length, sourceRate);
    node.buffer.copyToChannel(samples, 0);
    node.connect(offline.destination);
    node.start();
    return (await offline.startRendering()).getChannelData(0);
  }

  function bind(container, onAccept, { source = false } = {}) {
    const { el, blobRegistry, bus } = global.VoiceTrackCore;
    const button = (label, onclick) => el('button', { type: 'button', class: 'btn btn-sm', onclick }, label);
    const start = button('麦克风直录', begin);
    const stop = button('停止录音', finish);
    const discard = button('取消', cancel);
    const accept = button('使用这段录音', use);
    const status = el('span', { class: 'vt-mic-status', role: 'status' }, '建议录制 3–15 秒干净单人声。');
    const timer = el('span', { class: 'vt-mic-timer', 'aria-label': '录音计时' });
    const canvas = el('canvas', { class: 'vt-mic-canvas', width: '480', height: '56', role: 'img', 'aria-label': '麦克风电平' });
    const audio = el('audio', { controls: true, preload: 'metadata', 'aria-label': '试听参考录音' });
    container.append(el('div', { class: 'vt-mic-actions' }, start, stop, discard, accept, timer), status, canvas, audio);

    let rec, file, url, wave, disposed = false;
    const context = canvas.getContext('2d');
    const offPage = bus.on('page:changed', () => {
      if (container.closest('[data-panel]')?.hidden) cancel();
    });
    const offTheme = bus.on('theme:changed', () => { if (wave) paint(wave); });
    global.addEventListener('pagehide', cancel);

    function sync() {
      start.disabled = Boolean(rec);
      start.textContent = file ? '重新录音' : '麦克风直录';
      stop.hidden = !rec?.recording;
      discard.hidden = !rec && !file;
      accept.hidden = audio.hidden = !file;
      canvas.hidden = !rec?.recording && !file;
      timer.hidden = !rec?.recording;
      if (!rec?.recording) timer.textContent = '';
    }

    function stopStream(stream) {
      stream?.getTracks().forEach(track => track.stop());
    }

    function release(r) {
      global.clearTimeout(r.timeout);
      global.clearInterval(r.timer);
      r.resolve?.();
      r.source?.disconnect();
      r.node?.disconnect();
      r.node?.port.close();
      stopStream(r.stream);
      r.audio?.close().catch(() => {});
    }

    function clearFile() {
      audio.pause();
      audio.removeAttribute('src');
      if (url) audio.load();
      if (url) blobRegistry.revoke(url);
      url = file = wave = null;
    }

    function cancel() {
      const active = rec;
      rec = null;
      if (active) release(active);
      clearFile();
      sync();
      status.textContent = '建议录制 3–15 秒干净单人声。';
    }

    function use() {
      if (!file || rec) return;
      const recorded = file;
      clearFile();
      sync();
      try {
        onAccept(recorded);
        status.textContent = source ? '已选用这段录音，选择目标音色即可变声。' : '已填入参考音频，请填写与录音一致的逐字稿。';
      } catch (error) {
        status.textContent = error.message || '录音未能填入，请重试。';
      }
    }

    function paint(samples) {
      if (!context) return;
      const { width, height } = canvas;
      context.clearRect(0, 0, width, height);
      context.fillStyle = getComputedStyle(canvas).getPropertyValue('--wave-active').trim() || 'currentColor';
      const bins = 96;
      for (let i = 0; i < bins; i++) {
        let level = 0;
        const end = Math.floor((i + 1) * samples.length / bins);
        for (let j = Math.floor(i * samples.length / bins); j < end; j++) level = Math.max(level, Math.abs(samples[j]));
        const bar = Math.max(1, Math.min(1, level) * (height - 5));
        context.fillRect(i * width / bins, (height - bar) / 2, width / bins - 1, bar);
      }
    }

    function fail(r, text) {
      if (rec !== r) return;
      rec = null;
      release(r);
      sync();
      status.textContent = text;
    }

    async function begin() {
      if (rec || disposed) return;
      if (!global.navigator.mediaDevices?.getUserMedia || !global.AudioWorkletNode) {
        status.textContent = '当前环境不支持麦克风录音，可以照常上传文件。';
        return;
      }
      clearFile();
      const r = rec = { chunks: [], length: 0 };
      sync();
      status.textContent = '正在等待麦克风权限…';
      try {
        r.stream = await global.navigator.mediaDevices.getUserMedia({
          audio: { channelCount: { ideal: 1 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        });
        if (rec !== r) return stopStream(r.stream);
        r.audio = new global.AudioContext();
        await r.audio.audioWorklet.addModule('/mic-worklet.js');
        if (rec !== r) return;
        await r.audio.resume();
        if (rec !== r) return;
        r.source = r.audio.createMediaStreamSource(r.stream);
        r.node = new global.AudioWorkletNode(r.audio, 'voicetrack-recorder', {
          channelCountMode: 'explicit', channelCount: 1, numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1]
        });
        const max = limitSeconds * r.audio.sampleRate;
        r.node.port.onmessage = ({ data }) => {
          if (rec !== r) return;
          if (data.done) return r.resolve?.();
          if (!(data.samples instanceof Float32Array)) return;
          const samples = data.samples.subarray(0, Math.max(0, max - r.length));
          if (samples.length) {
            r.chunks.push(samples);
            r.length += samples.length;
            if (r.recording) paint(samples);
          }
          if (r.length >= max) finish();
        };
        r.node.onprocessorerror = () => fail(r, '录音组件暂不可用。请重试或上传音频文件。');
        r.stream.getAudioTracks().forEach(track => track.addEventListener('ended', () => {
          if (r.recording) fail(r, '麦克风已断开。请检查设备，或上传音频文件。');
        }));
        r.source.connect(r.node).connect(r.audio.destination);
        r.recording = true;
        const started = performance.now();
        const tick = () => {
          const seconds = (performance.now() - started) / 1000;
          timer.textContent = Math.min(seconds, limitSeconds).toFixed(1) + ' 秒';
          if (seconds >= limitSeconds) finish();
        };
        r.timer = global.setInterval(tick, 100);
        tick();
        canvas.setAttribute('aria-label', '实时麦克风电平');
        sync();
        status.textContent = '录音中 · 建议 3–15 秒，最长 30 秒。';
      } catch (error) {
        const text = error.name === 'NotAllowedError' || error.name === 'SecurityError'
          ? '麦克风未获授权。请检查 Windows 的麦克风隐私设置，或直接上传文件。'
          : '无法启动麦克风。请检查设备是否可用，或直接上传文件。';
        fail(r, text);
      }
    }

    async function finish() {
      const r = rec;
      if (!r?.recording) return;
      r.recording = false;
      global.clearInterval(r.timer);
      stopStream(r.stream);
      sync();
      status.textContent = '正在裁剪首尾静音…';
      try {
        await new Promise(resolve => {
          r.resolve = resolve;
          r.timeout = global.setTimeout(resolve, 450);
          r.node.port.postMessage({ stop: true });
        });
        if (rec !== r) return;
        const sourceRate = r.audio.sampleRate;
        release(r);
        const joined = new Float32Array(r.length);
        let offset = 0;
        for (const chunk of r.chunks) { joined.set(chunk, offset); offset += chunk.length; }
        const trimmed = trimEdges(joined, sourceRate);
        if (trimmed.length < sourceRate / 4) throw new Error('录音太短或未检测到清晰人声。可以重录或上传文件。');
        const samples = await render24k(trimmed, sourceRate);
        if (rec !== r) return;
        const blob = global.BreezeAudio.encodeWav(samples);
        file = new File([blob], 'mic-' + Date.now() + '.wav', { type: blob.type });
        url = blobRegistry.create(file, container);
        audio.src = url;
        wave = samples;
        canvas.setAttribute('aria-label', '参考录音波形');
        rec = null;
        sync();
        paint(wave);
        const duration = samples.length / rate;
        status.textContent = duration.toFixed(1) + ' 秒 · 24 kHz 单声道' +
          (duration < 3 || duration > 15 ? ' · 建议 3–15 秒，可试听后决定是否重录。' : ' · 可试听后使用。');
      } catch (error) {
        fail(r, error.message || '无法处理录音，可以重录或上传文件。');
      }
    }

    sync();
    return { cancel, dispose() {
      disposed = true;
      cancel();
      offPage();
      offTheme();
      global.removeEventListener('pagehide', cancel);
      container.replaceChildren();
    } };
  }

  const api = { bind, trimEdges };
  if (global) global.VoiceTrackMicrophone = api;
  if (typeof module === 'object') module.exports = api;
})(typeof window === 'undefined' ? null : window);
