/* global sampleRate, registerProcessor */
// 16 kHz mono PCM writer. Runs off the main thread.
// ScriptProcessorNode is intentionally not used.
class Pcm16Writer extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const requested = options.processorOptions?.chunkSamples ?? 1600;
    this.chunkSamples = requested;
    this.buf = new Int16Array(this.chunkSamples);
    this.pos = 0;
    this.fraction = 0;
    this.port.onmessage = (event) => {
      const next = event.data?.chunkSamples;
      if (!Number.isFinite(next) || next < 160 || next > 8000) return;
      this.chunkSamples = next | 0;
      this.buf = new Int16Array(this.chunkSamples);
      this.pos = 0;
    };
  }

  emit(sample) {
    const clamped = Math.max(-1, Math.min(1, sample));
    this.buf[this.pos++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    if (this.pos === this.chunkSamples) {
      this.port.postMessage(this.buf.buffer.slice(0));
      this.pos = 0;
    }
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels || channels.length === 0 || !channels[0]) return true;
    const frames = channels[0].length;
    const channelCount = channels.length;
    const inputRate = sampleRate;
    const targetRate = 16000;

    if (inputRate === targetRate) {
      for (let index = 0; index < frames; index += 1) {
        let mixed = 0;
        for (let channel = 0; channel < channelCount; channel += 1) {
          mixed += channels[channel][index] || 0;
        }
        this.emit(mixed / channelCount);
      }
      return true;
    }

    // Chrome honors AudioContext({ sampleRate: 16000 }) and resamples for us.
    // If a browser keeps the hardware rate, resample here so the socket still
    // receives pcm_16000.
    const step = inputRate / targetRate;
    let cursor = this.fraction;
    while (cursor < frames) {
      const left = Math.floor(cursor);
      const right = Math.min(left + 1, frames - 1);
      const weight = cursor - left;
      let start = 0;
      let end = 0;
      for (let channel = 0; channel < channelCount; channel += 1) {
        start += channels[channel][left] || 0;
        end += channels[channel][right] || 0;
      }
      start /= channelCount;
      end /= channelCount;
      this.emit(start + (end - start) * weight);
      cursor += step;
    }
    this.fraction = cursor - frames;
    return true;
  }
}

registerProcessor('pcm16-writer', Pcm16Writer);
