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
  getPeakRms: () => number;
};

type AudioContextConstructor = typeof AudioContext;

let sharedContext: AudioContext | null = null;
let workletReady: Promise<void> | null = null;
let captureUsers = 0;
let suspendHolds = 0;
let gestureResumeInstalled = false;

function audioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === 'undefined') return null;
  const scoped = window as Window & { webkitAudioContext?: AudioContextConstructor };
  return window.AudioContext ?? scoped.webkitAudioContext ?? null;
}

function createAudioContext(Ctor: AudioContextConstructor): AudioContext {
  // Default hardware rate — forcing 16000 breaks Chromium getDisplayMedia → MediaStreamSource.
  // pcm16-writer resamples to 16 kHz for Scribe.
  return new Ctor();
}

function shouldAutoResume(): boolean {
  return captureUsers > 0 && suspendHolds === 0;
}

function onSharedState(): void {
  const context = sharedContext;
  if (!context || !shouldAutoResume() || context.state !== 'suspended') return;
  void context.resume().catch(() => undefined);
}

function installGestureResume(): void {
  if (gestureResumeInstalled || typeof document === 'undefined') return;
  gestureResumeInstalled = true;
  const kick = () => {
    if (!shouldAutoResume()) return;
    const context = sharedContext;
    if (context && context.state === 'suspended') void context.resume().catch(() => undefined);
  };
  document.addEventListener('pointerdown', kick, true);
  document.addEventListener('touchend', kick, true);
  document.addEventListener('keydown', kick, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') kick();
  });
}

export function primeAudioContext(): void {
  installGestureResume();
  const Ctor = audioContextConstructor();
  if (!Ctor) return;
  if (!sharedContext || sharedContext.state === 'closed') {
    sharedContext = createAudioContext(Ctor);
    workletReady = null;
    suspendHolds = 0;
    sharedContext.addEventListener('statechange', onSharedState);
  }
  if (sharedContext.state === 'suspended') void sharedContext.resume().catch(() => undefined);
}

/** Resume after getDisplayMedia / focus loss; retries because the share picker often suspends AudioContext. */
export async function ensureAudioContextRunning(): Promise<boolean> {
  primeAudioContext();
  const context = sharedContext;
  if (!context) return false;
  for (const delay of [0, 50, 150, 400, 800]) {
    if (delay > 0) await new Promise<void>((resolve) => { window.setTimeout(resolve, delay); });
    if (context.state === 'closed') return false;
    if (context.state === 'running') return true;
    await context.resume().catch(() => undefined);
  }
  return context.state === 'running';
}

export async function parkAudioContext(): Promise<void> {
  if (captureUsers > 0) return;
  const context = sharedContext;
  if (context && context.state === 'running') await context.suspend().catch(() => undefined);
}

async function ensureWorklet(context: AudioContext): Promise<void> {
  if (!context.audioWorklet) {
    throw new Error('이 브라우저는 실시간 오디오 처리를 지원하지 않습니다. Chrome 또는 Edge 최신 버전을 사용하세요.');
  }
  if (!workletReady) {
    workletReady = context.audioWorklet.addModule('/worklets/pcm16-writer.js').catch((error: unknown) => {
      workletReady = null;
      throw error;
    });
  }
  await workletReady;
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const characters = new Array<string>(bytes.length);
  for (let index = 0; index < bytes.length; index += 1) {
    characters[index] = String.fromCharCode(bytes[index] ?? 0);
  }
  return btoa(characters.join(''));
}

/**
 * Keep display capture alive without speaker output. Always muted + volume 0.
 * STT audio comes from createMediaStreamSource(stream), not from this element.
 */
async function latchMutedDisplayElement(stream: MediaStream): Promise<HTMLVideoElement | null> {
  if (typeof document === 'undefined') return null;
  if (stream.getVideoTracks().length === 0) return null;
  const video = document.createElement('video');
  video.setAttribute('playsinline', 'true');
  video.setAttribute('aria-hidden', 'true');
  video.playsInline = true;
  video.autoplay = true;
  // Hard silence at the element — never unmuted, never volume > 0.
  video.muted = true;
  video.defaultMuted = true;
  video.volume = 0;
  video.width = 1;
  video.height = 1;
  video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;bottom:0;';
  video.srcObject = stream;
  document.body.appendChild(video);
  stream.getAudioTracks().forEach((track) => {
    if (!track.enabled) track.enabled = true;
  });
  try {
    await video.play();
  } catch {
    await new Promise<void>((resolve) => { window.setTimeout(resolve, 50); });
    await video.play().catch(() => undefined);
  }
  // Re-assert silence after play() — some browsers flip muted during autoplay policy handling.
  video.muted = true;
  video.volume = 0;
  return video;
}

function releaseLatchElement(element: HTMLMediaElement | null): void {
  if (!element) return;
  try {
    element.pause();
  } catch {
    // ignore
  }
  element.srcObject = null;
  element.remove();
}

export type CaptureNoiseMode = 'mic' | 'playback' | 'file';

