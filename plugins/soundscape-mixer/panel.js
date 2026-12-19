'use strict';

(function (global) {
  const MB = 1048576;
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let j = 0; j < 8; j++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : (c >>> 1);
    return c;
  });
  function crc32(data) {
    let c = -1;
    for (let i = 0; i < data.length; i++) c = (c >>> 8) ^ crcTable[(c ^ data[i]) & 255];
    return (c ^ -1) >>> 0;
  }

  // The two studio exporters produce the same flat, uncompressed STORE archive.
  // Reject other ZIP dialects rather than extracting arbitrary files or expanding data.
  function parseStems(buffer) {
    function check(ok) {
      if (!ok) throw new Error('分轨 ZIP 无效，请使用整篇配音或 AI 导演导出的原始分轨包。');
    }
    const d = new DataView(buffer);
    const u16 = i => d.getUint16(i, true), u32 = i => d.getUint32(i, true);
    const end = d.byteLength - 22;
    check(end > 0 && d.byteLength <= 160 * MB && u32(end) === 0x06054b50 &&
      u32(end + 4) === 0 && u16(end + 20) === 0);
    const count = u16(end + 10), central = u32(end + 16);
    check(count > 0 && count <= 35 && count === u16(end + 8) && central + u32(end + 12) === end);
    let ptr = central, local = 0, total = 0;
    const names = new Set(), entries = [];
    for (let i = 0; i < count; i++) {
      check(ptr + 46 <= end && u32(ptr) === 0x02014b50 && u16(ptr + 8) === 0x0800 &&
        u16(ptr + 10) === 0 && u32(ptr + 30) === 0 && u16(ptr + 34) === 0 && u32(ptr + 42) === local);
      const n = u16(ptr + 28), size = u32(ptr + 20);
      check(n > 0 && n <= 512 && ptr + 46 + n <= end && size === u32(ptr + 24) &&
        local + 30 + n + size <= central && u32(local) === 0x04034b50 && u16(local + 6) === 0x0800 &&
        u16(local + 8) === 0 && u16(local + 26) === n && u16(local + 28) === 0 &&
        u32(local + 14) === u32(ptr + 16) && u32(local + 18) === size && u32(local + 22) === size);
      const name = utf8.decode(new Uint8Array(buffer, ptr + 46, n));
      check(name === utf8.decode(new Uint8Array(buffer, local + 30, n)) &&
        !/[\\/:*?"<>|\x00-\x1f]/u.test(name) && !names.has(name) &&
        /^(?:\d{2}-.+\.wav|music\.wav|chapter\.srt)$/iu.test(name));
      names.add(name);
      const bytes = new Uint8Array(buffer, local + 30 + n, size);
      check(crc32(bytes) === u32(ptr + 16));
      if (name !== '00-master.wav' && name !== 'music.wav') {
        total += size;
        check(total <= 129 * MB);
        entries.push(new File([bytes], name));
      }
      ptr += 46 + n;
      local += 30 + n + size;
    }
    check(ptr === end && local === central && entries.some(f => /\.wav$/iu.test(f.name)));
    return entries;
  }

  function arrange(tracks, preset) {
    if (preset === 'duo') {
      tracks.forEach((track, i) => { track.pan = i === 0 ? -0.35 : i === 1 ? 0.35 : 0; });
    } else if (preset === 'stage') {
      const narrator = Math.max(0, tracks.findIndex(t => /旁白|叙述|narrator/iu.test(t.name)));
      let role = 0;
      tracks.forEach((t, i) => {
        if (i === narrator) t.pan = 0;
        else {
          t.pan = (role % 2 ? 1 : -1) * Math.min(0.75, 0.3 + Math.floor(role / 2) * 0.12);
          role++;
        }
      });
    } else if (preset === 'center') tracks.forEach(track => { track.pan = 0; });
  }

  // Do not send a potentially hours-long compressed file to decodeAudioData
  // just to learn its duration. The decoded frame count is checked again below.
  async function preflight(file, limit, signal) {
    const player = new Audio();
    const url = URL.createObjectURL(file);
    try {
      await new Promise((resolve, reject) => {
        const fail = () => finish(new Error('无法读取音频时长，请检查文件格式。'));
        const timeout = setTimeout(fail, 10000);
        function finish(error) {
          clearTimeout(timeout);
          signal?.removeEventListener('abort', fail);
          player.onerror = player.onloadedmetadata = null;
          if (error) reject(error);
          else resolve();
        }
        signal?.addEventListener('abort', fail, { once: true });
        player.onerror = fail;
        player.onloadedmetadata = () => finish();
        player.preload = 'metadata';
        player.src = url;
      });
      if (!Number.isFinite(player.duration) || player.duration > limit + 1) {
        throw new Error('音频超过 ' + limit + ' 秒，请先裁剪。');
      }
    } finally {
      player.removeAttribute('src');
      player.load();
      URL.revokeObjectURL(url);
    }
  }

  async function voiceFile(file, limit, audio, signal) {
    if (!/\.(wav|mp3)$/iu.test(file.name) || !file.size || file.size > (limit === 15 ? 12 : 128) * MB) {
      throw new Error('请选择有效的 WAV / MP3 音频。');
    }
    const view = new DataView(await file.slice(0, 44).arrayBuffer());
    // Already-aligned native stems bypass Chromium decoding and resampling.
    if (view.byteLength === 44 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57415645 &&
        view.getUint32(12) === 0x666d7420 && view.getUint32(16, true) === 16 &&
        view.getUint16(20, true) === 1 && view.getUint16(22, true) === 1 &&
        view.getUint32(24, true) === 24000 && view.getUint16(34, true) === 16 &&
        view.getUint32(36) === 0x64617461 && view.getUint32(40, true) === file.size - 44) {
      if (file.size > 44 && file.size % 2 === 0 && file.size <= limit * 48000 + 44) {
        return { blob: file, seconds: (file.size - 44) / 48000 };
      }
    } else {
      signal?.throwIfAborted();
      if (global && file.size > (limit === 15 ? 1 : 8) * MB) await preflight(file, limit, signal);
      const prepared = await audio.prepare(file, limit);
      if (!prepared.trimmed && prepared.seconds > 0 && prepared.seconds <= limit) return prepared;
    }
    throw new Error('音频为空或超过时长上限（' + limit + ' 秒），请先裁剪。');
  }

  if (!global) {
    module.exports = { parseStems, arrange, voiceFile };
    return;
  }

  global.VoiceTrackPlugins.register('soundscape-mixer', (root, api) => {
    const { el, bus, blobRegistry, api: request } = api.core;
    const $ = key => root.querySelector('#scm-' + key);
    const player = $('audio'), status = $('status');
    const id = 'soundscape-mixer', page = 'plugin:' + id;
    const pageSize = 32;
    let tracks = [], markers = [], cues = [], cuePage = 0, srt = '', effect = null;
    const menu = api.core.subtitleMenu?.(() => srt, 'soundscape');
    if (menu) {
      menu.hidden = !srt;
      $('srt-download').after(menu);
    }
    let job, monitor, playerUrl, disposed = false, library = [], lookup;
    const message = (text, error = false) => {
      status.textContent = text;
      status.classList.toggle('scm-error', error);
    };
    const button = (text, onclick, title) =>
      el('button', { type: 'button', class: 'btn btn-sm', onclick, title }, text);
    const value = key => $(key).value;
    function numeric(key) {
      const node = $(key);
      if (!node.validity.valid || node.value === '') throw new Error('请检查时间、音量和随机种子的数值范围。');
      return node.valueAsNumber;
    }

    function stopMonitor() {
      if (!monitor) return;
      clearInterval(monitor.timer);
      monitor.ctx.close().catch(() => {});
      monitor = null;
      $('stop').hidden = !job;
      player.hidden = !playerUrl;
    }
    function resetPlayback() {
      stopMonitor();
      if (playerUrl) {
        player.pause();
        player.removeAttribute('src');
        player.load();
        blobRegistry.revoke(playerUrl);
        playerUrl = null;
      }
      player.hidden = true;
      $('download').hidden = $('srt-download').hidden = true;
      $('download').onclick = $('srt-download').onclick = null;
      delete status.dataset.outputId;
    }
    function changed() {
      if (playerUrl || monitor) {
        resetPlayback();
        message('设置已修改，请重新试听或导出。');
      }
    }
    function ready() {
      if (menu) menu.hidden = !srt;
      $('clear').disabled = !(tracks.length || markers.length || srt || effect);
      $('preview').disabled = $('export').disabled = !tracks.length;
      $('import').disabled = !value('library');
    }
    function stop() {
      job?.abort();
      stopMonitor();
      player.pause();
      if (!job && playerUrl) message('已停止试听，可使用播放器回听。');
    }
    $('stop').onclick = stop;
    async function task(label, action) {
      if (job || disposed) return;
      const controller = new AbortController();
      job = controller;
      $('desk').disabled = true;
      $('stop').hidden = false;
      let failed = true;
      message(label + '…');
      bus.emit('task:progress', { id, page, label: '场景混音台', count: label, stop });
      try {
        await action(controller.signal);
        failed = false;
      } catch (error) {
        stopMonitor();
        message(controller.signal.aborted ? '已停止。' : error.message || '无法处理该音频。', !controller.signal.aborted);
      } finally {
        bus.emit('task:finish', { id, failed });
        job = null;
        $('stop').hidden = !monitor;
        $('desk').disabled = false;
        ready();
      }
    }

    function slider(row, key, min, max, title) {
      const pan = key === 'pan', factor = pan ? 100 : 1;
      const field = el('input', { type: 'range', min, max, value: Math.round(row[key] * factor),
        'aria-label': row.name + ' · ' + title });
      const readout = el('output');
      function display() {
        readout.textContent = (pan ? +field.value === 0 ? '居中 ' : +field.value < 0 ? '左 ' : '右 ' : '') +
          (+field.value > 0 ? '+' : '') + field.value + (pan ? '%' : ' dB');
      }
      display();
      field.oninput = () => {
        row[key] = +field.value / factor;
        display();
        changed();
      };
      return el('label', { class: 'scm-slider' }, title, readout, field);
    }

    function rows(list, isSfx) {
      return list.map((item, index) => {
        const name = el('strong', {}, item.name);
        if (isSfx) {
          const input = el('input', { type: 'number', min: 0, max: 1200, step: 0.001,
            value: Number.isFinite(item.time) ? item.time : '', 'aria-label': item.name + '位置（秒）' });
          input.oninput = () => {
            item.time = input.validity.valid ? input.valueAsNumber : NaN;
            changed();
          };
          name.append(el('label', {}, input, '秒'));
        } else {
          name.append(el('small', {}, ' · ' + item.seconds.toFixed(2) + ' 秒'));
        }
        const fx = el('select', { 'aria-label': item.name + ' · 戏剧滤镜', class: 'scm-fx' });
        for (const [key, title] of [['clean', '原声'], ['phone', '电话听筒'], ['radio', '对讲机'], ['megaphone', '广播喇叭']]) {
          fx.add(new Option(title, key));
        }
        fx.value = item.fx || 'clean';
        fx.onchange = () => { item.fx = fx.value; changed(); };
        name.append(fx);
        return el('div', { class: 'scm-row' }, name,
          slider(item, 'pan', -100, 100, '声像'), slider(item, 'gain', isSfx ? -36 : -12, 6, '音量'),
          button('移除', () => {
            changed();
            list.splice(index, 1);
            redraw();
          }, '移除 ' + item.name));
      });
    }
    function redraw() {
      $('tracks').replaceChildren(...rows(tracks, false));
      $('markers').hidden = !markers.length;
      $('markers').replaceChildren(...rows(markers, true));
      $('summary').textContent = (tracks.length ? tracks.length + ' 条人声 · ' + markers.length + ' 个贴片。' : '') +
        '各轨按单声道从 0 秒对齐。最多 32 轨，混音总长 20 分钟，解码后合计 128 MiB。';
      ready();
    }
    $('wet').addEventListener('input', () => { $('wet-label').textContent = value('wet') + '%'; });
    $('preset').onchange = () => {
      if (!tracks.length) message('请先添加人声，再套用摆位。');
      else if (value('preset')) {
        changed();
        arrange(tracks, value('preset'));
        redraw();
        message('已应用' + $('preset').selectedOptions[0].textContent + '。');
      }
      $('preset').value = '';
    };
    $('level').oninput = () => { $('db').textContent = value('level') + ' dB'; };
    for (const key of ['room', 'wet', 'level', 'in', 'out', 'duck', 'seed', 'ambience', 'master', 'deess', 'format', 'title']) {
      $(key).addEventListener('input', changed);
    }

    function add(time) {
      const type = value('sound');
      if (markers.length >= 64) return message('最多可放置 64 个贴片。', true);
      if (!(time >= 0 && time < 1200)) return message('请填写 0 到 1200 秒之间的时间。', true);
      if (type === 'file' && !effect) return message('请先选择本地音效。', true);
      const name = type === 'file' ? effect.name : $('sound').selectedOptions[0].textContent;
      const blob = type === 'file' ? effect.blob : null;
      if (totalBytes() + (blob?.size || 0) > 128 * MB) return message('音轨总量已达上限。', true);
      changed();
      markers.push({ type, name, blob, time, pan: 0, gain: -6 });
      $('time').value = String(time);
      redraw();
      message('已在 ' + time.toFixed(3) + ' 秒加入' + name + '。');
    }
    $('add').onclick = () => add($('time').validity.valid ? $('time').valueAsNumber : NaN);
    function showCues() {
      $('subtitle').textContent = srt ? cues.length + ' 句字幕 · 点句首或句尾添加当前音效。' :
        '导入 SRT 后，点句首或句尾即可放入当前音效。';
      $('cues').hidden = $('pager').hidden = !srt;
      const start = cuePage * pageSize;
      $('cues').replaceChildren(...cues.slice(start, start + pageSize).map(({ start, end, text }) =>
        el('div', { class: 'scm-line' },
          button('首 ' + start.toFixed(3), () => add(start), '在句首添加'),
          el('span', { class: 'scm-fill' }, text),
          button('尾 ' + end.toFixed(3), () => add(end), '在句尾添加'))));
      $('cues').scrollTop = 0;
      $('page').textContent = (cuePage + 1) + ' / ' + Math.ceil(cues.length / pageSize);
      $('prev').disabled = !cuePage;
      $('next').disabled = start + pageSize >= cues.length;
    }
    $('prev').onclick = () => { cuePage--; showCues(); };
    $('next').onclick = () => { cuePage++; showCues(); };
    $('remove-srt').onclick = () => {
      changed();
      cues = [];
      cuePage = 0;
      srt = '';
      showCues();
      ready();
      message('已移除字幕，已有音效位置不变。');
    };
    $('clear').onclick = async () => {
      if (!(await api.core.confirmDialog({ title: '清空当前场景？', message: '将移除所有素材和贴片，成品库里的作品不受影响。',
        confirmText: '清空素材' })) || job || disposed) return;
      resetPlayback();
      tracks = [];
      markers = [];
      $('remove-srt').click();
      effect = null;
      $('sound').value = 'bell';
      $('sound').querySelector('[value=file]').disabled = true;
      $('sfx-drop').textContent = '点选或拖入本地音效 · WAV / MP3 ≤ 15 秒';
      redraw();
      message('请先添加人声。');
    };

    function totalBytes() {
      return [...tracks, ...markers].reduce((sum, entry) => sum + (entry.blob?.size || 0), 0);
    }
    async function importFiles(files, signal) {
      if (files.length > 33 || files.reduce((n, f) => n + f.size, 0) > 160 * MB) {
        throw new Error('请选择一个原始分轨 ZIP，或最多 32 轨与 1 份 SRT，合计不超过 160 MiB。');
      }
      const incoming = [];
      for (const file of files) {
        if (/\.zip$/iu.test(file.name)) incoming.push(...parseStems(await file.arrayBuffer()));
        else incoming.push(file);
        signal.throwIfAborted();
      }
      const batch = [];
      let captions = '', parsed = [], size = totalBytes();
      for (const file of incoming) {
        if (/\.srt$/iu.test(file.name)) {
          if (file.size > MB || captions) throw new Error('一次只能添加一份 1 MiB 内的 UTF-8 SRT 字幕。');
          captions = utf8.decode(await file.arrayBuffer()).replace(/\r\n?/gu, '\n');
          if (srt && srt.trim() !== captions.trim()) throw new Error('已有另一份字幕，请先点击「移除字幕」。');
          parsed = global.VoiceTrackOutputPlayer.parseSrt(captions);
          if (!parsed.length || parsed.length > 10000) throw new Error('字幕须为 1–10000 句有效 SRT。');
        } else {
          if (tracks.length + batch.length >= 32) throw new Error('最多添加 32 条人声轨。');
          const { blob, seconds } = await voiceFile(file, 1200, api.audio, signal);
          size += blob.size;
          if (size > 128 * MB) throw new Error('解码后的音轨总量不能超过 128 MiB。');
          const name = file.name.replace(/\.(wav|mp3)$/iu, '').replace(/^\d{2}-/u, '') || '人声';
          batch.push({ name, blob, seconds, gain: 0, pan: 0 });
        }
        signal.throwIfAborted();
      }
      resetPlayback();
      tracks.push(...batch);
      if (captions) {
        srt = captions;
        cues = parsed;
        cuePage = 0;
        showCues();
      }
      redraw();
      message('当前共有 ' + tracks.length + ' 条人声，' + cues.length + ' 句字幕。');
    }
    function drop(zoneKey, inputKey, handler) {
      const zone = $(zoneKey), input = $(inputKey);
      const accept = files => {
        if (files.length) task('正在载入音频', signal => handler(files, signal));
      };
      zone.onclick = () => input.click();
      input.onchange = () => { accept(Array.from(input.files)); input.value = ''; };
      zone.ondragover = event => { event.preventDefault(); zone.classList.add('scm-over'); };
      zone.ondragleave = () => zone.classList.remove('scm-over');
      zone.ondrop = event => {
        event.preventDefault();
        event.stopPropagation();
        zone.classList.remove('scm-over');
        accept(Array.from(event.dataTransfer.files));
      };
    }
    drop('drop', 'files', importFiles);
    drop('sfx-drop', 'sfx', async (files, signal) => {
      if (files.length !== 1) throw new Error('每次请选一个本地音效。');
      const { blob } = await voiceFile(files[0], 15, api.audio, signal);
      signal.throwIfAborted();
      effect = { name: files[0].name, blob };
      $('sound').querySelector('[value=file]').disabled = false;
      $('sound').value = 'file';
      $('sfx-drop').textContent = effect.name + ' · 点选更换';
      message('已载入音效，请点选字幕时间或输入秒数添加。');
    });

    async function refresh() {
      lookup?.abort();
      const controller = new AbortController();
      lookup = controller;
      const { signal } = controller;
      try {
        const { items } = await request.json('/local/outputs', { signal });
        signal.throwIfAborted();
        library = items.filter(item => /^[a-z0-9-]{8,48}$/u.test(item.id) && ['wav', 'mp3'].includes(item.format));
        const selected = value('library');
        $('library').replaceChildren(el('option', { value: '' }, library.length ? '从成品库添加…' : '成品库暂无音频'),
          ...library.map(item => el('option', { value: item.id }, item.title + (item.srtFile ? ' · 字幕' : ''))));
        if (library.some(item => item.id === selected)) $('library').value = selected;
        ready();
      } catch (err) {
        if (!signal.aborted) message('成品库暂时不可用，请刷新重试。', true);
      }
    }
    $('library').onchange = ready;
    $('refresh').onclick = refresh;
    $('import').onclick = () => task('正在读取成品', async signal => {
      const item = library.find(item => item.id === value('library'));
      if (!item) throw new Error('请重新选择成品。');
      if (item.durationSec > 1200 || item.bytes > 128 * MB) throw new Error('作品过长，请先在成品库裁剪。');
      const route = '/local/outputs/' + encodeURIComponent(item.id);
      const audio = await (await request(route + '/audio', { signal })).blob();
      const files = [new File([audio], (item.title || '成品') + '.' + item.format)];
      if (item.srtFile) {
        const captions = await (await request(route + '/srt', { signal })).blob();
        files.push(new File([captions], 'chapter.srt'));
      }
      await importFiles(files, signal);
    });

    // Listen to the first block as soon as it arrives. The short Web Audio
    // queue keeps at most a few seconds expanded; retain PCM for native replay.
    async function stream(response, signal) {
      if (!monitor || !response.body) return response.blob();
      const state = monitor, { ctx } = state;
      if (ctx.state !== 'running') {
        stopMonitor();
        return response.blob();
      }
      const reader = response.body.getReader();
      const chunks = [];
      let received = 0, head = 0, cursor = 44, queued = 44, next = 0, ended = false;
      const pump = () => {
        if (monitor !== state || signal.aborted) return;
        while (next < ctx.currentTime + 1.5 && (received - queued >= 24000 || (ended && received > queued))) {
          const n = Math.min(24000, received - queued);
          const data = new Uint8Array(n);
          let off = 0;
          while (off < n) {
            const chunk = chunks[head];
            if (cursor >= chunk.length) {
              cursor -= chunk.length;
              head++;
              continue;
            }
            const length = Math.min(n - off, chunk.length - cursor);
            data.set(chunk.subarray(cursor, cursor + length), off);
            cursor += length;
            off += length;
          }
          queued += n;
          const samples = new Int16Array(data.buffer);
          const buffer = ctx.createBuffer(2, n / 4, 24000);
          for (let ch = 0; ch < 2; ch++) {
            const dest = buffer.getChannelData(ch);
            for (let i = 0; i < dest.length; i++) dest[i] = samples[2 * i + ch] / 32768;
          }
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          next = Math.max(next, ctx.currentTime + 0.02);
          source.start(next);
          next += buffer.duration;
        }
        if (ended && queued === received && ctx.currentTime >= next) {
          stopMonitor();
          message('试听结束，可使用播放器回听。');
        }
      };
      state.timer = setInterval(pump, 80);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        pump();
      }
      if (received <= 44 || received % 4 || received !== Number(response.headers.get('Content-Length'))) {
        throw new Error('试听流不完整，请重试。');
      }
      ended = true;
      pump();
      return new Blob(chunks, { type: 'audio/wav' });
    }
    function mix(preview) {
      task(preview ? '正在混合试听流' : '正在混音并归档', async signal => {
        resetPlayback();
        const o = {
          tracks: tracks.map(({ pan, gain, fx }) => ({ pan, gain, fx })),
          markers: markers.map(({ pan, gain, type, time, fx }) => ({ pan, gain, type, time, fx })),
          ambience: value('ambience'), level: numeric('level'), seed: numeric('seed'), duck: +value('duck'),
          room: value('room'), wet: numeric('wet'), fadeIn: numeric('in'), fadeOut: numeric('out'), format: value('format'), preset: value('master'),
          deEsser: $('deess').checked, title: value('title').trim() || '场景混音台', preview
        };
        if (markers.some(m => !Number.isFinite(m.time))) throw new Error('请填写有效的贴片时间。');
        const body = new FormData();
        body.set('options', JSON.stringify(o));
        body.set('srt', srt);
        tracks.forEach((t, i) => body.set('track' + i, t.blob, 'voice.wav'));
        markers.forEach((m, i) => { if (m.blob) body.set('sound' + i, m.blob, 'sound.wav'); });
        if (preview && global.AudioContext) {
          try {
            const ctx = new global.AudioContext();
            monitor = { ctx };
            ctx.resume().catch(() => { if (monitor?.ctx === ctx) stopMonitor(); });
          } catch { stopMonitor(); }
        }
        const response = await request(api.apiBase + '/mix', { method: 'POST', body, signal });
        const blob = preview ? await stream(response, signal) : await response.blob();
        signal.throwIfAborted();
        playerUrl = blobRegistry.create(blob, root);
        player.src = playerUrl;
        player.hidden = !!monitor;
        if (preview) {
          message(monitor ? '正在试听母带前混音，可随时停止。' : '混音已就绪，点击播放器试听。');
          return;
        }
        const outputId = response.headers.get('X-VoiceTrack-Output-Id');
        const lufs = parseFloat(response.headers.get('X-VoiceTrack-Measured-Lufs'));
        const peak = parseFloat(response.headers.get('X-VoiceTrack-True-Peak-Dbtp'));
        const file = o.title.replace(/[\\/:*?"<>|\x00-\x1f]/gu, '_');
        $('download').hidden = false;
        $('download').onclick = () => api.downloadBlob(blob, file + '.' + o.format);
        const srtText = body.get('srt');
        $('srt-download').hidden = !srtText;
        $('srt-download').onclick = () => api.downloadBlob(new Blob([srtText], { type: 'text/plain;charset=utf-8' }), file + '.srt');
        if (!outputId) {
          const error = response.headers.get('X-VoiceTrack-Archive-Error');
          const reason = error === 'full' ? '成品库已满。' : error === 'index' ? '成品库索引异常。' : '成品库写入失败。';
          message(reason + '混音已完成，未归档，请下载音频' + (srtText ? '和字幕' : '') + '。', true);
          const durationSec = Number(response.headers.get('X-VoiceTrack-Duration-Sec'));
          await api.keepOutput?.({ title: o.title, source: '场景混音台', audioBlob: blob, format: o.format, srtText, durationSec }, reason);
          return;
        }
        status.dataset.outputId = outputId;
        message('已存入成品库 · 24 kHz 立体声 ' + o.format.toUpperCase() + (srt ? ' + SRT' : '') +
          (Number.isFinite(lufs) ? ' · ' + lufs.toFixed(1) + ' LUFS' : '') +
          (Number.isFinite(peak) ? ' · ' + peak.toFixed(1) + ' dBTP' : ''));
        bus.emit('outputs:saved', { id: outputId, title: o.title, format: o.format, source: '场景混音台' });
        refresh();
      });
    }
    $('preview').onclick = () => mix(true);
    $('export').onclick = () => mix(false);
    const offReceive = api.core.handoff?.receive(page, files => {
      if (job || disposed) throw Error('请先完成当前混音任务。');
      api.switchTab(page);
      return task('正在接收分轨', signal => importFiles(files, signal));
    });
    const off = bus.on('page:changed', current => {
      if (current === page) refresh();
      else {
        player.pause();
        if (monitor) stop();
      }
    });
    if (!root.hidden) refresh();
    return {
      dispose() {
        disposed = true;
        off();
        offReceive?.();
        lookup?.abort();
        stop();
        resetPlayback();
      }
    };
  });
})(typeof window === 'undefined' ? null : window);
