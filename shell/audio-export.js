'use strict';

const { measureLoudness, truePeak, mixMaster, equalPowerPan, masterStereo } = require('./audio/dsp');
const { measureWav, pcm24kWav, wavFromPcm, trimWav, wavFromStereoPcm } = require('./audio/pcm');
const { encodeMp3FromTimeline, encodeStereoMp3 } = require('./audio/encoders');
const { alignSrt, parseSrtCues } = require('./audio/subtitles');
const { masterExport, buildStemsZip } = require('./audio/master');
module.exports = {
  ...require('./audio/effects'),
  encodeMp3FromTimeline, buildStemsZip, measureLoudness, truePeak, mixMaster, masterExport, measureWav,
  alignSrt, pcm24kWav, wavFromPcm, trimWav, parseSrtCues,
  wavFromStereoPcm, encodeStereoMp3, equalPowerPan, masterStereo
};

const { isMainThread, parentPort, workerData } = require('node:worker_threads');
if (!isMainThread && workerData?.measureAudio !== undefined) {
  try {
    const wav = workerData.measureAudio;
    if (!(wav instanceof ArrayBuffer) || wav.byteLength > 120 * 1024 * 1024) {
      throw new Error('测量音频须为 120 MiB 以内的 24 kHz 单声道或立体声 WAV。');
    }
    parentPort.postMessage(measureWav(Buffer.from(wav)));
  } catch (error) { parentPort.postMessage({ error: error.message }); }
} else if (!isMainThread && workerData?.audioExport) {
  const { voiceWav, musicWav, stems, zipPath, ...options } = workerData.audioExport;
  let metrics;
  masterExport({
    ...options,
    onMetrics: value => { metrics = value; },
    voiceWav: Buffer.from(voiceWav),
    musicWav: musicWav && Buffer.from(musicWav),
    stems: stems && Buffer.from(stems),
    report: workerData.reportStages ? stage => parentPort.postMessage({ stage }) : undefined,
    zip: require(zipPath)
  }).then(buffer => {
    const bytes = Uint8Array.from(buffer);
    parentPort.postMessage({ bytes, ...metrics }, [bytes.buffer]);
  }).catch(error => parentPort.postMessage({ error: error.message }));
}