export async function startCapture(
  stream: MediaStream,
  handlers: CaptureHandlers,
  options?: {
    chunkSamples?: number;
    playbackGain?: number;
    displayAudio?: boolean;
    /** Mic-only WebAudio cleanup. Never use mic DSP on system/tab display capture. */
    noiseMode?: CaptureNoiseMode;
  },
): Promise<CaptureHandle> {
  const running = await ensureAudioContextRunning();
  const context = sharedContext;
  if (!context) throw new Error('이 브라우저는 오디오 처리를 지원하지 않습니다.');
  if (!running && context.state !== 'running') {
    throw new Error('오디오 엔진이 일시 정지되었습니다. 페이지를 한 번 클릭한 뒤 다시 녹음하세요.');
  }
  captureUsers += 1;
  const isDisplay = Boolean(options?.displayAudio || stream.getVideoTracks().length > 0);
  const noiseMode: CaptureNoiseMode = options?.noiseMode
    ?? (isDisplay ? 'playback' : 'mic');
  let latch: HTMLVideoElement | null = null;
  try {
    await ensureWorklet(context);
  } catch (error) {
    captureUsers = Math.max(0, captureUsers - 1);
    throw error;
  }

  let chunkSamples = options?.chunkSamples ?? 1600;
  let peakRms = 0;

  // Listen-only path: MediaStreamSource → worklet. Never MediaElementSource (that echoed speakers
  // when the element played unmuted in e6491f1). Default-rate context keeps Win Chrome display audio alive.
  const source = context.createMediaStreamSource(stream);
  const inputGain = context.createGain();
  inputGain.gain.value = Math.max(0.5, Math.min(3, options?.playbackGain ?? 1));
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0;
  const node = new AudioWorkletNode(context, 'pcm16-writer', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    processorOptions: { chunkSamples },
  });

  // Mic-only gentle cleanup. System/tab stay passthrough (+gain) so loopback is not blanked.
  const micNodes: AudioNode[] = [];
  let chainHead: AudioNode = source;
  if (noiseMode === 'mic') {
    const highpass = context.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 85;
    highpass.Q.value = 0.707;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -28;
    compressor.knee.value = 18;
    compressor.ratio.value = 2.5;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.2;
    source.connect(highpass);
    highpass.connect(compressor);
    chainHead = compressor;
    micNodes.push(highpass, compressor);
  }

  node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
    if (!(event.data instanceof ArrayBuffer)) return;
    const samples = new Int16Array(event.data);
    let sum = 0;
    for (let index = 0; index < samples.length; index += 1) {
      const value = (samples[index] ?? 0) / 0x8000;
      sum += value * value;
    }
    if (samples.length > 0) {
      const rms = Math.sqrt(sum / samples.length);
      if (rms > peakRms) peakRms = rms;
    }
    const durationMs = (event.data.byteLength / 2 / SAMPLE_RATE) * 1000;
    handlers.onChunk(toBase64(event.data), durationMs);
  };

  // Pull the graph without routing to speakers (no context.destination).
  const sink = context.createMediaStreamDestination();
  chainHead.connect(inputGain);
  inputGain.connect(analyser);
  analyser.connect(node);
  node.connect(sink);

  // Optional muted latch after the graph is live — keeps Chrome capture warm, zero speaker output.
  if (isDisplay) {
    latch = await latchMutedDisplayElement(stream);
  }

  const timeDomain = new Float32Array(analyser.fftSize);
  let frame = 0;
  const tick = () => {
    analyser.getFloatTimeDomainData(timeDomain);
    let sum = 0;
    for (let index = 0; index < timeDomain.length; index += 1) {
      const value = timeDomain[index] ?? 0;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / timeDomain.length);
    if (rms > peakRms) peakRms = rms;
    handlers.onLevel(rms);
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);

  return {
    getChunkSamples: () => chunkSamples,
    getPeakRms: () => peakRms,
    setChunkSamples: (next) => {
      chunkSamples = next;
      node.port.postMessage({ chunkSamples: next });
    },
    suspend: async () => {
      suspendHolds += 1;
      if (latch && !latch.paused) latch.pause();
      if (context.state === 'running') await context.suspend();
    },
    resume: async () => {
      suspendHolds = Math.max(0, suspendHolds - 1);
      if (suspendHolds === 0 && context.state === 'suspended') await context.resume();
      if (suspendHolds === 0 && latch) {
        latch.muted = true;
        latch.volume = 0;
        await latch.play().catch(() => undefined);
      }
    },
    stop: async () => {
      cancelAnimationFrame(frame);
      source.disconnect();
      for (const item of micNodes) item.disconnect();
      inputGain.disconnect();
      analyser.disconnect();
      node.disconnect();
      try {
        sink.disconnect();
      } catch {
        // MediaStreamDestination may not implement disconnect the same way on all engines.
      }
      node.port.onmessage = null;
      releaseLatchElement(latch);
      latch = null;
      captureUsers = Math.max(0, captureUsers - 1);
      if (captureUsers === 0) {
        suspendHolds = 0;
        workletReady = null;
        context.removeEventListener('statechange', onSharedState);
        if (sharedContext === context) sharedContext = null;
        await context.close();
      }
    },
  };
}
