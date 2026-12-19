'use strict';
const fs = require('node:fs');
const path = require('node:path');

async function exercise(mode, makeMovie) {
  const checks = [];
  const verify = (name, ok, detail='') => checks.push([name, Boolean(ok), String(detail).slice(0,220)]);
  const original = window.fetch;
  const url=URL.createObjectURL, click=HTMLAnchorElement.prototype.click, blobs=new Map();
  const files = {};
  const sleep = () => new Promise(resolve => setTimeout(resolve, 35));
  const wait = async (test, name) => {
    for (let n=0; n<160; n++) { if (test()) return; await sleep(); }
    throw Error('等待超时 ' + name + ' ' + ($(name)?.textContent || $('toast').textContent));
  };
  const open = id => switchTab('plugin:' + id);
  const invoke = id => $(id).onclick();
  const pending = $('out-pending-list');
  const api = VoiceTrackCore.api.json;
  try {
    window.fetch = (url, opts) => url === '/api/speech' ?
      Promise.resolve(new Response(Int16Array.from({length:48000}, (_,i)=>10000*Math.sin(i/12)),{headers:{'Content-Type':'audio/pcm'}})) :
      original(url,opts);
    URL.createObjectURL=blob=>{const u=url.call(URL,blob);blobs.set(u,blob);return u;};
    HTMLAnchorElement.prototype.click=function(){if(!this.download)return click.call(this);files[this.download]=blobs.get(this.href)};
    VoiceTrackCore.modal.close($('model-modal'));
    if (mode === 'initialize') {
      for (const id of ['soundscape-mixer','video-dubbing-studio']) {
        await api('/local/plugins/install',{method:'POST',json:{id}});
      }
      await VoiceTrackPlugins.refreshPlugins(false);
      verify('加载六个离线插件', document.querySelectorAll('.plugin-tab[data-ready]').length===6,$('toast').textContent);
      open('voice-director-pro');
      $('vdp-text').value='三份试音。';
      await invoke('vdp-run');
      for(const button of document.querySelectorAll('#vdp-results button'))if(button.textContent==='下载 WAV')button.click();
      verify('声音实验室可独立下载三份 WAV',[1,2,3].every(n=>files['lab-'+n+'.wav']?.size>44));
      open('soundscape-mixer');
      const sources=new DataTransfer();
      const wav=BreezeAudio.encodeWav(Float32Array.from({length:120000},(_,i)=>0.35*Math.sin(i/15)));
      sources.items.add(new File([wav],'rain.wav',{type:'audio/wav'}));
      sources.items.add(new File(['1\n00:00:00,200 --> 00:00:01,500\n窗外小雨\n'],'rain.srt'));
      $('scm-files').files=sources.files;
      $('scm-files').dispatchEvent(new Event('change'));
      await wait(()=>!$('scm-desk').disabled && !$('scm-export').disabled,'scm-status');
      $('scm-format').value='wav';
      $('scm-export').click();
      await wait(()=>!$('scm-desk').disabled,'scm-status');
      verify('场景混音台 Worker 正常归档',!!$('scm-status').dataset.outputId,$('scm-status').textContent);
      open('video-dubbing-studio');
      const transfer=new DataTransfer();
      transfer.items.add(await makeMovie());
      transfer.items.add(new File(['1\n00:00:00,250 --> 00:00:02,050\nCan you see the mountains?\n看见远处的山了吗？\n\n2\n00:00:02,500 --> 00:00:04,750\nThe sun is setting.\n太阳快下山了。\n'],'movie.srt'));
      await $('vd-workbench').ondrop({preventDefault(){},stopPropagation(){},dataTransfer:transfer});
      await wait(()=>$('vd-video').readyState>=2 && !$('vd-run').disabled,'vd-status');
      await invoke('vd-run');
      const states=Array.from($('vd-list').children, row=>row.dataset.state);
      verify('视频对轨读取 WebM 并逐句自动微缩', states.join(',')==='shrunk,fit' && !$('vd-export').disabled,states+' '+$('vd-status').textContent);
      await invoke('vd-export');
      verify('视频对轨正常归档并下载双语字幕',!!$('vd-status').dataset.outputId && files['video-dubbing.wav']?.size===240044 &&
        (await files['video-dubbing.srt'].text()).includes('mountains?'),$('vd-status').textContent);
    }
    if (mode==='srt' || mode==='full') {
      const count=pending.childElementCount;
      open('ai-director');
      await wait(()=>!$('aid-project-new').disabled,'aid-status');
      await invoke('aid-project-new');
      $('aid-project-title').value='独立归档验证';
      $('aid-article').value='雨停了，窗边亮起一盏灯。';
      $('aid-article').dispatchEvent(new Event('input'));
      await invoke('aid-plan-local');
      await invoke('aid-synth-all');
      await invoke('aid-dl-wav');
      await invoke('aid-dl-srt');
      verify('AI 导演 '+mode+' 正确提示并保留配套文件',
        $('aid-status').textContent.includes(mode==='srt'?'字幕未保存':'未能自动归档') &&
        files['ai-director.wav']?.size>44 && files['ai-director.srt']?.size>10 &&
        pending.childElementCount===count+1,$('aid-status').textContent);
      open('english-listening-studio');
      $('els-script').value='Ann: Room 304. || Room three oh four.\nBob: Thank you.';
      await invoke('els-go');
      for(const type of ['wav','srt','json'])await invoke('els-dl-'+type);
      verify('英语听力 '+mode+' 正确提示并保留音频、字幕与时间轴',
        $('els-status').textContent.includes(mode==='srt'?'字幕未保存':'未能自动归档') &&
        files['listening.wav']?.size>44 && (await files['listening.srt'].text()).includes('Room 304.') &&
        files['listening-timeline.json']?.size>10 && pending.childElementCount===count+2,$('els-status').textContent);
    }
    if(mode==='write'||mode==='full'){
      switchTab('design');
      const count=pending.childElementCount;
      for(const n of [1,2]){
        $('d-text').value='第'+n+'份快配';
        $('d-text').dispatchEvent(new Event('input'));
        $('d-go').click();
        await wait(()=>pending.childElementCount>=count+n && !$('d-go').disabled,'d-out');
        $('d-stop').click();
      }
      verify('快速配音 '+mode+' 连续两份独立保留',pending.childElementCount===count+2 && !$('d-out').querySelector('button').hidden && $('d-out').textContent.includes('未归档'));
      open('soundscape-mixer');
      $('scm-export').click();
      await wait(()=>!$('scm-desk').disabled,'scm-status');
      if(!$('scm-download').hidden) $('scm-download').click();
      if(!$('scm-srt-download').hidden) $('scm-srt-download').click();
      verify('混音 '+mode+' 保留试听与双文件下载',!$('scm-status').dataset.outputId &&
        $('scm-audio').src && Object.values(files).some(f=>f.size===480044) && pending.childElementCount===count+3 &&
        (await Object.entries(files).filter(([key])=>key.endsWith('.srt')).at(-1)?.[1]?.text())?.includes('窗外小雨'),$('scm-status').textContent);
      open('video-dubbing-studio');
      await invoke('vd-export');
      verify('视频对轨 '+mode+' 保留完整音轨与双语字幕',!$('vd-status').dataset.outputId &&
        files['video-dubbing.wav']?.size===240044 && (await files['video-dubbing.srt'].text()).includes('mountains?') &&
        pending.childElementCount===count+4,$('vd-status').textContent);
    }
  } catch(e) { verify('交付验证 '+mode,false,e.stack); }
  finally { window.fetch=original; URL.createObjectURL=url;HTMLAnchorElement.prototype.click=click; }
  return checks;
}

