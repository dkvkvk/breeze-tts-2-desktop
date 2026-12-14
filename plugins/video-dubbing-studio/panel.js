'use strict';
VoiceTrackPlugins.register('video-dubbing-studio', async function (root, api) {
  const load = name => import(api.apiBase.replace(/\/api$/, '/assets/') + name + '.js?v=' + encodeURIComponent(api.version));
  const [{ HZ, MAX_SAMPLES, parseCaptions, plan }, { monitor }, { editor }, render] =
    await Promise.all(['cues', 'monitor', 'editor', 'render'].map(load));
  const { bus } = api.core;
  const get = id => root.querySelector('#vd-' + id);
  const page = 'plugin:' + api.id;
  let cues = [], plans = [], movieSamples = 0, position = 0;
  let active, reading = false, disposed = false, track, moviePending = false;
  const busy = () => !!active || reading;
  const validDuration = () => !moviePending && movieSamples <= MAX_SAMPLES &&
    (!movieSamples || (cues.at(-1)?.endMs || 0) * 24 <= movieSamples);
  const complete = () => cues.length > 0 && plans.every(p => p.pcm) && validDuration();

  function message(text, error = false) {
    get('status').textContent = text;
    get('status').dataset.error = String(error);
  }
  const player = monitor(root, api, seconds => {
    position = seconds;
    rows.position(position, plans);
  }, duration => {
    movieSamples = Math.round(duration * HZ);
    moviePending = !Number.isSafeInteger(movieSamples) || movieSamples <= 0;
    get('duration').textContent = moviePending ? '无法读取时长' : '片长 ' + duration.toFixed(2) + ' 秒';
    refresh();
  }, message);

  const rows = editor(root, api, {
    seek: seconds => player.seek(seconds),
    rerecord: index => record(index),
    edit(index, name, value) {
      if (busy() || cues[index][name] === value) return;
      Object.assign(cues[index], { [name]: value, raw: null, fitted: null });
      invalidate();
      updatePlan(index);
      rows.position(position, plans);
      controls();
      message('第 ' + (index + 1) + ' 句已改动，需重新录制。');
    }
  });

  function invalidate() {
    delete get('status').dataset.outputId;
    if (track) player.setTrack(null);
    track = null;
  }

  function updatePlan(i) {
    plans[i] = plan(cues[i], cues[i + 1], {
      movieSamples, shrink: get('shrink').checked, borrow: get('borrow').checked
    });
    rows.paint(i, plans[i]);
  }

  function controls() {
    const count = plans.filter(p => p.pcm).length;
    get('count').textContent = count + ' / ' + cues.length + ' 句';
    get('run').disabled = busy() || !cues.length || !validDuration() || complete();
    get('run').textContent = cues.some(c => c.raw) && !complete() ? '继续对轨配音' : '全片对轨配音';
    get('pause').disabled = active?.kind !== 'speech';
    get('export').disabled = busy() || !track || !complete();
  }

  function lock() {
    for (const id of ['file', 'subs', 'paste', 'import', 'open', 'open-subs', 'close', 'shrink', 'borrow', 'format', 'master', 'sub-mode']) {
      get(id).disabled = busy();
    }
    rows.lock(busy());
    controls();
  }

  function refresh() {
    for (let i = 0; i < cues.length; i++) updatePlan(i);
    if (!validDuration()) {
      invalidate();
      message(moviePending ? '等待读取视频，无法播放时请更换兼容编码或关闭视频。' :
        '视频超过 40 分钟，或最后一条字幕超出片长。请调整后重试。', true);
    } else if (complete()) {
      if (!track) {
        track = render.wave(api, plans, movieSamples);
        player.setTrack(track);
      }
      message('全部贴合，可混听检查或导出音轨和字幕。');
    } else {
      const index = plans.findIndex(p => p.state === 'over');
      if (index >= 0) message('第 ' + (index + 1) + ' 句超时，请精简译文并重录，或允许向后续空隙借位。', true);
      else if (plans.some(p => p.state === 'shrink')) message('点击继续对轨配音，使用已有录音重新微缩。');
      else if (cues.length) message('请检查配音译文。已完成的句子会保留，无需重复录制。');
    }
    if (cues.length) rows.position(position, plans);
    controls();
  }

  function progress(controller, done, total) {
    bus.emit('task:progress', { id: api.id, page, kind: 'video', label: '视频对轨配音',
      done, total, count: done + '/' + total + ' 句', stop: () => controller.abort() });
  }

  async function record(single) {
    if (busy() || !cues.length) return;
    if (!validDuration()) return refresh();
    const queue = single == null ? cues.map((_, i) => i).filter(i => !cues[i].raw || plans[i].state === 'shrink') : [single];
    if (!queue.length) return refresh();
    const controller = new AbortController();
    const { signal } = controller;
    active = { controller, kind: 'speech' };
    lock();
    let done = 0, failure;
    try {
      for (const index of queue) {
        signal.throwIfAborted();
        progress(controller, done, queue.length);
        const cue = cues[index];
        const waiting = attempt => message('引擎忙，等待重试 ' + attempt + ' / 5…');
        if (!cue.raw || single != null) {
          message('正在录制第 ' + (index + 1) + ' 句…');
          const raw = await render.speech(api, cue, signal, waiting);
          signal.throwIfAborted();
          const used = cues.reduce((sum, c) => sum + (c === cue ? 0 : c.raw?.length || 0), 0);
          if (used + raw.length > MAX_SAMPLES) throw new Error('原始录音合计超出 40 分钟，请分批制作。');
          invalidate();
          cue.raw = raw;
          cue.fitted = null;
          updatePlan(index);
        }
        if (plans[index].state === 'shrink') {
          message('第 ' + (index + 1) + ' 句 · 正在不变调微缩…');
          const fitted = await render.fit(api, cue.raw, plans[index].target, signal, waiting);
          signal.throwIfAborted();
          cue.fitted = fitted;
          updatePlan(index);
        }
        progress(controller, ++done, queue.length);
        controls();
      }
    } catch (error) {
      failure = signal.aborted ? '已暂停。已完成的句子已保留，可继续对轨配音。' :
        '第 ' + (queue[done] + 1) + ' 句：' + error.message;
    } finally {
      bus.emit('task:finish', { id: api.id, failed: !!failure });
      active = null;
      if (!disposed) {
        lock();
        refresh();
        if (failure) message(failure, !signal.aborted);
      }
    }
  }

  function setMovie(file) {
    invalidate();
    position = movieSamples = 0;
    moviePending = !!file;
    player.setMovie(file);
    get('duration').textContent = file ? '读取视频中…' : '最多 40 分钟 · 1000 句';
    refresh();
  }

  async function ingest(file, subtitles, pasted) {
    if (busy()) return message('请先暂停当前任务，再更换文件。', true);
    reading = true;
    lock();
    try {
      if (file && !/\.(?:mp4|webm|mov)$/i.test(file.name)) throw new Error('请选择 MP4、WebM 或 MOV 文件。');
      if (subtitles && (!/\.(?:srt|vtt)$/i.test(subtitles.name) || subtitles.size > 1024 * 1024)) {
        throw new Error('请选择 1 MB 以内的 UTF-8 SRT / VTT 字幕文件。');
      }
      const next = subtitles || pasted != null ? parseCaptions(subtitles ? await subtitles.text() : pasted) : null;
      if (next && cues.length && !await api.core.confirmDialog({
        title: '替换字幕时间轴？', message: '当前译文、语气设置和已录制的台词将被替换。', confirmText: '替换字幕'
      })) return;
      if (disposed) return;
      if (next) {
        invalidate();
        cues = next;
        plans = [];
        rows.populate(cues);
        showText(false);
        get('paste').value = '';
      }
      if (file) setMovie(file);
      else refresh();
    } catch (error) {
      message(error.message, true);
    } finally {
      reading = false;
      if (!disposed) lock();
    }
  }

  function showText(open) {
    get('input').hidden = !open;
    get('open-text').setAttribute('aria-expanded', String(open));
    if (open) get('paste').focus();
  }

  get('open').onclick = () => get('file').click();
  get('open-subs').onclick = () => get('subs').click();
  get('open-text').onclick = () => showText(get('input').hidden);
  get('import').onclick = async () => ingest(null, null, get('paste').value);
  get('close').onclick = () => setMovie(null);
  for (const id of ['file', 'subs']) {
    get(id).onchange = async event => {
      const file = event.target.files[0];
      event.target.value = '';
      if (file) await (id === 'file' ? ingest(file) : ingest(null, file));
    };
  }
  const bench = get('workbench');
  bench.ondragover = event => { event.preventDefault(); event.stopPropagation(); };
  bench.ondrop = async event => {
    event.preventDefault();
    event.stopPropagation();
    const files = Array.from(event.dataTransfer.files);
    const videos = files.filter(f => /\.(?:mp4|mov|webm)$/i.test(f.name));
    const subtitles = files.filter(f => /\.(?:srt|vtt)$/i.test(f.name));
    if (videos.length > 1 || subtitles.length > 1 || !videos.length && !subtitles.length) {
      return message('每次可拖入一个视频和一份 SRT / VTT 字幕。', true);
    }
    await ingest(videos[0], subtitles[0]);
  };

  get('shrink').onchange = get('borrow').onchange = () => { invalidate(); refresh(); };
  get('run').onclick = async () => record();
  get('pause').onclick = () => active?.controller.abort();
  get('export').onclick = async () => {
    if (busy() || !complete() || !track) return;
    const controller = new AbortController();
    active = { controller, kind: 'export' };
    lock();
    delete get('status').dataset.outputId;
    message('正在导出配音轨与字幕…');
    try {
      const id = await render.deliver(api, {
        track, cues, plans, format: get('format').value, preset: get('master').value,
        bilingual: get('sub-mode').value === 'bilingual', signal: controller.signal
      });
      if (!disposed) {
        get('status').dataset.outputId = id;
        message('配音轨和字幕已归档至成品库，已请求下载两个文件。');
      }
    } catch (error) {
      if (!disposed) message(error.message, true);
    } finally {
      active = null;
      if (!disposed) lock();
    }
  };
  const unsubscribe = [
    bus.on('page:changed', name => player.show(name === page)),
    bus.on('voices:changed', rows.voices),
    bus.on('video:from-drop', ({ file, subtitles }) => ingest(file, subtitles))
  ];
  controls();
  return {
    dispose() {
      disposed = true;
      active?.controller.abort();
      for (const off of unsubscribe) off();
      player.dispose();
      track = null;
      cues = plans = [];
    }
  };
});
