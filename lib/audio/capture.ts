import { isIosDevice } from '@/lib/audio/sources';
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
  const ios = typeof navigator !== 'undefined' && isIosDevice(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);
  if (ios) return new Ctor();
  try {
    return new Ctor({ sampleRate: SAMPLE_RATE });
  } catch {
    return new Ctor();
  }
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
 * Chrome often feeds silence into createMediaStreamSource unless the same MediaStream is
 * also attached to a muted, playing HTMLMediaElement (display-capture / WebRTC quirk).
 */
async function latchStreamElement(stream: MediaStream): Promise<HTMLMediaElement | null> {
  if (typeof document === 'undefined') return null;
  const hasVideo = stream.getVideoTracks().length > 0;
  const element = document.createElement(hasVideo ? 'video' : 'audio');
  element.setAttribute('playsinline', 'true');
  element.setAttribute('aria-hidden', 'true');
  element.muted = true;
  element.defaultMuted = true;
  element.autoplay = true;
  if (hasVideo) {
    const video = element as HTMLVideoElement;
    video.playsInline = true;
    video.width = 1;
    video.height = 1;
  }
  element.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;bottom:0;';
  element.srcObject = stream;
  document.body.appendChild(element);
  try {
    await element.play();
  } catch {
    // Autoplay may still settle after resume; keep the element attached either way.
  }
  return element;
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

export async function startCapture(
  stream: MediaStream,
  handlers: CaptureHandlers,
  options?: { chunkSamples?: number; playbackGain?: number },
): Promise<CaptureHandle> {
  const running = await ensureAudioContextRunning();
  const context = sharedContext;
  if (!context) throw new Error('이 브라우저는 오디오 처리를 지원하지 않습니다.');
  if (!running && context.state !== 'running') {
    throw new Error('오디오 엔진이 일시 정지되었습니다. 페이지를 한 번 클릭한 뒤 다시 녹음하세요.');
  }
  captureUsers += 1;
  let latch: HTMLMediaElement | null = null;
  try {
    await ensureWorklet(context);
    // Display shares include a video track from the picker. Chrome often delivers silent
    // samples to createMediaStreamSource unless that stream is also playing on a muted element.
    if (stream.getVideoTracks().length > 0 || options?.playbackGain) {
      latch = await latchStreamElement(stream);
    }
  } catch (error) {
    releaseLatchElement(latch);
    captureUsers = Math.max(0, captureUsers - 1);
    throw error;
  }

  let chunkSamples = options?.chunkSamples ?? 1600;
  let peakRms = 0;
  const source = context.createMediaStreamSource(stream);
  const inputGain = context.createGain();
  inputGain.gain.value = Math.max(0.5, Math.min(3, options?.playbackGain ?? 1));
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

  // Keep the graph pulling frames; mute the destination so the user does not hear loopback.
  const silent = context.createGain();
  silent.gain.value = 0;
  source.connect(inputGain);
  inputGain.connect(analyser);
  analyser.connect(node);
  node.connect(silent);
  silent.connect(context.destination);

  // Do NOT stop display video tracks — that can silence Chrome's MediaStreamSource even after connect.
  // Keep them enabled; the muted latch element prevents audible playback.

  const samples = new Float32Array(analyser.fftSize);
  let frame = 0;
  const tick = () => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (let index = 0; index < samples.length; index += 1) {
      const value = samples[index] ?? 0;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / samples.length);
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
      if (context.state === 'running') await context.suspend();
    },
    resume: async () => {
      suspendHolds = Math.max(0, suspendHolds - 1);
      if (suspendHolds === 0 && context.state === 'suspended') await context.resume();
    },
    stop: async () => {
      cancelAnimationFrame(frame);
      source.disconnect();
      inputGain.disconnect();
      analyser.disconnect();
      node.disconnect();
      silent.disconnect();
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