module.exports=async function verifyBackport(w,check,root){
  const scratch = path.dirname(__dirname);
  if (!/^\.qa-291-[a-zA-Z0-9]{6}$/.test(path.basename(scratch)) ||
      root !== path.join(scratch, 'profile') || root !== process.env.BREEZE_DATA ||
      fs.readFileSync(path.join(root,'.isolated-qa'), 'utf8') !== path.basename(scratch)) {
    throw Error('Expected isolated QA data');
  }
  const out=path.join(root,'outputs');
  const execute=async mode=>{
    const result=await w.webContents.executeJavaScript('('+exercise.toString()+')('+JSON.stringify(mode)+','+studioMovie.toString()+')');
    for(const row of result)check(...row);
  };
  await execute('initialize');
  for(const [mode,suffix] of [['srt','.srt'],['write','index.json']]){
    const rename=fs.renameSync;
    fs.renameSync=(from,to)=>{
      if(path.dirname(to)===out && to.endsWith(suffix))throw Object.assign(Error('isolated disk full'),{code:'ENOSPC'});
      return rename(from,to);
    };
    try{await execute(mode)}finally{fs.renameSync=rename}
  }
  const index=path.join(out,'index.json');
  const rows=JSON.parse(fs.readFileSync(index,'utf8'));
  const wav=require('./audio-export').wavFromPcm(Buffer.alloc(240));
  while(rows.length<500){
    const id='fixture-'+rows.length;
    fs.writeFileSync(path.join(out,id+'.wav'),wav,{flag:'wx'});
    rows.push({id,title:id,format:'wav',audioFile:id+'.wav',srtFile:'',favorite:true,tags:[]});
  }
  fs.writeFileSync(index,JSON.stringify(rows));
  const snapshot=fs.readFileSync(index);
  await execute('full');
  check('满库后原索引逐字节保留',snapshot.equals(fs.readFileSync(index)));
  const loaded=new Promise(resolve=>w.webContents.once('did-finish-load',resolve));
  w.webContents.reload();
  await loaded;
  for(const row of await w.webContents.executeJavaScript('('+checkPendingDownloads.toString()+')()'))check(...row);
};

