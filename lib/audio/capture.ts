import { SAMPLE_RATE } from '@/lib/types';

export type CaptureHandlers = {
  onChunk: (audioBase64: string, durationMs: number) => void;
  onLevel: (rms: number) => void;
};

export type CaptureHandle = {
  stop: () => Promise<void>;
  suspend: () => Promise<void>;
  resume: () => Promise<void>;
  setChunkSamples: (samples: number) => void;
  getChunkSamples: () => number;
};

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const characters = new Array<string>(bytes.length);
  for (let index = 0; index < bytes.length; index += 1) {
    characters[index] = String.fromCharCode(bytes[index] ?? 0);
  }
  return btoa(characters.join(''));
}

export async function startCapture(
  stream: MediaStream,
  handlers: CaptureHandlers,
  options?: { chunkSamples?: number },
): Promise<CaptureHandle> {
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  if (context.state === 'suspended') await context.resume();
  await context.audioWorklet.addModule('/worklets/pcm16-writer.js');

  let chunkSamples = options?.chunkSamples ?? 1600;
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  const node = new AudioWorkletNode(context, 'pcm16-writer', {
    processorOptions: { chunkSamples },
  });

  node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
    if (!(event.data instanceof ArrayBuffer)) return;
    const durationMs = (event.data.byteLength / 2 / SAMPLE_RATE) * 1000;
    handlers.onChunk(toBase64(event.data), durationMs);
  };

  source.connect(analyser);
  analyser.connect(node);

  const samples = new Float32Array(analyser.fftSize);
  let frame = 0;
  const tick = () => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (let index = 0; index < samples.length; index += 1) {
      const value = samples[index] ?? 0;
      sum += value * value;
    }
    handlers.onLevel(Math.sqrt(sum / samples.length));
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);

  return {
    getChunkSamples: () => chunkSamples,
    setChunkSamples: (next) => {
      chunkSamples = next;
      node.port.postMessage({ chunkSamples: next });
    },
    suspend: async () => {
      if (context.state === 'running') await context.suspend();
    },
    resume: async () => {
      if (context.state === 'suspended') await context.resume();
    },
    stop: async () => {
      cancelAnimationFrame(frame);
      source.disconnect();
      analyser.disconnect();
      node.disconnect();
      await context.close();
    },
  };
}
