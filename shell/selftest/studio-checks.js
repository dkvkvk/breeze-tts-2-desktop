'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { awaitViewport } = require('./screenshots');
// Executed in the real offline renderer. Replace only backend voice/inference
// requests and microphone access; the metadata, WAV and SRT routes stay real.
async function exerciseStudio() {
  const results = [];
  const verify = (name, ok, detail) => results.push([name, Boolean(ok), JSON.stringify(detail)]);
  const original = window.fetch;
  const api = VoiceTrackCore.api.json;
  const getSrt = async id => (await VoiceTrackCore.api('/local/outputs/' + id + '/srt')).text();
  const wait = async test => {
    for (let n = 0; n < 80 && !test(); n++) await new Promise(resolve => setTimeout(resolve, 40));
    return test();
  };
  try {
    const source = (await api('/local/outputs')).items.find(item => item.title === '离线精听自测');
    const cues = $('out-subtitles');
    cues.children[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = cues.querySelector('textarea');
    input.value = '校对后的原句';
    await input.onkeydown(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    const edited = await getSrt(source.id);
    verify('双击校对、Enter 保存：播放器与下载字幕同步',
      cues.children[1].textContent === input.value && edited.includes('00:00:02,250 --> 00:00:04,000') && edited.includes(input.value));
    $('out-trim-toggle').click();
    $('out-in').value = '0.5';
    $('out-out').value = '3';
    $('out-in').dispatchEvent(new Event('input'));
    const ready = !$('out-trim').hidden && $('out-wave').classList.contains('is-trimming') && !$('out-cut').disabled;
    await $('out-cut').onclick();
    const { items } = await api('/local/outputs');
    const copy = items.find(item => item.title === source.title + ' · 裁剪');
    const clipped = copy && await getSrt(copy.id);
    verify('成品库波形选区另存：原件不变、选区 2.5 秒、字幕首尾对齐',
      ready && copy && copy.durationSec === 2.5 && copy.id !== source.id &&
      items.some(item => item.id === source.id && item.durationSec === 4) && edited === await getSrt(source.id) &&
      clipped.includes('00:00:00,000 --> 00:00:00,500') && clipped.includes('00:00:01,750 --> 00:00:02,500') &&
      clipped.includes(input.value), { ready, duration: copy?.durationSec });
    $('out-trim-toggle').click();
    const master = $('out-master').querySelector('details');
    $('command-open').click();
    [...$('command-results').children].find(b => b.textContent.includes('柔和去齿音')).click();
    verify('成品库母带快捷命令展开精修并定位可见的去齿音控件',
      await wait(() => $('out-player-box').dataset.view === 'mix' && master.open &&
        document.activeElement === master.querySelector('.master-deesser') && document.activeElement.getClientRects().length));
    const preset = master.querySelector('select');
    preset.value = 'audiobook';
    preset.dispatchEvent(new Event('change'));
    const saving = master.querySelector('.btn-primary').onclick();
    const visible = !$('task-center').hidden && $('task-items').textContent.includes('母带导出');
    await saving;
    const rendered = (await api('/local/outputs')).items.find(item => item.title === source.title + ' · 母带');
    verify('精修面板另存母带：任务可见、字幕对齐、处理后收起',
      visible && $('task-center').hidden && rendered?.durationSec === 4 && rendered.id !== source.id &&
      (await getSrt(rendered.id)).includes(input.value), { visible, duration: rendered?.durationSec });
    preset.value = 'raw';
    preset.dispatchEvent(new Event('change'));
    master.open = false;
  } catch (error) { verify('精修台操作', false, error.stack); }

  // Keep the real Web Audio queue and media controls. Supply predictable PCM
  // so the fetch can finish several seconds before the last node ends.
  const save = VoiceTrackOutputs.save;
  const startNode = AudioBufferSourceNode.prototype.start;
  const active = new Set();
  const saved = [];
  try {
    AudioBufferSourceNode.prototype.start = function (...args) {
      active.add(this);
      this.addEventListener('ended', () => active.delete(this));
      return startNode.apply(this, args);
    };
    VoiceTrackOutputs.save = async item => { saved.push(item); return item; };
    const pcm = new Uint8Array(48000 * 4);
    let response;
    window.fetch = (url, options) => url === '/api/speech' ? Promise.resolve(response) : original(url, options);
    const generate = body => {
      response = new Response(body, { headers: { 'Content-Type': 'audio/pcm' } });
      $('d-go').click();
    };
    const finished = () => !$('d-go').disabled;
    switchTab('design');
    $('d-text').value = '你好，欢迎试听。';
    generate(pcm);
    await wait(finished);
    const stop = $('d-stop');
    const queued = !stop.disabled && active.size > 0;
    stop.click();
    verify('快速配音合成后仍可停止排队的声音并保留成品',
      queued && await wait(() => !active.size) && stop.disabled && saved[0]?.durationSec === 4);
    generate(pcm);
    await wait(finished);
    const player = $('d-out').querySelector('audio');
    await player.play();
    const single = await wait(() => !active.size) && !player.paused && !stop.disabled;
    switchTab('direct');
    verify('回放不叠音，切换模式暂停旧播放器', single && player.paused && await wait(() => stop.disabled));
    switchTab('design');
    let stream;
    generate(new ReadableStream({ start(controller) { stream = controller; controller.enqueue(pcm); } }));
    const live = await wait(() => active.size > 0);
    switchTab('outputs');
    stream.enqueue(pcm);
    stream.close();
    verify('切页停止试听，后台继续生成并归档全部音频',
      live && await wait(finished) && await wait(() => !active.size) && saved[2]?.durationSec === 8);
    switchTab('design');
    generate(new Uint8Array());
    verify('空响应提示失败且不归档', await wait(finished) && saved.length === 3 &&
      $('d-out').querySelector('[data-k="st"]').textContent === '失败' && stop.disabled);
    VoiceTrackOutputs.save = save;
    const previous = window.fetch;
    const pending = $('out-pending-list');
    const count = pending.childElementCount;
    window.fetch = (url, options) => url === '/local/outputs' && options?.method === 'POST'
      ? Promise.resolve(Response.json({ error: '成品库已满，本次未归档。' }, { status: 409 }))
      : previous(url, options);
    generate(pcm);
    await wait(() => pending.childElementCount === count + 1);
    const retained = $('d-out').querySelector('audio').src;
    generate(pcm.slice(0, 48000));
    await wait(() => pending.childElementCount === count + 2);
    verify('快速配音连续满库时两份录音独立暂存，当前仍可下载',
      retained && retained !== $('d-out').querySelector('audio').src &&
      pending.childElementCount === count + 2 && pending.textContent.includes('已暂存到本机') &&
      !$('d-out').querySelector('button').hidden && $('d-out').textContent.includes('未归档'));
    $('d-stop').click();
  } catch (error) { verify('快速配音试听', false, error.stack); }
  finally {
    window.fetch = original;
    VoiceTrackOutputs.save = save;
    AudioBufferSourceNode.prototype.start = startNode;
    $('d-text').value = '';
    $('d-out').replaceChildren();
    switchTab('outputs');
  }

  const lastJob = localStorage.getItem('voicetrack.longform.jobId');
  try {
    let identity;
    const imports = [];
    let revised, holdTrial = false, canceled = false;
    const cloneRequests = [];
    const savedVoice = { id: '', saved: true };
    window.fetch = async (url, options) => {
      if (url === '/api/speech') {
        cloneRequests.push(options.body);
        if (holdTrial) return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
          canceled = true;
          reject(options.signal.reason);
        }));
        return new Response(new Uint8Array(96000), { headers: { 'Content-Type': 'audio/pcm' } });
      }
      if (url === '/api/voices' && options?.method === 'POST') {
        identity = options.body;
        if (savedVoice.id) {
          const added = { id: identity.get('name'), saved: true, metadata: JSON.parse(identity.get('metadata')) };
          imports.push(added);
          return Response.json(added);
        }
        savedVoice.id = identity.get('name');
        savedVoice.metadata = JSON.parse(identity.get('metadata'));
        return Response.json(savedVoice);
      }
      if (url === '/api/voices') return Response.json([savedVoice, ...imports]);
      if (url === '/api/v1/jobs/selftest-longform/plan') {
        const spec = JSON.parse(options.body);
        return Response.json({ readySegments: spec.pauseMs === 250 ? [0, 1] : [0] });
      }
      if (url === '/api/v1/jobs/selftest-longform' && options?.method === 'PATCH') {
        revised = JSON.parse(options.body);
        return Response.json({ id: 'selftest-longform', readySegments: [0, 1], hasPrefix: true, state: 'complete' });
      }
      if (url === '/api/v1/jobs' && options?.method === 'POST') return Response.json({
        id: 'selftest-longform', readySegments: [0], hasPrefix: true, state: 'complete'
      });
      return original(url, options);
    };
    switchTab('clone');
    document.querySelector('#c-src [data-mode="upload"]').click();
    const upload = new DataTransfer();
    const recording = new Float32Array(36 * 24000);
    for (let i = 31 * 24000; i < 35 * 24000; i++) recording[i] = 0.3 * Math.sin(i / 18);
    upload.items.add(new File([BreezeAudio.encodeWav(recording)], '旁白.wav'));
    $('c-file').files = upload.files;
    $('c-file').dispatchEvent(new Event('change'));
    verify('克隆超长录音明确显示默认范围和静音', await wait(() => !$('c-range').hidden) &&
      $('c-duration').textContent.includes('前 30 秒') && $('c-quality').textContent.includes('静音'), $('c-quality').textContent);
    $('c-suggest').click();
    verify('克隆建议选区能找到后半段有效录音', Number($('c-start').value) > 30 && $('c-quality').dataset.tone === 'ok');
    function fill(id, value) {
      $(id).value = value;
      $(id).dispatchEvent(new Event('input'));
    }
    fill('c-end', '36');
    fill('c-start', '0');
    verify('克隆超限选区禁止试读且不沿用旧音频', $('c-audition').disabled &&
      $('c-quality').textContent.includes('超过 30 秒') && !$('c-original').hasAttribute('src'));
    fill('c-start', '31');
    fill('c-end', '35');
    $('c-name').value = '清晨旁白';
    fill('c-reftext', '天亮了。');
    fill('c-text', '早上好！今天一起出门。');
    const beforeTrial = (await api('/local/outputs')).items.length;
    await $('c-audition').onclick();
    const sample = $('c-sample'), reference = $('c-original');
    const trialForm = cloneRequests[0];
    verify('克隆仅试读正文首句且不归档', trialForm?.get('text') === '早上好！' &&
      trialForm.get('ref_text') === '天亮了。' && trialForm.get('ref_audio').size === 44 + 4 * 48000 &&
      !sample.hidden && (await api('/local/outputs')).items.length === beforeTrial, $('c-trial-status').textContent);
    await reference.play();
    const one = sample.paused && !reference.paused;
    await sample.play();
    verify('选区原声和试读切换时互相暂停', one && reference.paused && !sample.paused);
    fill('c-sentence', '另一条小样。');
    const invalidated = sample.hidden && !sample.hasAttribute('src');
    holdTrial = true;
    const pendingTrial = $('c-audition').onclick();
    fill('c-end', '34');
    await pendingTrial;
    verify('修改选区终止自填短句试读并清除旧小样', invalidated && canceled &&
      cloneRequests[1]?.get('text') === '另一条小样。' && sample.hidden && !QuickSpeech.busy());
    holdTrial = false;
    const registry = VoiceTrackCore.blobRegistry;
    const create = registry.create;
    let listened;
    try {
      registry.create = (blob, owner) => {
        if (owner === reference) listened = blob;
        return create(blob, owner);
      };
      fill('c-end', '35');
    } finally { registry.create = create; }
    $('c-first').click();
    const selection = await listened.arrayBuffer();
    const same = async blob => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const expected = new Uint8Array(selection);
      return bytes.length === expected.length && bytes.every((value, i) => value === expected[i]);
    };
    holdTrial = true;
    const leaving = $('c-audition').onclick();
    canceled = false;
    switchTab('direct');
    await leaving;
    verify('切换页面时取消克隆试读', canceled && sample.hidden && !QuickSpeech.busy());
    switchTab('clone');
    holdTrial = false;
    const download = downloadBlob;
    let pack;
    try {
      downloadBlob = blob => { pack = blob; };
      $('c-export-btv').click();
      await wait(() => !!pack);
    } finally { downloadBlob = download; }
    const zip = await pack.arrayBuffer();
    const entry = (await BreezeAudio.zipEntries(zip)).find(e => e.name === 'ref.wav');
    verify('克隆音色包与回听选区一致', await same(new Blob([await BreezeAudio.readEntry(zip, entry)])));
    const previousSave = VoiceTrackOutputs.save;
    try {
      VoiceTrackOutputs.save = async () => null;
      $('c-go').click();
      await wait(() => !QuickSpeech.busy());
      $('c-stop').click();
    } finally { VoiceTrackOutputs.save = previousSave; }
    $('b-text').value = '保留现有长文。';
    await $('c-apply').onclick();
    verify('克隆试读、正文和保存使用同一选区', await same(trialForm.get('ref_audio')) &&
      cloneRequests.at(-1)?.get('text') === $('c-text').value && await same(cloneRequests.at(-1).get('ref_audio')) &&
      await same(identity.get('ref_audio')));
    verify('克隆应用音色到长文时保留原稿且不自动生成', $('b-text').value === '保留现有长文。' &&
      $('b-voice').value === savedVoice.id && !document.querySelector('[data-panel="longform"]').hidden && !revised);
    $('b-voice').value = '';
    $('b-text').value = '';
    switchTab('clone');
    const broken = new DataTransfer();
    broken.items.add(new File(['broken audio'], '损坏.wav'));
    $('c-file').files = broken.files;
    $('c-file').dispatchEvent(new Event('change'));
    verify('克隆损坏文件不复用上次选区', await wait(() => $('c-quality').dataset.tone === 'error') &&
      $('c-range').hidden && $('c-trial').hidden && !reference.hasAttribute('src'));
    verify('克隆保存中文名并选中刚保存的音色', /^[a-zA-Z0-9_-]+$/.test(savedVoice.id) &&
      savedVoice.metadata?.display_name === '清晨旁白' && $('c-voice').value === savedVoice.id &&
      identity.get('ref_text') === '天亮了。' && identity.get('ref_audio').size > 44);
    switchTab('library');
    const files = new DataTransfer();
    for (const name of ['清晨旁白.wav', '待改名.wav']) files.items.add(new File([upload.files[0]], name));
    $('imp-file').files = files.files;
    $('imp-file').dispatchEvent(new Event('change'));
    await wait(() => $('imp-list').querySelectorAll('.imp-row-name:enabled').length === 2);
    for (const input of $('imp-list').querySelectorAll('input')) {
      input.value = input.classList.contains('imp-row-name') ? '清晨旁白' : '天亮了。';
      input.dispatchEvent(new Event('input'));
    }
    $('imp-go').click();
    await wait(() => $('imp-log').textContent.includes('成功 2') && $('b-voice').options.length === 4);
    verify('导入前改名，同名三份各自保存且不替换当前选择', imports.length === 2 &&
      new Set([savedVoice, ...imports].map(v => v.id)).size === 3 && $('c-voice').value === savedVoice.id &&
      imports.every(v => v.metadata.display_name === '清晨旁白' && Date.parse(v.metadata.imported_at)), imports);
    $('imp-clear').click();
    switchTab('longform');
    const edit = value => {
      $('b-text').value = value;
      $('b-text').dispatchEvent(new Event('input'));
    };
    edit('天亮了。');
    await $('b-go').onclick();
    const ready = !$('b-list').hidden && !$('b-wav').disabled;
    edit('天黑了。');
    const stale = $('b-list').hidden && $('b-wav').disabled && $('b-status').textContent.includes('已更改');
    edit('天亮了。');
    verify('长文改稿后隐藏旧录音，恢复原稿后可再次导出', ready && stale &&
      !$('b-list').hidden && !$('b-wav').disabled && $('b-status').textContent.includes('已生成'));
    edit('天亮了。\n出发。');
    const planned = await wait(() => $('b-plan').textContent.includes('沿用 1 段，重录 1 段（第 2 段）'));
    await $('b-go').onclick();
    verify('长文改稿按段预览并更新原任务', planned && revised?.incremental &&
      revised.segments[1].text === '出发。' && $('b-list').children.length === 2);
    edit('天亮了。\n回家。');
    await wait(() => $('b-go').textContent === '只重录 1 段');
    await $('b-go').onclick();
    verify('总段数不变时刷新修改后的台词', $('b-list').textContent.includes('回家。') &&
      !$('b-list').textContent.includes('出发。'));
    $('b-gap').value = '250';
    $('b-gap').dispatchEvent(new Event('change'));
    verify('只调停顿时提示更新音频和字幕', await wait(() => $('b-go').textContent === '更新音频和字幕') &&
      $('b-plan').textContent.includes('沿用 2 段，重录 0 段'));
    $('b-gap').value = '500';
    $('b-gap').dispatchEvent(new Event('change'));
    const library = await api('/local/outputs');
    const linked = library.items.find(item => item.title === '离线精听自测 · 裁剪');
    const chapterItem = library.items.find(item => item.title === '离线精听自测');
    const dialog = $('out-origin');
    const mockFetch = window.fetch;
    const ref = { id: 'selftest-longform', renderId: 'render-one' };
    linked.projectRef = ref;
    chapterItem.projectRef = { id: 'selftest-chapter', renderId: 'render-two' };
    let query, retake, chapterRequest;
    const project = (workspace, id, line = '出发。') => ({
      editor: { workspace, title: '试录', source: '出发。\n' + line, ranges: [[0, 3], [4, 4 + line.length]] },
      chapter: { pauseMs: 500, roles: [{ id: 'narrator', name: '旁白', voiceId: '', instruction: '' }],
        segments: ['出发。', line].map(text => ({ text, speakerId: 'narrator' })) },
      job: { id, title: '试录', state: 'complete', readySegments: [0, 1], hasPrefix: true }, segmentIndex: 1
    });
    window.fetch = async (url, options) => {
      if (url === '/local/outputs') return Response.json(library);
      if (url.startsWith('/api/v1/jobs/selftest-longform/project?')) {
        query = new URL(url, location.href).searchParams;
        return Response.json(project('longform', ref.id));
      }
      if (url === '/api/v1/jobs/selftest-longform/retake') {
        retake = JSON.parse(options.body);
        return Response.json(project('longform', ref.id, retake.text));
      }
      if (url.startsWith('/api/v1/jobs/selftest-chapter/project?')) {
        chapterRequest = url;
        return Response.json(project('chapter', 'selftest-chapter'));
      }
      if (url === '/api/v1/jobs/selftest-chapter/retake') {
        retake = JSON.parse(options.body);
        return Response.json(project('chapter', 'selftest-chapter', retake.text));
      }
      return mockFetch(url, options);
    };
    const row = item => $('out-list').querySelector('[data-id="' + item.id + '"]');
    switchTab('outputs');
    await VoiceTrackOutputs.load();
    row(linked).querySelector('.out-play-btn').click();
    await wait(() => $('out-subtitles').querySelectorAll('.out-linked-cue').length === 2);
    $('out-subtitles').children[1].lastElementChild.click();
    const opened = await wait(() => dialog.open);
    verify('从校对过的字幕回到原稿，按时间选中重复台词的第二段', opened &&
      query?.get('start') === '1750' && query.get('end') === '2500' && query.get('renderId') === ref.renderId &&
      $('b-text').selectionStart === 4 && $('b-text').selectionEnd === 7 && $('out-origin-text').value === '出发。');
    if (!opened) throw Error('未打开原稿编辑框');
    $('out-origin-text').value = '回家。';
    $('out-origin-submit').click();
    verify('重录带上原生成批次，完成后刷新长文和段落', await wait(() => !dialog.open) &&
      retake?.renderId === ref.renderId && retake.segmentIndex === 1 && retake.text === '回家。' &&
      $('b-text').value === '出发。\n回家。' && $('b-list').textContent.includes('回家。'));
    edit('未保存的稿子');
    switchTab('outputs');
    await VoiceTrackOutputs.load();
    const pendingJump = row(linked).querySelector('.out-origin').onclick();
    const confirm = await wait(() => document.querySelector('dialog.core-dialog[open]'));
    if (confirm && confirm !== dialog) confirm.close();
    verify('取消回到原稿，保留未保存的长文', Boolean(confirm && confirm !== dialog) &&
      $('b-text').value === '未保存的稿子' && !dialog.open);
    await pendingJump;
    row(chapterItem).querySelector('.out-play-btn').click();
    await wait(() => $('out-subtitles').querySelectorAll('.out-linked-cue').length === 2);
    $('out-subtitles').children[1].lastElementChild.click();
    // The preceding large-chapter check leaves unsaved annotations in the editor.
    const prompt = await wait(() => document.querySelector('dialog.core-dialog[open]'));
    if (prompt && prompt !== dialog) prompt.querySelector('button[value=confirm]').click();
    verify('章节成品回到原稿，定位到对应台词与角色', await wait(() => dialog.open) &&
      !$('chapter-review').hidden && $('chapter-document').querySelector('[data-index="1"]')?.textContent === '出发。' &&
      $('out-origin-title').textContent.includes('第 2 段') && $('out-origin-label').textContent.includes('旁白'),
      { chapterRequest, open: dialog.open, title: $('out-origin-title').textContent });
    if (dialog.open) {
      $('out-origin-text').value = '我们回家。';
      $('out-origin-submit').click();
      verify('章节重录后正文与批注同步更新', await wait(() => !dialog.open) &&
        retake?.renderId === 'render-two' && retake.segmentIndex === 1 &&
        $('chapter-source').value === '出发。\n我们回家。' &&
        $('chapter-document').querySelector('[data-index="1"]')?.textContent === '我们回家。');
    }
  } catch (error) { verify('录音克隆、长文编辑与成品定位', false, error.stack); }
  finally {
    if (lastJob === null) localStorage.removeItem('voicetrack.longform.jobId');
    else localStorage.setItem('voicetrack.longform.jobId', lastJob);
    window.fetch = original;
    $('c-file').value = $('c-name').value = $('c-reftext').value = $('c-text').value = $('b-text').value = '';
    $('c-file').dispatchEvent(new Event('change'));
    document.querySelector('#c-src [data-mode="library"]').click();
    switchTab('outputs');
  }

  const payload = new DataTransfer();
  payload.items.add(new File(['测试段落。'], '本地文档.txt'));
  payload.items.add(new File(['测试音频'], '本地参考.wav'));
  const drag = type => new DragEvent(type, { dataTransfer: payload, bubbles: true, cancelable: true });
  document.body.dispatchEvent(drag('dragover'));
  const overlay = document.querySelector('.drop-overlay');
  const shown = !overlay.hidden;
  document.body.dispatchEvent(drag('drop'));
  const choice = document.querySelector('.drop-dialog');
  verify('窗口级拖放弹层同时识别文稿和参考音频', shown && overlay.hidden && choice.open &&
    choice.textContent.includes('送入整篇配音') && choice.textContent.includes('导入音色库') &&
    choice.textContent.includes('用于录音克隆') && choice.textContent.includes('用于变声转换'));
  if (choice.open) VoiceTrackCore.modal.close(choice);

  const play = HTMLMediaElement.prototype.play;
  const media = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  let calls = 0, plays = 0, invokedAt;
  try {
    const requestedVoices = [];
    const voices = [{ id: 'fixture-reader', saved: true }, { id: 'fixture-host', saved: true, seconds: 8.2 }];
    window.fetch = async (url, options) => {
      if (url === '/api/voices') return Response.json(voices);
      if (url !== '/api/speech') return original(url, options);
      requestedVoices.push(options.body.get('voice_id'));
      calls++;
      return new Response(new Uint8Array(48000), { headers: { 'Content-Type': 'audio/pcm' } });
    };
    HTMLMediaElement.prototype.play = function () {
      plays++;
      invokedAt = performance.now();
      return play.call(this);
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: async () => { throw new DOMException('Fixture denial', 'NotAllowedError'); }
    } });
    await api('/local/voices-meta/fixture-host', { method: 'PATCH', json: {
      displayName: '林夏', tags: ['女声', '角色'], note: '书店访客', favorite: true
    } });
    switchTab('library');
    await loadVoices();
    const rows = () => [...document.querySelectorAll('#libList .lib-id')].map(row => row.textContent);
    const initial = rows();
    const normalFetch = window.fetch;
    try {
      const failed = () => Response.json({ error: '模拟服务不可用' }, { status: 503 });
      window.fetch = async (url, opts) => {
        if (url === '/local/models') return Response.json({
          models: [{ file: 'test.gguf', active: true }], catalog: [{ file: 'test.gguf' }, { file: 'next.gguf' }],
          download: { running: true, file: 'next.gguf' }
        });
        if (url === '/local/download') throw new Error('模拟断开连接');
        if (['/api/voices', '/local/outputs', '/local/outputs-dir', '/local/download-stop'].includes(url)
          || opts?.method === 'DELETE') return failed();
        return normalFetch(url, opts);
      };
      const last = () => $('toast').lastElementChild?.textContent || '';
      $('lib-refresh').click();
      verify('音色库刷新失败保留列表和名称', await wait(() => last().includes('音色库刷新失败')) &&
        !$('lib-refresh').disabled && rows().join() === initial.join());
      $('libList').querySelector('.voice-more').click();
      [...$('libList').querySelectorAll('.voice-menu button')].find(b => b.textContent === '移除').click();
      const confirm = await wait(() => document.querySelector('.core-dialog[open] [value="confirm"]'));
      confirm?.click();
      verify('菜单移除被拒绝时不报成功', confirm && await wait(() => last().includes('移除失败')) && rows().join() === initial.join());
      switchTab('outputs');
      const before = $('out-list').firstElementChild;
      $('out-refresh').click();
      verify('成品刷新失败保留原列表并可重试', await wait(() => last().includes('模拟服务不可用') && !$('out-refresh').disabled) &&
        last().includes('成品库读取失败') && before === $('out-list').firstElementChild);
      $('out-open-dir').click();
      verify('打开文件夹失败有反馈，普通提示不截获点击', await wait(() => last().includes('打开成品文件夹失败')) &&
        getComputedStyle($('toast').lastElementChild).pointerEvents === 'none');
      $('model-open').click();
      const catalog = await wait(() => $('model-catalog').querySelectorAll('button').length === 2);
      const [have, download] = $('model-catalog').querySelectorAll('button');
      const notice = () => $('model-modal').querySelector('.toast')?.textContent || '';
      download?.click();
      verify('已用模型不可重复操作，下载断线后按钮恢复', catalog && have.disabled && $('model-list').querySelector('button')?.disabled &&
        await wait(() => notice().includes('无法开始下载') && !download.disabled));
      $('model-dl-stop').click();
      verify('取消下载失败在弹窗内提示并可重试', await wait(() => notice().includes('取消下载失败')) &&
        !$('model-dl-stop').disabled && !notice().includes('已取消下载'));
      $('model-close').click();
    } finally { window.fetch = normalFetch; }
    switchTab('library');
    await loadVoices();
    $('lib-fav').click();
    const favorites = rows();
    $('lib-all').click();
    [...$('lib-tags').children].find(button => button.textContent === '角色').click();
    const tagged = rows();
    $('lib-search').value = '无此人';
    $('lib-search').dispatchEvent(new Event('input'));
    const empty = await wait(() => rows().length === 0);
    $('lib-search').value = '访客';
    $('lib-search').dispatchEvent(new Event('input'));
    const found = await wait(() => rows().join() === '林夏');
    verify('音色库收藏置顶、标签与备注防抖检索',
      initial.length === 2 && initial[0] === '林夏' && favorites.join() === '林夏' && tagged.join() === '林夏' && empty && found,
      { initial, favorites, tagged, empty, found });
    const rowButtons = [...$('libList').querySelectorAll('button')];
    const preview = rowButtons.find(button => button.textContent === '试听合成');
    $('lib-sample').value = '今天还营业吗？' + Math.floor(performance.now());
    const listen = $('libList').querySelector('.lib-row > .glyph');
    listen.click();
    const busy = listen.disabled && listen.getAttribute('aria-busy') === 'true';
    await wait(() => !preview.disabled);
    verify('行内试听按钮显示准备状态并恢复播放图标', busy && !listen.disabled && !listen.hasAttribute('aria-busy') && listen.querySelector('svg'));
    const started = performance.now();
    preview.click();
    const playbackMs = invokedAt - started;
    verify('二次试听点击到调用 play() 小于 20 ms，首合成只请求一次，无原声可降级',
      plays === 2 && calls === 1 && playbackMs >= 0 && playbackMs < 20 &&
      rowButtons.some(button => button.textContent === '无原声' && button.disabled),
      { calls, plays, playbackMs: Number(playbackMs.toFixed(2)) });
    $('lib-sample').value += '新句';
    preview.click();
    await wait(() => !preview.disabled);
    verify('试听换句重新推理', plays === 3 && calls === 2);
    voices[0].metadata = { display_name: '林夏', imported_at: '2026-01-02T03:04:05Z' };
    $('lib-search').value = '';
    [...$('lib-tags').children].find(button => button.textContent === '全部标签').click();
    await loadVoices();
    const options = [...$('b-voice').options].filter(o => o.value);
    verify('同名音色保留两个编号和导入时间', options.length === 2 && options.every(o =>
      o.text.includes('林夏 · #' + o.value)) && $('libList').textContent.includes('导入于'), rows());
    const moreButtons = [...$('libList').querySelectorAll('.voice-more')];
    function openVoiceMenu(index, id) {
      const trigger = moreButtons[index];
      trigger.scrollIntoView({ block: 'center', behavior: 'instant' });
      trigger.click();
      const menu = trigger.popoverTargetElement;
      const rect = menu.getBoundingClientRect();
      const controls = trigger.closest('.lib-row').querySelectorAll(':scope > .glyph, .lib-actions button');
      const centers = Array.from(controls, button => button.getBoundingClientRect().top + button.offsetHeight / 2);
      verify('音色操作菜单按编号展开且不溢出 ' + id,
        menu.matches(':popover-open') && trigger.getAttribute('aria-expanded') === 'true' &&
        menu.querySelector('strong').textContent.includes(id) && rect.width > 0 && rect.left >= 0 && rect.top >= 0 &&
        rect.right <= innerWidth && rect.bottom <= innerHeight && Math.max(...centers) - Math.min(...centers) < 2);
      return label => [...menu.querySelectorAll('button')].find(button => button.textContent === label).click();
    }
    openVoiceMenu(0, 'fixture-host')('编辑音色资料');
    const editor = document.querySelector('dialog[open][aria-label="编辑音色资料"]');
    verify('音色菜单编辑命中所选音色并收起', editor?.querySelector('textarea').value === '书店访客' &&
      !document.querySelector('.voice-menu:popover-open'));
    editor?.close();
    await wait(() => !editor?.isConnected);
    $('lib-grid').click();
    for (const action of ['移除', '彻底删除']) {
      openVoiceMenu(1, 'fixture-reader')(action);
      const opened = await wait(() => document.querySelector('dialog[open] [value="cancel"]'));
      const confirm = document.querySelector('dialog[open]');
      verify(action + '音色需要确认且编号正确', opened && confirm?.textContent.includes('fixture-reader'));
      confirm?.querySelector('[value="cancel"]').click();
      await wait(() => !confirm?.isConnected);
    }
    openVoiceMenu(1, 'fixture-reader')('使用此音色');
    verify('从音色卡片菜单带正确编号进入配音', $('r-voice').value === 'fixture-reader' &&
      document.querySelector('.main').dataset.page === 'direct');
    switchTab('library');
    $('lib-lines').click();
    await loadVoices();
    $('lib-sample').value += '同名';
    for (const button of $('libList').querySelectorAll('button')) {
      if (button.textContent !== '试听合成') continue;
      button.click();
      await wait(() => !button.disabled);
    }
    verify('相同试听句按音色编号分别请求', requestedVoices.slice(-2).join() === 'fixture-host,fixture-reader', requestedVoices);
    $('voice-use').click();
    verify('音色详情带着选中编号进入选音色表演', $('r-voice').value === 'fixture-reader' &&
      !document.querySelector('[data-panel="direct"]').hidden);
    switchTab('library');
    $('b-voice').value = 'fixture-reader';
    const removed = voices.shift();
    await loadVoices();
    const retained = $('b-voice').value === removed.id && $('b-voice').selectedOptions[0].dataset.missing;
    voices.push(removed);
    await loadVoices();
    verify('原音色移除不自动换声，恢复后按编号选中', retained && $('b-voice').value === removed.id &&
      !$('b-voice').selectedOptions[0].dataset.missing);
    $('b-voice').value = '';
    switchTab('direct');
    $('r-voice').value = 'fixture-host';
    $('r-text').value = '归档音色检查';
    const archived = new Promise(resolve => {
      const off = VoiceTrackCore.bus.on('outputs:saved', item => { off(); resolve(item); });
      setTimeout(() => { off(); resolve(''); }, 3000);
    });
    $('r-go').click();
    $('r-voice').value = 'fixture-reader';
    switchTab('library');
    const take = await archived;
    verify('选音色表演归档使用点击生成时的音色名和编号', take.voice === '林夏' &&
      take.voiceRefs?.[0].voiceId === 'fixture-host', take);
    switchTab('outputs');
    await VoiceTrackOutputs.load();
    $('out-search').value = '#fixture-host';
    $('out-search').dispatchEvent(new Event('input'));
    verify('成品按编号搜索并展开生成时的音色', await wait(() =>
      $('out-list').querySelectorAll('.out-row').length === 1 && $('out-list').querySelector('.out-voices div')?.textContent === '林夏 · fixture-host'));
    $('out-search').value = '';
    $('out-search').dispatchEvent(new Event('input'));
    switchTab('library');
    const mic = $('lib-mic').querySelector('button');
    mic.click();
    await wait(() => !mic.disabled);
    verify('麦克风拒绝授权提示可改用上传', !mic.disabled && $('lib-mic').textContent.includes('未获授权') &&
      $('lib-mic').textContent.includes('上传文件'));

    switchTab('convert');
    const convertMic = $('v-mic').querySelector('button');
    convertMic.click();
    await wait(() => !convertMic.disabled);
    verify('变声直录使用同一授权回退', $('v-mic').textContent.includes('未获授权'));
    const choose = (input, files) => {
      const data = new DataTransfer();
      files.forEach(file => data.items.add(file));
      input.files = data.files;
      return input.onchange({ target: input });
    };
    // One deterministic, artificial voice-like amplitude envelope at two different lengths.
    const signal = (samples, rate) => Float32Array.from({ length: samples }, (_, i) => {
      const t = i / 24000;
      const envelope = (0.45 + 0.25 * Math.sin(5 * t) + 0.16 * Math.cos(t * 8)) *
        Math.pow(Math.sin(11 * t + Math.sin(t * rate)), 2);
      return Math.sin(i / rate) * envelope;
    });
    const source = BreezeAudio.encodeWav(signal(96000, 19));
    const target = Int16Array.from(signal(120000, 16), n => Math.round(n * 32767));
    const passthrough = window.fetch;
    const sent = [];
    window.fetch = (url, options) => {
      if (url !== '/api/convert') return passthrough(url, options);
      sent.push(['keep_acoustic', 'temperature', 'voice_id'].map(name => options.body.get(name)).join('/'));
      return Promise.resolve(new Response(target, { headers: { 'Content-Type': 'audio/pcm' } }));
    };
    const selected = $('v-voice');
    selected.value = 'fixture-host';
    $('v-presets').querySelector('[data-style="rhythm"]').click();
    const originals = ['雨停了 · 开场', '旧书店 · 问候'].map(name => new File([source], name + '.wav', { type: 'audio/wav' }));
    await choose($('v-file'), originals);
    const count = async () => (await api('/local/outputs')).items.filter(item => item.source === '变声转换').length;
    const prior = await count();
    const off = VoiceTrackCore.bus.on('task:progress', entry => {
      if (entry.id === 'convert' && entry.count === '2/2 条') $('v-stop').click();
    });
    try { await $('v-go').onclick(); } finally { off(); }
    verify('变声预设参数联动、任务中心停止保留首条归档',
      sent.length === 1 && sent[0] === '12/0.2/fixture-host' && $('v-status').textContent.includes('已停止') &&
      await count() === prior + 1 && !$('v-zip').disabled, { sent, status: $('v-status').textContent });
    await $('v-go').onclick();
    verify('变声队列逐条归档与 ZIP 入口', await count() === prior + 3 &&
      $('v-queue').querySelectorAll('button').length === 2 && !$('v-zip').disabled, $('v-status').textContent);
    const a = $('v-a'), b = $('v-b');
    const ready = await wait(() => !$('v-original').disabled && a.duration > 0 && b.duration > 0);
    b.currentTime = 2;
    $('v-original').click();
    const matched = !a.hidden && b.hidden && Math.abs(a.currentTime / a.duration - 0.4) < 0.001;
    $('v-converted').click();
    const painted = ['a', 'b'].every(id => {
      const canvas = $('v-wave-' + id);
      return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(n => n > 0);
    });
    verify('双波形与 A/B 按相对进度切换', ready && matched && painted && a.hidden && !b.hidden &&
      Math.abs(b.currentTime - 2) < 0.001, { ready, matched, painted, a: a.currentTime, b: b.currentTime });
    const fields = $('v-master').querySelectorAll('select');
    fields[0].value = 'audiobook';
    fields[0].dispatchEvent(new Event('change'));
    fields[1].value = 'warm';
    $('v-master').querySelector('.master-deesser').checked = true;
    await $('v-save').onclick();
    const reading = $('v-master').querySelector('.master-meter').textContent;
    verify('去齿音与温暖近讲另存并显示实测响度和峰值', /-18\.0 LUFS.*dBTP/.test(reading) &&
      await count() === prior + 4, reading);

    switchTab('chapter');
    await choose($('chapter-book-file'), [new File(['第一章 雨停了\n书店亮了灯。\n第二章 来客\n门铃响了。'], '书店.txt')]);
    const book = $('chapter-book-dialog');
    const two = book.open && $('chapter-book-list').children.length === 2;
    book.querySelector('[data-flip]').click();
    const none = !book.querySelector('.book-choices input:checked');
    book.querySelector('[data-range-input]').value = '2';
    book.querySelector('[data-range]').click();
    const checks = [...book.querySelectorAll('.book-choices input:checked')].map(box => box.value);
    await $('chapter-book-drafts').onclick();
    const chapters = await api('/api/v1/jobs');
    verify('整本拆章弹窗反选、按范围只存第二章草稿', two && none && checks.join() === '1' &&
      chapters.some(job => job.state === 'draft' && job.title.includes('来客')) &&
      !chapters.some(job => job.title.includes('第一章 雨停了')), { two, none, checks, jobs: chapters.map(j => [j.title, j.state]) });
  } catch (error) { verify('音色库、变声与拆章', false, error.stack); }
  finally {
    window.fetch = original;
    HTMLMediaElement.prototype.play = play;
    if (media) Object.defineProperty(navigator, 'mediaDevices', media);
    else delete navigator.mediaDevices;
    $('lib-search').value = $('lib-sample').value = '';
    $('lib-all').click();
    switchTab('outputs');
    await loadVoices();
    await VoiceTrackOutputs.load();
  }
  return results;
}