async function studioMovie() {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 360;
  const c = canvas.getContext('2d');
  const sky = c.createLinearGradient(0, 0, 0, 360);
  sky.addColorStop(0, '#487581');
  sky.addColorStop(0.57, '#f4bf89');
  sky.addColorStop(1, '#465963');
  c.fillStyle = sky;
  c.fillRect(0, 0, 640, 360);
  c.fillStyle = '#fff0b7';
  c.beginPath();
  c.arc(422, 141, 42, 0, Math.PI * 2);
  c.fill();
  for (const [z, color] of ['#807572', '#586069', '#304853', '#122e36'].entries()) {
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, 360);
    for (let x = 0; x <= 640; x++) {
      c.lineTo(x, 177 + z * 40 + 25 * Math.sin(x / 68 + z * 4) + 13 * Math.cos(x / 26 + z) +
        4 * Math.sin(x / 7) + 2 * Math.cos(x / 3));
    }
    c.lineTo(640, 360);
    c.fill();
  }
  const img = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.85));
  const data = new DataView(await img.arrayBuffer());
  // Extended WebP can place VP8X and a colour profile before the lossy chunk.
  let frame;
  for (let pos = 12; pos + 8 <= data.byteLength;) {
    const size = data.getUint32(pos + 4, true);
    if (data.getUint32(pos) === 0x56503820) { frame = img.slice(pos + 8, pos + 8 + size); break; }
    pos += 8 + size + (size & 1);
  }
  if (!frame) throw new Error('WebP 未返回 VP8 关键帧。');
  const u8 = (...bytes) => new Uint8Array(bytes);
  const tag = (id, ...parts) => {
    const body = new Blob(parts);
    return new Blob([u8(...id, 0x20 | (body.size >> 16), body.size >> 8, body.size), body]);
  };
  const header = tag([0x1a, 0x45, 0xdf, 0xa3], tag([0x42, 0x82], 'webm'),
    tag([0x42, 0x87], u8(2)), tag([0x42, 0x85], u8(2)));
  const duration = new DataView(new ArrayBuffer(8));
  duration.setFloat64(0, 5000);
  const info = tag([0x15, 0x49, 0xa9, 0x66], tag([0x2a, 0xd7, 0xb1], u8(15, 66, 64)), tag([0x44, 0x89], duration),
    tag([0x4d, 0x80], 'Studio'), tag([0x57, 0x41], 'Studio'));
  const tracks = tag([0x16, 0x54, 0xae, 0x6b], tag([0xae],
    tag([0xd7], u8(1)), tag([0x73, 0xc5], u8(1)), tag([0x83], u8(1)), tag([0x86], 'V_VP8'),
    tag([0xe0], tag([0xb0], u8(2, 128)), tag([0xba], u8(1, 104)))));
  const blocks = [];
  for (let ms = 0; ms < 5000; ms += 250) blocks.push(tag([0xa3], u8(0x81, ms >> 8, ms, 0x80), frame));
  const cluster = tag([0x1f, 0x43, 0xb6, 0x75], tag([0xe7], u8(0)), ...blocks);
  return new File([header, tag([0x18, 0x53, 0x80, 0x67], info, tracks, cluster)], '山间来信.webm', { type: 'video/webm' });
}
async function checkPendingDownloads() {
  const results = [];
  const list = $('out-pending-list');
  const wait = async ready => {
    for (let i = 0; i < 100 && !ready(); i++) await new Promise(resolve => setTimeout(resolve, 30));
    return ready();
  };
  const oldDownload = downloadBlob;
  const oldAdd = IDBObjectStore.prototype.add;
  const oldFetch = window.fetch;
  const downloads = [];
  try {
    downloadBlob = (blob, name) => downloads.push({ blob, name });
    const find = label => [...list.children].find(row => row.textContent.includes(label));
    await wait(() => find('英语听力'));
    const getPair = row => {
      const buttons = row.querySelectorAll('button');
      buttons[0].click();
      buttons[1].click();
      return downloads.splice(0);
    };
    const stored = find('英语听力');
    const pair = stored ? getPair(stored) : [];
    results.push(['重新加载窗口后从暂存取回音频和对应字幕',
      !!stored && !stored.textContent.includes('仅在当前窗口') &&
      (await pair[0].blob.arrayBuffer()).byteLength > 44 && (await pair[1].blob.text()).includes('Room 304.')]);

    IDBObjectStore.prototype.add = function () { throw new DOMException('fixture', 'QuotaExceededError'); };
    window.fetch = (url, opts) => url === '/local/outputs' && opts?.method === 'POST'
      ? Promise.resolve(Response.json({ error: '磁盘写入失败' }, { status: 400 })) : oldFetch(url, opts);
    const srt = '1\n00:00:00,000 --> 00:00:00,500\n暂存测试';
    const wav = BreezeLongform.wav([{ start: 0, samples: 12000, chunks: [new Uint8Array(24000)] }], 0);
    const result = await VoiceTrackOutputs.save({ title: '双重写入失败', audioBlob: wav, srtText: srt });
    const memory = find('双重写入失败');
    const fallback = memory ? getPair(memory) : [];
    results.push(['成品库和暂存同时失败，窗口内仍可下载且明确提示',
      !result && !!memory && memory.textContent.includes('仅在当前窗口') &&
      fallback[0].blob === wav && await fallback[1].blob.text() === srt]);

    const count = list.childElementCount;
    const originalRow = [...list.children].find(row => row.textContent.includes('英语听力') &&
      row.querySelector('.out-retry')?.textContent === '只重试字幕');
    let audioPosts = 0, srtPosts = 0, failSubtitle = false;
    window.fetch = (url, opts) => {
      if (opts?.method === 'POST' && url === '/local/outputs') audioPosts++;
      if (opts?.method === 'POST' && String(url).endsWith('/srt')) {
        srtPosts++;
        if (failSubtitle) return Promise.resolve(Response.json({ error: 'disk full' }, { status: 400 }));
      }
      return oldFetch(url, opts);
    };
    originalRow?.querySelector('.out-retry').click();
    await wait(() => list.childElementCount === count - 1);
    await VoiceTrackPending.restore();
    results.push(['刷新后只重试字幕，不再上传音频，成功后移除暂存',
      !!originalRow && audioPosts === 0 && srtPosts === 1 && list.childElementCount === count - 1]);

    const retryMemory = () => find('双重写入失败')?.querySelector('.out-retry');
    const retryTwice = async () => {
      const button = retryMemory();
      button.click();
      button.click();
      await wait(() => !retryMemory()?.disabled);
    };
    await retryTwice();
    results.push(['满库重试失败，保留同一份暂存和下载入口',
      audioPosts === 1 && srtPosts === 1 && retryMemory()?.textContent === '重试归档' &&
      list.childElementCount === count - 1 && getPair(find('双重写入失败'))[0].blob === wav]);
    const fixture = (await VoiceTrackCore.api.json('/local/outputs')).items.find(item =>
      item.id === 'fixture-499' && item.title === 'fixture-499' && item.audioFile === 'fixture-499.wav');
    if (!fixture) throw Error('未找到隔离测试专用占位文件');
    await VoiceTrackCore.api('/local/outputs/fixture-499', { method: 'DELETE' });
    audioPosts = srtPosts = 0;
    failSubtitle = true;
    await retryTwice();
    results.push(['双击只上传一次，重试时字幕写入失败转为仅补字幕',
      audioPosts === 1 && srtPosts === 1 && retryMemory()?.textContent === '只重试字幕' &&
      list.childElementCount === count - 1]);
    failSubtitle = false;
    await retryTwice();
    const rows = (await VoiceTrackCore.api.json('/local/outputs')).items.filter(item => item.title === '双重写入失败');
    results.push(['再次补字幕后只留一条成品，原始音频与字幕配套',
      !retryMemory() && audioPosts === 1 && srtPosts === 2 && rows.length === 1 && rows[0].bytes === wav.size &&
      (await (await oldFetch('/local/outputs/' + rows[0].id + '/srt')).text()) === srt]);
  } finally {
    window.fetch = oldFetch;
    IDBObjectStore.prototype.add = oldAdd;
    downloadBlob = oldDownload;
  }
  return results;
}
