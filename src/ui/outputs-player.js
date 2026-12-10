'use strict';

(function (global) {
  function parseSrt(source) {
    const cues = [];
    const clock = value => {
      const [h, m, s, ms] = value.split(/[:,.]/).map(Number);
      return h * 3600 + m * 60 + s + ms / 1000;
    };
    for (const block of String(source || '').trim().split(/\r?\n[\t ]*\r?\n/)) {
      const lines = block.split(/\r?\n/);
      const i = lines.findIndex(line => line.includes('-->'));
      if (i < 0 || i > 1) continue;
      const times = /^\s*(\d+:\d{2}:\d{2}[,.]\d{3})\s+-->\s+(\d+:\d{2}:\d{2}[,.]\d{3})(?:\s.*)?$/.exec(lines[i]);
      if (!times) continue;
      const start = clock(times[1]);
      const end = clock(times[2]);
      const text = lines.slice(i + 1).join('\n');
      if (end > start && text.trim()) cues.push({ start, end, text });
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  function cueAt(cues, time) {
    let lo = 0;
    let hi = cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cues[mid].start <= time) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo - 1; i >= 0; i--) {
      if (time < cues[i].end) return i;
    }
    return -1;
  }

  function bind({ box, audio, canvas, subtitles, status, rate }) {
    const context = canvas.getContext('2d');
    let source = '';
    let controller;
    let peaks = [];
    let cues = [];
    let activeIndex = -1;
    let measuredDuration = 0;
    let frame = 0;

    const duration = () => Number.isFinite(audio.duration) ? audio.duration : measuredDuration;
    function draw() {
      const displayWidth = canvas.clientWidth;
      const displayHeight = canvas.clientHeight;
      if (!displayWidth || !displayHeight) return;
      const width = Math.round(displayWidth * devicePixelRatio);
      const height = Math.round(displayHeight * devicePixelRatio);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const percent = duration() ? audio.currentTime / duration() : 0;
      const cursor = Math.min(width, Math.max(0, percent * width));
      context.clearRect(0, 0, width, height);
      const center = height / 2;
      const step = width / Math.max(1, peaks.length);
      const theme = getComputedStyle(canvas);
      const colors = [theme.getPropertyValue('--wave-active').trim(), theme.getPropertyValue('--wave-inactive').trim()];
      for (let layer = 0; layer < 2; layer++) {
        context.beginPath();
        context.strokeStyle = colors[layer];
        context.lineWidth = Math.max(1, step * 0.75) || 1;
        for (let index = 0; index < peaks.length; index++) {
          const x = index * step + step / 2;
          if ((x <= cursor) !== (layer === 0)) continue;
          const [min, max] = peaks[index];
          context.moveTo(x, center - max * center / 32768);
          context.lineTo(x, center - min * center / 32768 + 1);
        }
        context.stroke();
      }
      context.fillStyle = colors[0];
      context.fillRect(cursor, 0, Math.max(1, devicePixelRatio * 2), height);
      canvas.setAttribute('aria-valuenow', String(Math.round(percent * 100)));
    }

    function sync() {
      draw();
      const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
      $('out-clock').textContent = clock(audio.currentTime || 0) + ' / ' + clock(duration() || 0);
      const index = cueAt(cues, audio.currentTime);
      if (index === activeIndex) return;
      subtitles.children[activeIndex]?.removeAttribute('aria-current');
      activeIndex = index;
      if (index < 0) return;
      const active = subtitles.children[index];
      active.setAttribute('aria-current', 'true');
      if (active.offsetTop < subtitles.scrollTop || active.offsetTop + active.offsetHeight > subtitles.scrollTop + subtitles.clientHeight) {
        subtitles.scrollTop = active.offsetTop - (subtitles.clientHeight - active.offsetHeight) / 2;
      }
    }

    function seek(time, play) {
      if (!duration()) return;
      audio.currentTime = Math.min(duration(), Math.max(0, time));
      if (play) audio.play().catch(() => {});
      sync();
    }

    function drawWhilePlaying() {
      sync();
      if (!audio.paused && !box.hidden && !box.closest('[data-panel]').hidden) frame = requestAnimationFrame(drawWhilePlaying);
    }

    function loadCues(items) {
      cues = items;
      activeIndex = -1;
      subtitles.hidden = !items.length;
      const fragment = document.createDocumentFragment();
      for (const cue of items) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = cue.text;
        button.onclick = () => seek(cue.start, true);
        fragment.append(button);
      }
      subtitles.replaceChildren(fragment);
      subtitles.scrollTop = 0;
      sync();
    }

    async function open(route, hasSrt) {
      if (source === route) {
        if (audio.paused) audio.play().catch(() => {});
        else audio.pause();
        return;
      }
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      source = route;
      box.hidden = false;
      peaks = [];
      measuredDuration = 0;
      loadCues([]);
      status.textContent = '正在读取波形…';
      audio.src = source + '/audio';
      audio.playbackRate = Number(rate.value);
      audio.play().catch(() => {});
      if (hasSrt) fetch(source + '/srt', { signal }).then(res => {
        if (!res.ok) throw new Error('字幕读取失败');
        return res.text();
      }).then(text => {
        if (!signal.aborted) loadCues(parseSrt(text));
      }).catch(() => {});
      try {
        const response = await fetch(source + '/waveform', { signal });
        let result;
        if (response.ok) result = await response.json();
        else if (response.status === 415) {
          const raw = await fetch(route + '/audio', { signal });
          if (!raw.ok) throw new Error('无法读取音频');
          const buffer = await BreezeAudio.decode(await raw.arrayBuffer());
          if (signal.aborted) return;
          const data = buffer.getChannelData(0);
          const width = Math.min(720, data.length);
          const decoded = Array.from({ length: width }, () => [0, 0]);
          for (let i = 0; i < data.length; i++) {
            const bin = decoded[Math.floor(i * width / data.length)];
            bin[0] = Math.min(bin[0], data[i] * 32768);
            bin[1] = Math.max(bin[1], data[i] * 32768);
          }
          result = { peaks: decoded, duration: buffer.duration };
        } else throw new Error('无法读取波形');
        if (signal.aborted) return;
        peaks = result.peaks;
        measuredDuration = result.duration;
        status.textContent = '';
        draw();
      } catch (error) {
        if (!signal.aborted) status.textContent = error.message;
      }
    }

    function clear() {
      controller?.abort();
      source = '';
      box.hidden = true;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }

    function pointer(event) {
      const bounds = canvas.getBoundingClientRect();
      seek((event.clientX - bounds.left) / bounds.width * duration());
    }

    canvas.onpointerdown = event => { canvas.setPointerCapture(event.pointerId); pointer(event); };
    canvas.onpointermove = event => { if (canvas.hasPointerCapture(event.pointerId)) pointer(event); };
    canvas.onpointerup = event => { if (canvas.hasPointerCapture(event.pointerId)) pointer(event); };
    rate.onchange = () => { audio.playbackRate = Number(rate.value); };
    audio.addEventListener('play', () => { cancelAnimationFrame(frame); drawWhilePlaying(); });
    audio.addEventListener('pause', () => { cancelAnimationFrame(frame); sync(); });
    audio.addEventListener('timeupdate', sync);
    audio.addEventListener('loadedmetadata', sync);
    new ResizeObserver(draw).observe(canvas);
    VoiceTrackCore.bus.on('theme:changed', draw);
    document.addEventListener('keydown', event => {
      if (box.hidden || box.closest('[data-panel]').hidden || document.querySelector('dialog[open]') ||
          event.altKey || event.ctrlKey || event.metaKey || event.target.closest('input,textarea,select,button,a,audio,[contenteditable]')) return;
      if (event.code === 'Space') {
        event.preventDefault();
        if (audio.paused) audio.play().catch(() => {});
        else audio.pause();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        seek(audio.currentTime + (event.key === 'ArrowLeft' ? -3 : 3));
      }
    });
    return { open, clear };
  }

  const api = { parseSrt, cueAt, bind };
  if (global) global.VoiceTrackOutputPlayer = api;
  if (typeof module === 'object') module.exports = api;
})(typeof window === 'undefined' ? null : window);