async function exercisePluginButtons() {
  const original = window.fetch;
  const results = [];
  const wait = async ready => {
    for (let i = 0; i < 60 && !ready(); i++) await new Promise(resolve => setTimeout(resolve, 25));
    return Boolean(ready());
  };
  const notice = () => $('plugin-modal').querySelector('.notice:last-child')?.textContent || '';
  const current = await VoiceTrackCore.api.json('/local/plugins?catalog=local');
  const item = current.catalog.find(c => current.installed.some(p => p.id === c.id));
  if (!item) return [['离线插件测试数据就绪', false]];
  item.version = '999.0.0';
  let rejectMode = true;
  const fail = () => Response.json({ error: '模拟操作被拒绝' }, { status: 503 });
  try {
    window.fetch = async (url, options) => {
      if (url === '/local/plugins?catalog=local') return Response.json(current);
      if (url === '/local/plugins?refresh=1' || url === '/local/plugins/install') return fail();
      if (url === '/local/plugins/toggle') {
        const { id, enabled } = JSON.parse(options.body);
        if (rejectMode) return fail();
        current.modules.find(m => m.id === id).enabled = enabled;
        return Response.json({ ok: true, modules: current.modules });
      }
      return original(url, options);
    };
    $('plugins-open').click();
    await wait(() => !$('pl-upgrade-all').hidden);
    $('pl-refresh').click();
    results.push(['插件目录请求失败时保留列表且允许重试',
      await wait(() => !$('pl-refresh').disabled && notice().includes('刷新失败')) && !$('pl-upgrade-all').hidden]);
    $('pl-upgrade-all').click();
    results.push(['全部升级被拒绝时列明失败项并恢复按钮',
      await wait(() => !$('pl-upgrade-all').disabled && notice().includes('升级失败')) &&
      notice().includes(item.name) && !$('pl-upgrade-all').hidden]);
    $('pl-mode-lite').click();
    results.push(['模块切换失败时不误报成功', await wait(() => notice().includes('模式切换未完成') && !$('pl-mode-lite').disabled)]);
    rejectMode = false;
    $('pl-mode-lite').click();
    const lite = await wait(() => !$('pl-mode-lite').disabled && document.querySelector('[data-tab="chapter"]').hidden);
    $('pl-mode-full').click();
    results.push(['精简与完整模式按实际开关结果恢复入口', lite &&
      await wait(() => !$('pl-mode-full').disabled && !document.querySelector('[data-tab="chapter"]').hidden) &&
      current.modules.every(m => m.enabled)]);
  } finally {
    window.fetch = original;
    $('pl-close').click();
    await VoiceTrackPlugins.refreshPlugins(false);
  }
  return results;
}

