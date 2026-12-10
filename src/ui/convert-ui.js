'use strict';

function bindConvertUI({ $, toast, speech }) {
  const { ui, stopStream, streamSpeech, fileOf } = speech;
  var u = ui('v');
  u.stop.onclick = stopStream;
  u.go.onclick = function () {
    var file = fileOf($('v-file'));
    if (!file) { toast('请先选择源录音'); return; }
    var vid = $('v-voice').value;
    if (!vid) { toast('请选择目标音色'); return; }
    BreezeAudio.prepare(file, 120).then(function (res) {
      var base = String(file.name || 'source').replace(/\.[^.]+$/, '') || 'source';
      var wavFile = new File([res.blob], base + '.wav', { type: 'audio/wav' });
      var f = new FormData();
      f.append('source', wavFile, wavFile.name);
      f.append('voice_id', vid);
      if ($('v-text').value.trim()) f.append('text', $('v-text').value.trim());
      f.append('keep_acoustic', $('v-keep').value || '0');
      f.append('temperature', $('v-temp').value || '0.3');
      f.append('seed', $('v-seed').value || '42');
      streamSpeech('/api/convert', f, u);
    }).catch(function (e) { toast('源录音解码失败：' + String((e && e.message) || e)); });
  };
}
