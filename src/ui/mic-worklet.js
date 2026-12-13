'use strict';
/* Transfer short batches, not an event per render quantum. Audio is never played through. */
class VoiceTrackRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(2048);
    this.used = 0;
    this.active = true;
    this.port.onmessage = () => {
      this.active = false;
      this.flush();
      this.port.postMessage({ done: true });
    };
  }

  flush() {
    if (!this.used) return;
    const samples = this.used === this.buffer.length ? this.buffer : this.buffer.slice(0, this.used);
    this.port.postMessage({ samples }, [samples.buffer]);
    this.buffer = new Float32Array(2048);
    this.used = 0;
  }

  process(inputs) {
    if (!this.active) return false;
    const channel = inputs[0]?.[0];
    if (channel) for (let i = 0; i < channel.length; i++) {
      this.buffer[this.used++] = channel[i];
      if (this.used === this.buffer.length) this.flush();
    }
    return true;
  }
}
registerProcessor('voicetrack-recorder', VoiceTrackRecorder);