async function exercisePageHelp() {
  const get = id => document.getElementById(id);
  const help = get('help-modal'), more = get('help-more'), catalog = get('help-catalog');
  const errors = [];
  const pages = ['design', 'direct', 'clone', 'chapter', 'longform', 'outputs', 'library', 'convert', 'tools'];
  const total = help.querySelectorAll('.guide-start,.tour-card').length;
  const previous = document.querySelector('.main').dataset.page;
  for (const page of pages) {
    switchTab(page);
    if (page === 'direct') document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', bubbles: true }));
    else get('help-open').click();
    const current = get('help-current');
    const entry = current.firstElementChild;
    if (!help.open) { errors.push(page + ' not opened'); continue; }
    if (!entry?.offsetWidth || current.childElementCount !== 1 ||
        (entry.dataset.topic || entry.dataset.helpPage) !== page || !get('help-empty').hidden ||
        !catalog.hidden || more.getAttribute('aria-expanded') !== 'false' ||
        help.scrollWidth > help.clientWidth || get('help-tour-quick').offsetWidth) errors.push(page + ' current');
    more.click();
    if (!get('help-tour-quick').offsetWidth || !get('guide-list').offsetWidth ||
        more.getAttribute('aria-expanded') !== 'true' || help.querySelectorAll('.guide-start,.tour-card').length !== total ||
        catalog.scrollWidth > catalog.clientWidth) errors.push(page + ' expanded');
    if (page === 'design') {
      more.click();
      if (!catalog.hidden || !entry?.offsetWidth) errors.push('collapse');
    }
    await new Promise(resolve => {
      help.addEventListener('close', resolve, { once: true });
      get('help-close').click();
    });
  }
  for (const [trigger, dialog, expected] of [
    ['settings-open', 'settings-modal', 'export,backup,update'], ['lexicon-open', 'lexicon-dialog', 'lexicon']
  ]) {
    get(trigger).click();
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', bubbles: true }));
    const topics = Array.from(get('help-current').children, node => node.dataset.topic);
    if (!help.open || !catalog.hidden || topics.join() !== expected) errors.push(dialog + ' topics');
    for (const target of [help, get(dialog)]) {
      if (target.open) await new Promise(resolve => {
        target.addEventListener('close', resolve, { once: true });
        target.close();
      });
    }
  }
  switchTab(previous);
  return errors;
}

