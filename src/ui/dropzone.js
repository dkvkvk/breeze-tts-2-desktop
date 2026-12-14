'use strict';

(function (global) {
  const documents = /\.(?:txt|md|markdown|docx|epub|srt|vtt|ass|html?|json|csv|rtf)$/iu;
  const audio = /\.(?:wav|mp3|m4a|flac|ogg|btv)$/iu;
  const video = /\.(?:mp4|webm|mov)$/iu;
  const subtitles = /\.(?:srt|vtt)$/iu;
  const pack = /\.btv$/iu;
  const mib = 1024 * 1024;

  function classifyFiles(files) {
    const result = { documents: [], audio: [], video: [], rejected: 0 };
    let bytes = 0;
    for (const file of files) {
      if (!file?.size || result.documents.length + result.audio.length + result.video.length >= 20) result.rejected++;
      // Local videos are opened by Chromium. Never read their bytes or send them to document-import.
      else if (video.test(file.name)) result.video.push(file);
      else if (bytes + file.size > 64 * mib) result.rejected++;
      else if (documents.test(file.name) && file.size <= 10 * mib) { result.documents.push(file); bytes += file.size; }
      else if (audio.test(file.name) && file.size <= (pack.test(file.name) ? 10 : 32) * mib) { result.audio.push(file); bytes += file.size; }
      else result.rejected++;
    }
    return result;
  }

  function bind({ switchTab, importVoices }) {
    const { el, api, bus, toast, modal, confirmDialog } = global.VoiceTrackCore;
    const overlay = el('div', { class: 'drop-overlay', hidden: true, 'aria-hidden': 'true' },
      el('div', { class: 'drop-card' }, el('strong', {}, '松开鼠标导入文件'),
        el('span', { class: 'drop-hint' }, '按文档、音频、视频或音色包自动选择入口')));
    const choice = el('dialog', { class: 'panel drop-dialog', 'aria-label': '选择文件导入方式' });
    document.body.append(overlay, choice);
    choice.addEventListener('close', () => {
      if (!choice.open) choice.replaceChildren(); // Release references to unselected files.
    });
    let hideTimer;

    const hide = () => { overlay.hidden = true; clearTimeout(hideTimer); };
    const native = target => target instanceof Element && target.closest('#imp-drop, #aid-dropzone, #v-drop, #scm-drop, #scm-sfx-drop, #vd-workbench, input[type=file]');
    const transfersFiles = event => event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files');

    const drag = event => {
      if (!transfersFiles(event)) return;
      clearTimeout(hideTimer);
      if (native(event.target)) return hide();
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      overlay.hidden = Boolean(document.querySelector('dialog[open]'));
    };
    window.addEventListener('dragenter', drag, true);
    window.addEventListener('dragover', drag, true);
    window.addEventListener('dragleave', event => {
      if (transfersFiles(event)) {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hide, 70);
      }
    }, true);
    window.addEventListener('dragend', hide, true);
    window.addEventListener('drop', event => {
      hide();
      if (!transfersFiles(event) || native(event.target)) return;
      event.preventDefault();
      if (document.querySelector('dialog[open]')) return toast('请先关闭当前弹窗，再拖入文件。');
      show(classifyFiles(event.dataTransfer.files));
    }, true);

    const decode = file => api('/local/document-import?filename=' + encodeURIComponent(file.name), {
      method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' }
    });

    async function openPack(file) {
      if (!pack.test(file.name)) return { file, transcript: '' };
      const response = await decode(file);
      const extension = response.headers.get('x-voicetrack-audio-extension');
      if (!extension || !/^\.(?:wav|mp3|m4a|flac|ogg)$/.test(extension)) throw new Error('音色包的参考音频格式不支持。');
      const content = await response.blob();
      const raw = response.headers.get('x-voicetrack-transcript') || '';
      const transcript = new TextDecoder().decode(Uint8Array.from(atob(raw), char => char.charCodeAt(0)));
      return { file: new File([content], file.name.replace(pack, extension), { type: content.type }), transcript };
    }

    async function library(files) {
      const ready = [];
      let bytes = 0;
      for (const file of files) {
        if (!pack.test(file.name)) { bytes += file.size; ready.push(file); continue; }
        const unpacked = await openPack(file);
        const meta = new TextEncoder().encode(JSON.stringify({
          name: file.name.replace(pack, ''), ref_text: unpacked.transcript
        }));
        bytes += unpacked.file.size;
        if (bytes > 64 * mib) throw new Error('这批参考音频解包后超过 64 MiB，请分批导入。');
        const voice = new Uint8Array(await unpacked.file.arrayBuffer());
        const archive = global.BreezeAudio.buildZip([{ name: 'voice.json', data: meta }, { name: unpacked.file.name, data: voice }]);
        ready.push(new File([archive], file.name, { type: 'application/zip' }));
      }
      if (bytes > 64 * mib) throw new Error('这批参考音频解包后超过 64 MiB，请分批导入。');
      switchTab('library');
      importVoices(ready);
      toast('已放入音色库导入队列。');
    }

    async function useAudio(original, target) {
      const { file, transcript } = await openPack(original);
      const field = document.getElementById(target === 'clone' ? 'c-file' : 'v-file');
      const ref = target === 'clone' ? document.getElementById('c-reftext') : null;
      if ((field.files.length || ref?.value.trim()) && !await confirmDialog({
        title: '替换当前参考音频？',
        message: '拖入的文件会替换当前音频' + (ref ? '及参考逐字稿。' : '。'),
        confirmText: '替换音频'
      })) return;
      const transfer = new DataTransfer();
      transfer.items.add(file);
      field.files = transfer.files;
      if (ref) ref.value = transcript;
      switchTab(target);
      if (ref) document.querySelector('#c-src [data-mode="upload"]').click();
      field.dispatchEvent(new Event('change', { bubbles: true }));
      toast(ref ? '已填入克隆参考音频。请核对逐字稿。' : '已填入变声源音频。');
    }

    function picker(items, label) {
      const select = el('select', { 'aria-label': label },
        items.map((file, index) => el('option', { value: index }, file.name)));
      return { select, file: () => items[Number(select.value)] };
    }

    let running = false;
    function act(label, task) {
      return el('button', { type: 'button', class: 'btn btn-sm', onclick: async () => {
        if (running) return toast('文件正在导入，请稍候。');
        running = true;
        modal.close(choice);
        try { await task(); } catch (error) { toast(error.message || '文件导入失败。'); }
        finally { running = false; }
      } }, label);
    }

    function show({ documents: docs, audio: clips, video: videos, rejected }) {
      if (!docs.length && !clips.length && !videos.length) return toast('未找到可导入的文件。文档和音色包限 10 MiB，音频限 32 MiB。');
      const nodes = [el('h2', {}, '将文件送到…')];
      if (videos.length) {
        const movie = picker(videos, '选择本地视频');
        const subs = docs.filter(file => subtitles.test(file.name));
        nodes.push(el('label', { class: 'drop-card' }, '本地视频', movie.select));
        const captions = picker(subs, '配套字幕');
        if (subs.length) {
          captions.select.append(el('option', { value: -1 }, '暂不导入字幕'));
          const pair = () => {
            const stem = movie.file().name.replace(video, '').toLowerCase();
            const found = subs.findIndex(file => file.name.replace(subtitles, '').toLowerCase() === stem);
            captions.select.value = String(found < 0 && subs.length === 1 ? 0 : found);
          };
          movie.select.onchange = pair;
          pair();
          nodes.push(el('label', { class: 'drop-card' }, '配套字幕', captions.select));
        }
        nodes.push(el('div', { class: 'drop-actions' }, act('用视频对轨配音打开', () => {
          if (!document.querySelector('[data-panel="plugin:video-dubbing-studio"][data-ready="true"] #vd-workbench')) {
            document.getElementById('plugins-open').click();
            return toast('请先安装并启用「视频对轨配音」，再拖入视频。');
          }
          switchTab('plugin:video-dubbing-studio');
          bus.emit('video:from-drop', { file: movie.file(), subtitles: captions.file() });
        })));
      }
      if (docs.length) {
        const doc = picker(docs, '选择文档');
        const director = document.querySelector('[data-tab="plugin:ai-director"]:not(:disabled)');
        const actions = el('div', { class: 'drop-actions' });
        const send = async target => {
          const file = doc.file();
          const result = await (await decode(file)).json();
          const title = file.name.replace(/\.[^.]+$/u, '').slice(0, 80);
          bus.emit(target, { text: result.text, title, format: result.format });
        };
        actions.append(act('送入整篇配音', () => send('chapter:from-drop')));
        const listening = document.querySelector('[data-panel="plugin:english-listening-studio"][data-ready="true"] #els-import');
        if (listening) {
          const action = act('导入英语听力工坊', () => {
            switchTab('plugin:english-listening-studio');
            bus.emit('listening:from-drop', { file: doc.file() });
          });
          const refresh = () => { action.hidden = !/\.(?:txt|docx|srt|json)$/iu.test(doc.file().name); };
          doc.select.onchange = refresh;
          refresh();
          actions.append(action);
        }
        if (director) actions.append(act('用 AI 导演自动分镜', () => send('director:from-drop')));
        else actions.append(act('安装 AI 导演…', () => document.getElementById('plugins-open').click()));
        nodes.push(el('label', { class: 'drop-card' }, '文档', doc.select), actions);
      }
      if (clips.length) {
        const clip = picker(clips, '选择音频或音色包');
        nodes.push(el('label', { class: 'drop-card' }, '音频 / 音色包', clip.select),
          el('div', { class: 'drop-actions' },
            act(clips.length === 1 ? '导入音色库' : '全部导入音色库（' + clips.length + '）', () => library(clips)),
            act('用于录音克隆', () => useAudio(clip.file(), 'clone')),
            act('用于变声转换', () => useAudio(clip.file(), 'convert')),
            clips.length > 1 && !clips.some(file => pack.test(file.name)) ? act('全部用于变声转换', () => {
              switchTab('convert');
              bus.emit('convert:files', clips);
            }) : null));
      }
      if (rejected) nodes.push(el('p', { class: 'drop-hint' }, '跳过 ' + rejected + ' 个文件：格式、体积不符合要求，或超过单次 20 个文件 / 64 MiB（视频不计体积）的限制。'));
      nodes.push(el('button', { type: 'button', class: 'btn btn-ghost', onclick: () => modal.close(choice) }, '取消'));
      choice.replaceChildren(...nodes);
      modal.open(choice);
    }
  }

  const dropzone = { bind, classifyFiles };
  if (global) global.VoiceTrackDropzone = dropzone;
  if (typeof module === 'object') module.exports = dropzone;
})(typeof window === 'undefined' ? null : window);
