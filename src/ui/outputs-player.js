'use strict';

(function (global) {
  function parseCues(source) {
    const cues = [];
    const clock = value => {
      const [h, m, s, ms] = value.split(/[:,.]/).map(Number);
      return ((h * 60 + m) * 60000 + s * 1000 + ms) / 1000;
    };
    let offset = 0;
    // Keep raw offsets so one text edit never rewrites timing lines or other cues.
    for (const block of source.split(/(\r?\n[\t ]*\r?\n)/u)) {
      const position = offset;
      offset += block.length;
      const header = /^(?:\uFEFF)?(?:[ \t]*\d+[ \t]*\r?\n)?[ \t]*(\d+:\d{2}:\d{2}[,.]\d{3})\s+-->\s+(\d+:\d{2}:\d{2}[,.]\d{3})[^\r\n]*\r?\n/u.exec(block);
      if (!header) continue;
      const start = clock(header[1]);
      const end = clock(header[2]);
      const take = block.slice(header[0].length).replace(/[\r\n]+$/u, '');
      if (end > start && take.trim()) cues.push({
        start, end, text: take.replace(/\r\n/g, '\n'), from: position + header[0].length,
        to: position + header[0].length + take.length, eol: header[0].endsWith('\r\n') ? '\r\n' : '\n'
      });
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  function parseSrt(source) {
    return parseCues(String(source || '')).map(({ start, end, text }) => ({ start, end, text }));
  }

  function replaceCue(source, index, value) {
    const cue = parseCues(source)[index];
    if (!cue) throw new Error('找不到这句字幕。');
    const text = value.replace(/\r\n?/gu, '\n').trim();
    if (!text || /\n[\t ]*\n/u.test(text)) throw new Error('字幕不能为空，也不能包含空白行。');
    return source.slice(0, cue.from) + text.replaceAll('\n', cue.eol) + source.slice(cue.to);
  }

  function trimRange(input, output, duration) {
    if (input === '' || output === '') return null;
    const start = Number(input), end = Number(output);
    return Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(duration) &&
      start >= 0 && end - start >= 0.0001 && end <= duration ? { start, end } : null;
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
    const trim = $('out-trim');
    const trimToggle = $('out-trim-toggle');
    const input = $('out-in');
    const output = $('out-out');
    const preview = $('out-preview');
    const cut = $('out-cut');
    let source = '';
    let controller;
    let peaks = [];
    let cues = [];
    let openOrigin;
    let activeIndex = -1;
    let measuredDuration = 0;
    let frame = 0;
    let srtSource = '';
    let waveFormat = '';
    let drag = null;
    let playUntil = null;
    let trimming = false;
    let cutting = false;
    let editing = false;
    let saving = false;

    const duration = () => Number.isFinite(audio.duration) ? audio.duration : measuredDuration;
    const values = () => trimRange(input.value, output.value, duration());

    function controls() {
      trim.hidden = !trimming;
      trimToggle.setAttribute('aria-expanded', String(trimming));
      trimToggle.textContent = '区间裁剪';
      trimToggle.disabled = waveFormat !== 'wav' || !duration();
      trimToggle.title = waveFormat === 'wav' ? '选择开始和结束时间，另存为新成品' : '区间裁剪仅支持 WAV 成品。';
      const max = String(duration() || 0);
      input.max = output.max = max;
      preview.disabled = !values() || cutting;
      cut.disabled = !values() || cutting;
    }

    function stopPreview() {
      if (playUntil !== null) audio.pause();
      playUntil = null;
    }

    function setBounds(start, end) {
      input.value = String(start);
      output.value = String(end);
      controls();
      draw();
    }

    function resetTrim() {
      stopPreview();
      drag = null;
      trimming = false;
      input.value = output.value = '';
      canvas.classList.remove('is-trimming');
      canvas.setAttribute('aria-label', '波形与播放位置');
      controls();
    }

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
      const selection = trimming && (drag?.selection || values());
      if (selection && duration()) {
        const left = selection.start / duration() * width;
        const right = selection.end / duration() * width;
        context.save();
        context.fillStyle = getComputedStyle(canvas).getPropertyValue('--wave-active').trim();
        context.globalAlpha = 0.18;
        context.fillRect(left, 0, right - left, height);
        context.globalAlpha = 0.95;
        context.fillRect(left, 0, Math.max(1, devicePixelRatio * 2), height);
        context.fillRect(Math.max(0, right - devicePixelRatio * 2), 0, Math.max(1, devicePixelRatio * 2), height);
        context.restore();
      }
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
      if (playUntil !== null && audio.currentTime >= playUntil) {
        const end = playUntil;
        playUntil = null;
        audio.pause();
        audio.currentTime = end;
      }
      draw();
      const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
      $('out-clock').textContent = clock(audio.currentTime || 0) + ' / ' + clock(duration() || 0);
      const index = cueAt(cues, audio.currentTime);
      if (index === activeIndex) return;
      subtitles.children[activeIndex]?.removeAttribute('aria-current');
      activeIndex = index;
      if (index < 0) return;
      const active = subtitles.children[index];
      if (!active) return;
      active.setAttribute('aria-current', 'true');
      if (active.offsetTop < subtitles.scrollTop || active.offsetTop + active.offsetHeight > subtitles.scrollTop + subtitles.clientHeight) {
        subtitles.scrollTop = active.offsetTop - (subtitles.clientHeight - active.offsetHeight) / 2;
      }
    }

    function playAudio() {
      const current = controller;
      audio.play().catch(error => {
        if (controller !== current || current?.signal.aborted || error.name === 'AbortError') return;
        playUntil = null;
        VoiceTrackCore.toast('成品音频无法播放，请检查文件是否可用。');
      });
    }

    function seek(time, play) {
      if (!duration()) return;
      stopPreview();
      audio.currentTime = Math.min(duration(), Math.max(0, time));
      if (play) playAudio();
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
      for (const [index, cue] of items.entries()) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = cue.text;
        button.dataset.time = Math.floor(cue.start / 60) + ':' + String(Math.floor(cue.start % 60)).padStart(2,'0');
        button.title = '播放本句 · 双击或按 F2 编辑字幕';
        button.setAttribute('aria-keyshortcuts', 'F2');
        button.onclick = () => seek(cue.start, true);
        button.ondblclick = () => editCue(button, cue, index);
        button.onkeydown = event => {
          if (event.key === 'F2') { event.preventDefault(); editCue(button, cue, index); }
        };
        if (openOrigin) {
          const row = document.createElement('div');
          row.className = 'out-linked-cue';
          const edit = document.createElement('button');
          edit.type = 'button';
          edit.textContent = '定位原稿';
          edit.setAttribute('aria-label', '回到原稿修改第 ' + (index + 1) + ' 条字幕对应的台词');
          edit.onclick = () => {
            if (editing || saving) return VoiceTrackCore.toast('请先保存或取消字幕校对。');
            audio.pause();
            openOrigin(cue);
          };
          row.append(button, edit);
          fragment.append(row);
        } else fragment.append(button);
      }
      subtitles.replaceChildren(fragment);
      subtitles.scrollTop = 0;
      sync();
    }

    function editCue(button, cue, index) {
      if (editing || saving) return;
      const route = source;
      const { signal } = controller;
      editing = true;
      stopPreview();
      audio.pause();
      const textarea = document.createElement('textarea');
      textarea.value = cue.text;
      textarea.rows = Math.min(4, Math.max(2, cue.text.split('\n').length));
      textarea.setAttribute('aria-label', '编辑第 ' + (index + 1) + ' 句：Enter 保存，Shift+Enter 换行，Esc 取消');
      button.replaceWith(textarea);
      textarea.focus();
      textarea.select();
      textarea.onkeydown = async event => {
        if (event.isComposing || saving) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          textarea.replaceWith(button);
          editing = false;
          button.focus();
          return;
        }
        if (event.key !== 'Enter' || event.shiftKey) return;
        event.preventDefault();
        try {
          const body = replaceCue(srtSource, index, textarea.value);
          textarea.disabled = saving = true;
          await VoiceTrackCore.api(route + '/srt', {
            method: 'PUT', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body, signal
          });
          if (signal.aborted) return;
          srtSource = body;
          loadCues(parseSrt(srtSource));
          const row = subtitles.children[index];
          (row?.querySelector('button') || row)?.focus();
          VoiceTrackCore.toast('字幕已保存。');
        } catch (error) {
          if (!signal.aborted) {
            VoiceTrackCore.toast(error.message);
            textarea.disabled = false;
            textarea.focus();
          }
        } finally {
          if (!signal.aborted) {
            saving = false;
            editing = textarea.isConnected;
          }
        }
      };
    }

    async function open(route, hasSrt, format = 'wav', onOrigin) {
      if (source === route) {
        const paused = audio.paused;
        stopPreview();
        if (paused) playAudio();
        else audio.pause();
        return;
      }
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      source = route;
      openOrigin = onOrigin;
      waveFormat = format;
      srtSource = '';
      editing = saving = false;
      box.hidden = false;
      peaks = [];
      measuredDuration = 0;
      resetTrim();
      loadCues([]);
      status.textContent = '正在读取波形…';
      audio.src = source + '/audio';
      resetTrim();
      audio.playbackRate = Number(rate.value);
      playAudio();
      if (hasSrt) fetch(source + '/srt', { signal }).then(res => {
        if (!res.ok) throw new Error('字幕读取失败');
        return res.text();
      }).then(text => {
        if (!signal.aborted) {
          srtSource = text;
          loadCues(parseSrt(text));
        }
      }).catch(() => {
        if (!signal.aborted) VoiceTrackCore.toast('字幕读取失败，请重新打开这条成品。');
      });
      try {
        const response = await fetch(source + '/waveform', { signal });
        let result;
        if (response.ok) result = await response.json();
        else if (response.status === 415) {
          const raw = await fetch(route + '/audio', { signal });
          if (!raw.ok) throw new Error('无法读取音频');
          const buffer = await BreezeAudio.decode(await raw.arrayBuffer());
          if (signal.aborted) return;
          const width = Math.min(720, buffer.length);
          const decoded = Array.from({ length: width }, () => [0, 0]);
          // MP3/legacy recordings: use the same L/R peak envelope as the WAV cache.
          for (let ch = 0; ch < Math.min(2, buffer.numberOfChannels); ch++) {
            const data = buffer.getChannelData(ch);
            for (let i = 0; i < data.length; i++) {
              const bin = decoded[Math.floor(i * width / data.length)];
              bin[0] = Math.min(bin[0], data[i] * 32768);
              bin[1] = Math.max(bin[1], data[i] * 32768);
            }
          }
          result = { peaks: decoded, duration: buffer.duration };
        } else throw new Error('无法读取波形');
        if (signal.aborted) return;
        peaks = result.peaks;
        measuredDuration = result.duration;
        controls();
        status.textContent = '';
        draw();
      } catch (error) {
        if (!signal.aborted) status.textContent = error.message;
      }
    }

    function clear() {
      controller?.abort();
      source = waveFormat = srtSource = '';
      editing = saving = false;
      box.hidden = true;
      resetTrim();
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }

    function pointerTime(event) {
      const bounds = canvas.getBoundingClientRect();
      const fraction = bounds.width ? (event.clientX - bounds.left) / bounds.width : 0;
      const span = duration() || 0;
      const value = Math.min(span, Math.max(0, fraction * span));
      return Math.min(span, Math.round(value * 1000) / 1000);
    }

    trimToggle.onclick = () => {
      if (trimToggle.disabled) return;
      if (trimming) resetTrim();
      else {
        trimming = true;
        canvas.classList.add('is-trimming');
        canvas.setAttribute('aria-label', '拖拽选择裁剪区间，或输入起止时间');
        setBounds(0, duration());
        input.focus();
      }
      draw();
    };
    input.oninput = output.oninput = () => { stopPreview(); controls(); draw(); };
    preview.onclick = () => {
      const selection = values();
      if (!selection) return;
      audio.currentTime = selection.start;
      playUntil = selection.end;
      playAudio();
    };
    cut.onclick = async () => {
      const json = values();
      if (!json || cutting || !source) return;
      const { signal } = controller;
      cutting = true;
      controls();
      try {
        await VoiceTrackCore.api.json(source + '/trim', { method: 'POST', json });
        VoiceTrackCore.toast('裁剪已另存为新成品。');
        await VoiceTrackOutputs.load();
      } catch (error) {
        if (!signal.aborted) VoiceTrackCore.toast(error.message);
      } finally {
        cutting = false;
        controls();
      }
    };

    canvas.onpointerdown = event => {
      if (event.button !== 0 || !duration()) return;
      canvas.setPointerCapture(event.pointerId);
      if (!trimming) { seek(pointerTime(event)); return; }
      stopPreview();
      audio.pause();
      const position = pointerTime(event);
      drag = { id: event.pointerId, anchor: position, selection: { start: position, end: position } };
      draw();
    };
    canvas.onpointermove = event => {
      if (!canvas.hasPointerCapture(event.pointerId)) return;
      const position = pointerTime(event);
      if (!trimming) seek(position);
      else if (drag?.id === event.pointerId) {
        drag.selection = { start: Math.min(position, drag.anchor), end: Math.max(position, drag.anchor) };
        draw();
      }
    };
    canvas.onpointerup = event => {
      if (!canvas.hasPointerCapture(event.pointerId)) return;
      canvas.onpointermove(event);
      if (drag?.id === event.pointerId) {
        const { selection } = drag;
        drag = null;
        if (trimRange(selection.start, selection.end, duration())) setBounds(selection.start, selection.end);
        else draw();
      }
    };
    canvas.onlostpointercapture = () => { if (drag) { drag = null; draw(); } };
    rate.onchange = () => { audio.playbackRate = Number(rate.value); };
    audio.addEventListener('play', () => { cancelAnimationFrame(frame); drawWhilePlaying(); });
    audio.addEventListener('pause', () => { if (audio.paused) playUntil = null; cancelAnimationFrame(frame); sync(); });
    audio.addEventListener('timeupdate', sync);
    audio.addEventListener('loadedmetadata', () => { controls(); sync(); });
    new ResizeObserver(draw).observe(canvas);
    VoiceTrackCore.bus.on('theme:changed', draw);
    document.addEventListener('keydown', event => {
      if (box.hidden || box.closest('[data-panel]').hidden || document.querySelector('dialog[open]') ||
          event.altKey || event.ctrlKey || event.metaKey || event.target.closest('input,textarea,select,button,a,audio,[contenteditable]')) return;
      if (event.defaultPrevented || event.isComposing) return;
      if (trimming && ['KeyI', 'KeyO'].includes(event.code)) {
        event.preventDefault();
        const field = event.code === 'KeyI' ? input : output;
        field.value = String(Math.round(audio.currentTime * 1000) / 1000);
        field.oninput();
      } else if (event.code === 'Space') {
        event.preventDefault();
        if (audio.paused) playAudio();
        else audio.pause();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        seek(audio.currentTime + (event.key === 'ArrowLeft' ? -3 : 3));
      }
    });
    return { open, clear };
  }

  const api = { parseSrt, replaceCue, trimRange, cueAt, bind };
  if (global) global.VoiceTrackOutputPlayer = api;
  if (typeof module === 'object') module.exports = api;
})(typeof window === 'undefined' ? null : window);