async function exerciseTours() {
  const get = id => document.getElementById(id);
  const layer = get('tour-layer');
  const errors = [];
  const entries = document.querySelectorAll('#help-modal .tour-card, #help-modal .guide-start');
  let steps = 0;
  for (const entry of entries) {
    const name = entry.id || entry.dataset.topic || entry.dataset.guide;
    get('help-open').click();
    const help = get('help-modal');
    if (!entry.offsetWidth) get('help-more').click();
    if (!entry.offsetWidth) errors.push(name + ' hidden');
    const closed = new Promise(resolve => help.addEventListener('close', resolve, { once: true }));
    entry.click();
    const total = get('tour-dots').childElementCount;
    if (total < 2) errors.push(name + ' missing steps');
    for (let i = 1; i <= total; i++) {
      const ring = get('tour-ring').getBoundingClientRect();
      const pop = get('tour-pop').getBoundingClientRect();
      const arrow = get('tour-arrow').getBoundingClientRect();
      const side = get('tour-pop').dataset.side;
      const vertical = side === 'top' || side === 'bottom';
      const axis = vertical ? arrow.left + arrow.width / 2 : arrow.top + arrow.height / 2;
      if (axis < (vertical ? ring.left : ring.top) || axis > (vertical ? ring.right : ring.bottom) ||
          pop.left < 0 || pop.top < 0 || pop.right > innerWidth || pop.bottom > innerHeight ||
          get('tour-pop').scrollWidth > get('tour-pop').clientWidth + 1) {
        errors.push(name + ' arrow or bounds ' + i + ' ' + JSON.stringify({ side, axis, ring, pop,
          content: get('tour-pop').scrollWidth, available: get('tour-pop').clientWidth }));
      }
      if (name === 'outputs' && i === 3) {
        const filter = get('out-filter').getBoundingClientRect();
        if (Math.abs(ring.left - filter.left + 6) < 1 && Math.abs(ring.top - filter.top + 6) < 1) errors.push('origin points to filter');
      }
      if (pop.left < ring.right && pop.right > ring.left && pop.bottom > ring.top && pop.top < ring.bottom) {
        errors.push(name + ' overlap ' + i);
      }
      if (!layer.open || !layer.contains(document.activeElement) || !get('tour-arrow').offsetWidth ||
          ring.width < 1 || ring.height < 1 || ring.bottom > innerHeight || ring.right > innerWidth ||
          get('tour-step-num').textContent !== i + ' / ' + total) {
        errors.push(name + ' step ' + i);
        break;
      }
      steps++;
      get('tour-next').click();
    }
    if (layer.open || get('app').inert) {
      errors.push(name + ' did not finish');
      get('tour-close').click();
    }
    for (const dialog of document.querySelectorAll('dialog[open]')) {
      await new Promise(resolve => {
        dialog.addEventListener('close', resolve, { once: true });
        dialog.close();
      });
    }
    await closed;
  }
  get('lexicon-open').click();
  const form = get('lexicon-form');
  const fields = [form.elements.pattern, form.elements.replacement, form.elements.scope, form.elements.note, get('lexicon-search')];
  if (new Set(fields.map(field => field.offsetHeight)).size !== 1) errors.push('lexicon input alignment');
  form.elements.pattern.value = '未保存的原词';
  get('lexicon-tour').click();
  get('tour-next').click();
  get('tour-prev').click();
  if (get('tour-step-num').textContent !== '1 / 6') errors.push('lexicon previous');
  get('tour-next').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  if (layer.open || !get('lexicon-dialog').open || get('app').inert) errors.push('lexicon escape');
  if (form.elements.pattern.value !== '未保存的原词') errors.push('lexicon draft');
  get('lexicon-close').click();
  return { entries: entries.length, steps, errors };
}

