/* Breeze TTS 2 —— 音频导入工具
 * 把任意浏览器能解码的音频（wav / mp3 / m4a / flac / ogg）统一成
 * 后端要求的 24 kHz 单声道 16-bit WAV，并支持读取 .btv 音色包（zip）。
 */
(function (global) {
  var SR = 24000;

  function AudioCtx() {
    var C = window.AudioContext || window.webkitAudioContext;
    if (!C) throw new Error('当前运行时不支持 Web Audio');
    return new C();
  }

  function decode(arrayBuffer) {
    var c = AudioCtx();
    var settled = false;
    return new Promise(function (res, rej) {
      function ok(b) { if (settled) return; settled = true; try { c.close(); } catch (e) { } res(b); }
      function bad(e) { if (settled) return; settled = true; try { c.close(); } catch (e) { } rej(e || new Error('音频解码失败')); }
      var r;
      try { r = c.decodeAudioData(arrayBuffer.slice(0), ok, bad); }
      catch (e) { bad(e); return; }
      if (r && r.then) r.then(ok, bad);
    });
  }

  function truncate(buffer, maxSec) {
    if (!maxSec || buffer.duration <= maxSec) return buffer;
    var len = Math.floor(maxSec * buffer.sampleRate);
    var out = new AudioBuffer({ length: len, sampleRate: buffer.sampleRate, numberOfChannels: buffer.numberOfChannels });
    for (var c = 0; c < buffer.numberOfChannels; c++) out.copyToChannel(buffer.getChannelData(c).subarray(0, len), c);
    return out;
  }

  function toMono24k(buffer) {
    var outLen = Math.max(1, Math.ceil(buffer.duration * SR));
    var off = new OfflineAudioContext(1, outLen, SR);
    var src = off.createBufferSource();
    if (buffer.numberOfChannels === 1) {
      src.buffer = buffer;
    } else {
      var mono = off.createBuffer(1, buffer.length, buffer.sampleRate);
      var dst = mono.getChannelData(0);
      // 每个声道只取一次视图，避免在逐采样循环中反复跨过 Web Audio 接口。
      var i, count = buffer.numberOfChannels;
      if (count === 2) {
        var left = buffer.getChannelData(0), right = buffer.getChannelData(1);
        for (i = 0; i < dst.length; i++) dst[i] = (left[i] + right[i]) / 2;
      } else {
        var channels = [];
        for (var c = 0; c < count; c++) channels.push(buffer.getChannelData(c));
        for (i = 0; i < dst.length; i++) {
          var sum = 0;
          for (var j = 0; j < count; j++) sum += channels[j][i];
          dst[i] = sum / count;
        }
      }
      src.buffer = mono;
    }
    src.connect(off.destination);
    src.start(0);
    return off.startRendering();
  }

  function encodeWav(samples) {
    var n = samples.length;
    var buf = new ArrayBuffer(44 + n * 2);
    var v = new DataView(buf);
    function ascii(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    ascii(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); ascii(8, 'WAVE');
    ascii(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, SR, true); v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    ascii(36, 'data'); v.setUint32(40, n * 2, true);
    var o = 44;
    for (var i = 0; i < n; i++) {
      var s = samples[i];
      s = s > 1 ? 1 : (s < -1 ? -1 : s);
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  /* 统一入口：文件 -> { blob(24k mono wav), seconds, trimmed } */
  function prepare(file, maxSec) {
    return file.arrayBuffer().then(decode).then(function (buffer) {
      var src = truncate(buffer, maxSec);
      var trimmed = src !== buffer;
      return toMono24k(src).then(function (rendered) {
        var blob = encodeWav(rendered.getChannelData(0));
        return { blob: blob, seconds: rendered.duration, trimmed: trimmed, bytes: blob.size };
      });
    });
  }

  /* ---------- .btv 音色包（zip） ---------- */
  function zipEntries(arrayBuffer) {
    var dv = new DataView(arrayBuffer), u8 = new Uint8Array(arrayBuffer);
    var eocd = -1;
    var stop = Math.max(0, u8.length - 66000);
    for (var i = u8.length - 22; i >= stop; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return Promise.reject(new Error('不是有效的音色包（zip）'));
    var count = dv.getUint16(eocd + 10, true);
    var off = dv.getUint32(eocd + 16, true);
    var list = [];
    for (var n = 0; n < count; n++) {
      if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
      var method = dv.getUint16(off + 10, true);
      var csize = dv.getUint32(off + 20, true);
      var nameLen = dv.getUint16(off + 28, true);
      var extraLen = dv.getUint16(off + 30, true);
      var cmtLen = dv.getUint16(off + 32, true);
      var lho = dv.getUint32(off + 42, true);
      var name = new TextDecoder().decode(u8.subarray(off + 46, off + 46 + nameLen));
      var lnameLen = dv.getUint16(lho + 26, true);
      var lextraLen = dv.getUint16(lho + 28, true);
      list.push({ name: name, method: method, csize: csize, dataStart: lho + 30 + lnameLen + lextraLen });
      off += 46 + nameLen + extraLen + cmtLen;
    }
    return Promise.resolve(list);
  }

  function readEntry(arrayBuffer, entry) {
    var slice = new Uint8Array(arrayBuffer, entry.dataStart, entry.csize);
    if (entry.method === 0) return Promise.resolve(slice);
    if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('运行时不支持解压，请手动解包后导入 wav'));
    var stream = new Blob([slice]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
  }

  var crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (var i = 0; i < 256; i++) {
        var c = i;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[i] = c >>> 0;
      }
    }
    var crc = 0xffffffff;
    for (var j = 0; j < bytes.length; j++) crc = crcTable[(crc ^ bytes[j]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  /* Store ZIP：默认返回 Blob；Node 导出可直接合并各段，复用相同的文件头与目录。 */
  function buildZip(files, joinParts) {
    if (files.length > 0xffff) throw new RangeError('ZIP 文件数超过 65535，请分批导出。');
    var enc = new TextEncoder();
    var locals = [];
    var centrals = [];
    var offset = 0;
    for (var i = 0; i < files.length; i++) {
      var nameBytes = enc.encode(files[i].name);
      if (nameBytes.length > 0xffff) throw new RangeError('ZIP 文件名超过 65535 字节，请缩短名称。');
      var data = files[i].data instanceof Uint8Array ? files[i].data : new Uint8Array(files[i].data);
      var crc = crc32(data);
      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8
      lv.setUint16(8, 0, true);      // Store
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      local.set(nameBytes, 30);
      locals.push(local, data);

      var central = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      central.set(nameBytes, 46);
      centrals.push(central);
      offset += local.length + data.length;
    }
    var cdSize = centrals.reduce(function (s, b) { return s + b.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    var parts = locals.concat(centrals, [eocd]);
    return typeof joinParts === 'function' ? joinParts(parts) : new Blob(parts, { type: 'application/zip' });
  }

  var api = {
    SR: SR,
    prepare: prepare,
    encodeWav: encodeWav,
    decode: decode,
    toMono24k: toMono24k,
    zipEntries: zipEntries,
    readEntry: readEntry,
    buildZip: buildZip
  };
  if (global) global.BreezeAudio = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