async function checkRenderer(w, check, dataRoot, hasDirector) {
  const js = source => w.webContents.executeJavaScript(source);
  await js(`(() => {
    document.getElementById('boot').hidden = true;
    document.getElementById('app').hidden = false;
    document.getElementById('onboard-bar').hidden = true;
    window.studioPageErrors = [];
    window.addEventListener('error', event => studioPageErrors.push(event.message));
    window.addEventListener('unhandledrejection', event => studioPageErrors.push(String(event.reason)));
  })()`);
  if (hasDirector) {
    const setup = await js(`(async () => {
      const get = id => document.getElementById(id);
      get('help-open').click();
      get('help-more').click();
      document.querySelector('[data-guide="video-dubbing-studio"]').click();
      const next = get('tour-next');
      const selector = '[data-catalog-id="video-dubbing-studio"] [data-enable-plugin]';
      for (let i = 0; i < 30 && !document.querySelector(selector); i++) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      next.click();
      const target = document.querySelector(selector)?.getBoundingClientRect();
      const ring = get('tour-ring').style;
      const ok = get('plugin-modal').open && get('tour-layer').open && target &&
        Math.abs(parseFloat(ring.left) - target.left + 6) < 1 &&
        Math.abs(parseFloat(ring.top) - target.top + 6) < 1;
      get('tour-close').click();
      get('pl-close').click();
      const { installed } = await VoiceTrackCore.api.json('/local/plugins?catalog=0');
      return !!ok && !installed.some(item => item.id === 'video-dubbing-studio');
    })()`);
    check('未安装插件的箭头指向安装按钮，全程不自动安装', setup);
  }
  if (hasDirector) await js(`(async () => {
    const api = VoiceTrackCore.api.json;
    const { installed } = await api('/local/plugins?catalog=0');
    for (const id of ['english-listening-studio', 'text-normalizer', 'voice-director-pro', 'soundscape-mixer', 'video-dubbing-studio']) {
      if (!installed.some(item => item.id === id)) await api('/local/plugins/install', { method: 'POST', json: { id } });
    }
    await VoiceTrackPlugins.refreshPlugins(false);
  })()`);
  for (const [width, height] of [[960, 640], [1024, 700], [1280, 816], [1440, 860], [1920, 1080]]) {
    await awaitViewport(w, width, height);
    const result = await js(`(async () => {
      const pages = ['chapter', 'longform', 'design', 'clone', 'direct', 'library', 'outputs', 'convert', 'tools'];
      if (${hasDirector}) pages.push('plugin:ai-director', 'plugin:english-listening-studio', 'plugin:text-normalizer',
        'plugin:voice-director-pro', 'plugin:soundscape-mixer', 'plugin:video-dubbing-studio');
      const issues = [];
      let total = 0;
      for (const theme of ['paper', 'dark']) {
        VoiceTrackTheme.set(theme);
        for (const page of pages) {
          switchTab(page);
          await new Promise(resolve => {
            const timer = setTimeout(resolve, 25);
            requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
          });
          const panel = document.querySelector('[data-panel="' + page + '"]');
          const main = document.querySelector('.main');
          const unnamed = [...document.querySelectorAll('button:has(svg)')].filter(button =>
            !button.textContent.trim() && button.getClientRects().length && (!button.title || !button.getAttribute('aria-label')));
          const active = document.querySelectorAll('.nav-item:is(.is-on,.tool-active):not(.unpinned):not([hidden])');
          if (active.length !== 1) issues.push({page, theme, active:active.length});
          if (page === 'plugin:voice-director-pro') {
            const run = document.getElementById('vdp-run').getBoundingClientRect();
            if (run.bottom > innerHeight || !run.height) issues.push({page, theme, bottom:run.bottom});
          }
          if (page === 'plugin:english-listening-studio') {
            const fields = [...panel.querySelectorAll('.els-bar>.field')];
            const rows = new Set(fields.map(el => el.offsetTop));
            if (rows.size > 2 || fields.length !== 4) issues.push({page, theme, fields:fields.length, rows:rows.size});
          }
          if (unnamed.length) issues.push({ page, theme, icons: unnamed.map(button => button.id || button.className) });
          if (!panel || panel.hidden || document.documentElement.dataset.theme !== theme ||
              document.documentElement.scrollWidth > innerWidth + 1 || main.scrollWidth > main.clientWidth + 1) {
            issues.push({ page, theme, width: document.documentElement.scrollWidth, main: [main.clientWidth, main.scrollWidth] });
          }
          total++;
        }
      }
      return { width: innerWidth, height: innerHeight, total, issues };
    })()`);
    check(width + '×' + height + ' 双主题全部工作模式与插件无横向溢出，图标按钮具名',
      result.total === (hasDirector ? 30 : 18) && !result.issues.length && result.width === width && result.height === height, JSON.stringify(result));
  }

  await js(`VoiceTrackTheme.set('paper'); document.querySelector('[data-tab="chapter"]').click();`);
  const shortcut = await js(`(async () => {
    const dialog = document.getElementById('command-dialog');
    const search = document.getElementById('command-search');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
    if (!dialog.open || document.activeElement !== search) return false;
    search.value = 'chengpinku';
    search.dispatchEvent(new Event('input'));
    const rows = [...document.querySelectorAll('#command-results button')];
    if (rows.length !== 1 || rows[0].textContent !== '成品库') return false;
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 40));
    return !dialog.open && !document.querySelector('[data-panel="outputs"]').hidden;
  })()`);
  check('Ctrl+K 打开、拼音过滤、Enter 跳转', shortcut);
  const commands = await js(`(() => {
    $('command-open').click();
    const names = [...$('command-results').querySelectorAll('button')].map(button => button.textContent);
    $('command-close').click();
    return ['导出工作室配置备份', '导入工作室配置备份', '变声直录', '柔和去齿音', '整本拆章', '挖空听写', '跟读留白', '2×2',
      '场景混音台', '视频对轨配音', '自动化热文件夹']
      .filter(title => !names.some(name => name.includes(title)));
  })()`);
  check('Ctrl+K 收录配置迁移与创作流程', !commands.length, JSON.stringify(commands));
  if (hasDirector) {
    const practice = await js(`(async () => {
      $('command-open').click();
      [...$('command-results').children].find(b => b.textContent.includes('挖空听写')).click();
      await new Promise(resolve => setTimeout(resolve, 80));
      const ok = document.activeElement === $('els-script') && !$('els-dictation').checked && $('toast').textContent.includes('先生成听力音频');
      switchTab('outputs');
      return ok;
    })()`);
    check('听写命令在没有音频时定位脚本并提示先生成', practice);
  }
  const wave = await js(`(() => {
    const canvas = document.getElementById('out-wave');
    const frame = () => new Promise(resolve => {
      const timer = setTimeout(resolve, 40);
      requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
    });
    return (async () => {
      if (!canvas.clientWidth || document.getElementById('out-player-box').hidden) return false;
      const pixels = () => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      VoiceTrackTheme.set('paper');
      await frame();
      const light = pixels();
      VoiceTrackTheme.set('dark');
      await frame();
      const dark = pixels();
      VoiceTrackTheme.set('paper');
      return light.length > 4 && light.some((value, i) => value !== dark[i]);
    })();
  })()`);
  check('成品波形随主题重绘', wave);
  const dialogs = [
    ['lexicon-open', 'lexicon-dialog'], ['plugins-open', 'plugin-modal'], ['model-open', 'model-modal'],
    ['settings-open', 'settings-modal'], ['api-open', 'api-modal'], ['diagnostics-open', 'diagnostics-modal'], ['watch-open', 'watch-modal'], ['output edit', 'out-edit']
  ];
  for (const [trigger, dialog] of dialogs) {
    const opened = await js(`(() => {
      const button = ${trigger === 'output edit' ?
        "[...document.querySelectorAll('.out-row button')].find(button => button.textContent === '标题与标签')" :
        'document.getElementById(' + JSON.stringify(trigger) + ')'};
      if (!button) return false;
      if (button.getClientRects().length) button.focus();
      else document.getElementById('help-open').focus();
      window.studioPreviousFocus = document.activeElement;
      if (button.id === 'watch-open') document.getElementById('help-open').click();
      button.click();
      return document.getElementById('${dialog}').open;
    })()`);
    w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await delay(110);
    const state = await js(`({
      closed: !document.getElementById('${dialog}').open, focus: document.activeElement === studioPreviousFocus
    })`);
    check(dialog + ' 打开、Esc 关闭并恢复焦点', opened && state.closed && state.focus, JSON.stringify(state));
    if (!state.closed) await js(`VoiceTrackCore.modal.close(document.getElementById('${dialog}'))`);
  }

  const layout = await js(`(() => {
    const get = id => document.getElementById(id);
    const compact = () => get('app').classList.contains('compact');
    const before = compact();
    get('side-toggle').click();
    const collapsed = compact() !== before && get('side-toggle').getAttribute('aria-expanded') === String(before);
    get('side-toggle').click();
    switchTab('tools');
    const search = get('tool-search');
    search.value = '发音词典';
    search.dispatchEvent(new Event('input'));
    const matched = get('tool-cards').childElementCount === 1 && !!get('tool-cards').querySelector('[data-tool="lexicon"]');
    const pin = () => get('tool-cards').querySelector('[data-tool="lexicon"] .glyph').click();
    pin();
    const pinned = !!get('nav-plugins-items').querySelector('[data-pinned="lexicon"]:not(.unpinned)') &&
      JSON.parse(localStorage.getItem('studio.pins')).includes('lexicon');
    pin();
    search.value = '';
    search.dispatchEvent(new Event('input'));
    const restored = !get('nav-plugins-items').querySelector('[data-pinned="lexicon"]:not(.unpinned)');
    switchTab('library');
    get('lib-grid').click();
    const cards = get('libList').classList.contains('as-grid');
    get('lib-lines').click();
    get('lib-import').click();
    const importer = !get('imp-box').hidden;
    get('lib-import').click();
    switchTab('outputs');
    return { navigation: collapsed && compact() === before, toolbox: matched && pinned && restored,
      voices: cards && !get('libList').classList.contains('as-grid') && importer && get('imp-box').hidden };
  })()`);
  check('折叠侧栏再展开，导航状态一致', layout.navigation);
  check('工具箱搜索、固定发音词典和取消固定', layout.toolbox);
  check('切换音色卡片与列表，展开和收起导入区', layout.voices);

  const studio = await js('(' + exerciseStudio.toString() + ')()');
  for (const result of studio) check(...result);

  const outDir = path.join(dataRoot, 'outputs');
  const indexFile = path.join(outDir, 'index.json');
  const present = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  const fixture = require('../audio-export').wavFromPcm(Buffer.alloc(480));
  const rows = Array.from({ length: 200 }, (_, i) => {
    const id = randomUUID();
    const row = {
      ...present[0], id, bytes: fixture.length, audioFile: id + '.wav', srtFile: '', title: '录音 ' + i,
      favorite: i % 2 === 0, source: i % 3 ? '旁白' : '章节', tags: i < 99 ? ['样本'] : ['交付']
    };
    if (i === 120) {
      const clip = require('../audio-export').wavFromPcm(Buffer.alloc(48000));
      Object.assign(row, { bytes: clip.length, durationSec: 1, format: 'wav', srtFile: id + '.srt' });
      fs.writeFileSync(path.join(outDir, row.audioFile), clip);
      fs.writeFileSync(path.join(outDir, row.srtFile), '1\n00:00:00,000 --> 00:00:01,000\n命中字幕');
    } else {
      fs.writeFileSync(path.join(outDir, row.audioFile), fixture);
    }
    return row;
  });
  fs.writeFileSync(indexFile, JSON.stringify([...present, ...rows]));
  const outputMetrics = await js(`(async () => {
    const el = id => document.getElementById('out-' + id);
    const list = el('list');
    const search = el('search');
    const time = performance.now();
    await VoiceTrackOutputs.load();
    const mountMs = performance.now() - time;
    const initial = list.children.length;
    const kept = [...list.children].find(row => row.textContent.includes('录音 120'));
    el('filter').value = '章节';
    el('favorites').checked = true;
    search.value = '交付 录音';
    const timeFilter = performance.now();
    el('filter').dispatchEvent(new Event('change'));
    const height = list.offsetHeight;
    const filterMs = Math.round(performance.now() - timeFilter);
    const count = list.children.length;
    const same = !!kept && list.contains(kept);

    // A hidden Chromium window may coalesce timers. Measure filtering
    // separately, and wait for the real debounced input to update the DOM.
    const typedAt = performance.now();
    const debounced = await new Promise(resolve => {
      const observer = new MutationObserver(() => finish(list.children.length === 1 && list.firstElementChild === kept));
      const timeout = setTimeout(() => finish(false), 5000);
      function finish(ok) {
        clearTimeout(timeout);
        observer.disconnect();
        resolve(ok);
      }
      observer.observe(list, { childList: true });
      search.value = '不存在的关键词';
      search.dispatchEvent(new Event('input'));
      search.value = '交付 录音 120';
      search.dispatchEvent(new Event('input'));
      if (list.children.length !== count) finish(false);
    });
    return { initial, count, mountMs: Math.round(mountMs), filterMs,
      same, height, debounced, inputMs: Math.round(performance.now() - typedAt) };
  })()`);
  check('200 条成品加载与组合筛选，保留命中节点',
    outputMetrics.initial === present.length + rows.length && outputMetrics.count === 17 && outputMetrics.same &&
    outputMetrics.height > 0 && outputMetrics.mountMs < 1500 && outputMetrics.filterMs < 500 &&
    outputMetrics.debounced, JSON.stringify(outputMetrics));
  const selectedPlayback = await js(`(async () => {
    const row = document.querySelector('#out-list .out-row');
    if (row?.dataset.id !== '${rows[120].id}') return false;
    row.querySelector('.out-play-btn').click();
    const audio = document.getElementById('out-player');
    const captions = document.getElementById('out-subtitles');
    const status = document.getElementById('out-wave-status');
    for (let i = 0; i < 30; i++) {
      if (audio.duration === 1 && captions.textContent === '命中字幕' && !status.textContent) {
        audio.pause();
        return audio.currentSrc.endsWith('/local/outputs/' + row.dataset.id + '/audio');
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
  })()`);
  check('成品库筛选后播放命中音频、字幕与波形', selectedPlayback);
  // The 200-item benchmark should not make every later plugin archive scan its dummy files.
  fs.writeFileSync(indexFile, JSON.stringify(present));
  for (const row of rows) {
    fs.unlinkSync(path.join(outDir, row.audioFile));
    if (row.srtFile) fs.rmSync(path.join(outDir, row.srtFile), { force: true });
  }
  const recovered = await js(`(async () => {
    const recovery = document.getElementById('backend-recovery');
    const original = fetch;
    let cpu = false;
    try {
      window.fetch = (url, options) => {
        if (url !== '/local/runtime') return original(url, options);
        const parsed = JSON.parse(options.body);
        cpu = parsed.device === 'cpu' && parsed.restart === true;
        return Promise.resolve(Response.json({ ok: true, restarted: true }));
      };
      showBackendRecovery(recovery, { exitCode: 9, exitReason: 'vulkan' }, () => {});
      if (recovery.hidden || !recovery.textContent.includes('Vulkan') || !recovery.textContent.includes('退出码 9')) return false;
      recovery.querySelectorAll('button')[1].click();
      await new Promise(resolve => setTimeout(resolve, 35));
      return cpu && recovery.querySelectorAll('button').length === 0;
    } finally { window.fetch = original; recovery.hidden = true; }
  })()`);
  check('推理进程退出显示原因并可请求仅 CPU 重启', recovered);
  const originalSize = w.getContentSize();
  if (hasDirector) {
    const buttons = await js('(' + exercisePluginButtons.toString() + ')()');
    for (const result of buttons) check(...result);
  }
  await awaitViewport(w, 1024, 700);
  const noMotion = await w.webContents.insertCSS('#tour-ring, #tour-pop { transition: none !important; }');
  const helpErrors = await js('(' + exercisePageHelp.toString() + ')()');
  check('九个页面与子模式只显示当前帮助，更多帮助可展开并在重开后收起', !helpErrors.length, JSON.stringify(helpErrors));
  for (const [width, height] of [[960, 600], [1280, 816]]) {
    await awaitViewport(w, width, height);
    const tours = await js('(' + exerciseTours.toString() + ')()');
    check('帮助箭头与提示框 ' + width + '×' + height + '，可前后切换，Esc 保留词典弹窗',
      tours.entries >= 24 && !tours.errors.length, JSON.stringify(tours));
  }
  await w.webContents.removeInsertedCSS(noMotion);
  await awaitViewport(w, ...originalSize);
  const pageErrors = await js('window.studioPageErrors');
  check('渲染器无未捕获异常', pageErrors.length === 0, pageErrors.join(' | '));
}

module.exports = { checkRenderer };
