import type { SourceKind } from '@/lib/types';

export class SourceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'SourceError';
    this.code = code;
  }
}

type CapturableVideo = HTMLVideoElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

export const INSECURE_MIC_MESSAGE = '마이크는 HTTPS(보안 연결)에서만 사용할 수 있습니다. 주소가 https로 시작하는지 확인하세요.';
export const DISPLAY_AUDIO_NOTE = '이 브라우저에서는 탭·시스템 오디오를 지원하지 않습니다.';
export const FILE_CAPTURE_MESSAGE = '이 브라우저에서는 파일 소리를 캡처할 수 없습니다. 마이크 녹음은 계속 사용할 수 있습니다.';

export type MediaCapabilities = {
  secureMic: boolean;
  tabAudio: boolean;
  systemAudio: boolean;
  fileCapture: boolean;
  displayNote: string | null;
  fileNote: string | null;
  micNote: string | null;
};

export type MediaCapabilityInput = {
  userAgent?: string;
  vendor?: string;
  platform?: string;
  maxTouchPoints?: number;
  secureContext?: boolean;
  hasGetUserMedia?: boolean;
  hasGetDisplayMedia?: boolean;
  hasCaptureStream?: boolean;
};

export function isIosDevice(userAgent: string, platform = '', maxTouchPoints = 0): boolean {
  if (/iPad|iPhone|iPod/.test(userAgent)) return true;
  return platform === 'MacIntel' && maxTouchPoints > 1;
}

export function detectMediaCapabilities(input: MediaCapabilityInput = {}): MediaCapabilities {
  const userAgent = input.userAgent ?? '';
  const vendor = input.vendor ?? '';
  const ios = isIosDevice(userAgent, input.platform ?? '', input.maxTouchPoints ?? 0);
  const android = /Android/i.test(userAgent);
  const chromiumDesktop = /Chrome|Chromium|Edg\//.test(userAgent)
    && !/CriOS|EdgiOS|FxiOS|OPiOS/.test(userAgent)
    && !ios
    && !android;
  const safari = ios || (/Safari\//.test(userAgent) && /Apple/.test(vendor) && !/Chrome|Chromium|CriOS|FxiOS|Edg\/|EdgiOS|OPR\/|OPiOS/.test(userAgent));
  const secureMic = Boolean(input.secureContext && input.hasGetUserMedia);
  const displayAudio = Boolean(input.secureContext && input.hasGetDisplayMedia && chromiumDesktop);
  const fileCapture = Boolean(input.hasCaptureStream) && !ios && !safari;
  return {
    secureMic,
    tabAudio: displayAudio,
    systemAudio: displayAudio,
    fileCapture,
    displayNote: displayAudio ? null : DISPLAY_AUDIO_NOTE,
    fileNote: fileCapture ? null : FILE_CAPTURE_MESSAGE,
    micNote: secureMic ? null : INSECURE_MIC_MESSAGE,
  };
}

let cachedCapabilities: MediaCapabilities | null = null;

export function readMediaCapabilities(): MediaCapabilities {
  if (cachedCapabilities) return cachedCapabilities;
  const video = typeof document === 'undefined' ? null : document.createElement('video');
  const hasCaptureStream = Boolean(video && ('captureStream' in video || 'mozCaptureStream' in video));
  cachedCapabilities = detectMediaCapabilities({
    userAgent: navigator.userAgent,
    vendor: navigator.vendor,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    secureContext: window.isSecureContext,
    hasGetUserMedia: Boolean(navigator.mediaDevices?.getUserMedia),
    hasGetDisplayMedia: Boolean(navigator.mediaDevices?.getDisplayMedia),
    hasCaptureStream,
  });
  return cachedCapabilities;
}

type TabCaptureConstraints = DisplayMediaStreamOptions & {
  preferCurrentTab?: boolean;
  selfBrowserSurface?: 'include' | 'exclude';
  systemAudio?: 'include' | 'exclude';
  surfaceSwitching?: 'include' | 'exclude';
};

const cleanAudio = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

function stopTracks(stream: MediaStream) {
  stream.getTracks().forEach((track) => track.stop());
}

async function captureDisplay(systemAudio: 'include' | 'exclude'): Promise<MediaStream> {
  const support = readMediaCapabilities();
  if (!support.tabAudio || !navigator.mediaDevices?.getDisplayMedia) {
    throw new SourceError('DISPLAY_MEDIA_UNSUPPORTED', DISPLAY_AUDIO_NOTE);
  }
  const constraints: TabCaptureConstraints = {
    video: true,
    audio: cleanAudio,
    preferCurrentTab: false,
    selfBrowserSurface: 'exclude',
    systemAudio,
    surfaceSwitching: 'include',
  };
  return navigator.mediaDevices.getDisplayMedia(constraints);
}

export async function listAudioInputs(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((device) => device.kind === 'audioinput');
}

export async function getMicrophoneStream(deviceId?: string): Promise<MediaStream> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new SourceError('INSECURE_CONTEXT', INSECURE_MIC_MESSAGE);
  }
  const spoken: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: { ideal: 1 },
  };
  const attempts: MediaStreamConstraints[] = [];
  if (deviceId) attempts.push({ audio: { ...spoken, deviceId: { ideal: deviceId } } });
  attempts.push({ audio: spoken });
  attempts.push({ audio: true });
  let last: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      last = error;
      if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) throw error;
    }
  }
  throw last instanceof Error ? last : new SourceError('MIC_FAILED', '마이크를 열 수 없습니다.');
}

function fileAudioStream(video: CapturableVideo): MediaStream {
  const capture = video.captureStream ?? video.mozCaptureStream;
  if (!capture) throw new SourceError('CAPTURE_STREAM_UNSUPPORTED', FILE_CAPTURE_MESSAGE);
  try {
    const stream = capture.call(video);
    if (stream.getAudioTracks().length === 0) {
      stopTracks(stream);
      throw new SourceError('NO_FILE_AUDIO', '파일에서 오디오 트랙을 찾지 못했습니다. 마이크 녹음은 계속 사용할 수 있습니다.');
    }
    return stream;
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw new SourceError('CAPTURE_STREAM_UNSUPPORTED', FILE_CAPTURE_MESSAGE);
  }
}

export async function getSourceStream(
  kind: SourceKind,
  options: { deviceId?: string; video?: HTMLVideoElement | null } = {},
): Promise<MediaStream> {
  if (kind === 'dual') {
    throw new SourceError('DUAL_DIRECT', '마이크와 시스템 음성은 한 스트림으로 섞지 않습니다.');
  }

  if (kind === 'mic') return getMicrophoneStream(options.deviceId);

  if (kind === 'tab' || kind === 'system') {
    const display = await captureDisplay(kind === 'system' ? 'include' : 'exclude');
    display.getVideoTracks().forEach((track) => track.stop());
    if (display.getAudioTracks().length === 0) {
      stopTracks(display);
      if (kind === 'tab') {
        throw new SourceError(
          'NO_TAB_AUDIO',
          '탭 오디오가 공유되지 않았습니다. 공유 창에서 영상 탭을 고르고 ‘탭 오디오 공유’를 켠 뒤 다시 시도하세요.',
        );
      }
      throw new SourceError(
        'NO_SYSTEM_AUDIO',
        '시스템 오디오가 공유되지 않았습니다. 전체 화면을 고르고 ‘시스템 오디오 공유’를 켜세요.',
      );
    }
    return display;
  }

  const video = options.video as CapturableVideo | null | undefined;
  if (!video?.src) {
    throw new SourceError('FILE_MISSING', '재생할 파일을 먼저 선택하세요.');
  }
  video.playbackRate = 1;
  try {
    await video.play();
    return fileAudioStream(video);
  } catch (error) {
    video.pause();
    throw error;
  }
}

export function describeMediaError(error: unknown): string {
  if (error instanceof SourceError) return error.message;
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return '마이크 권한 요청이 취소되었거나 거부되었습니다. 브라우저 설정에서 마이크를 허용해 주세요.';
    if (error.name === 'NotFoundError') return '사용할 마이크를 찾지 못했습니다.';
    if (error.name === 'NotReadableError') return '마이크를 열 수 없습니다. 다른 앱이 사용 중일 수 있습니다.';
    if (error.name === 'AbortError') return '마이크 요청이 중단되었습니다.';
    if (error.name === 'SecurityError') return INSECURE_MIC_MESSAGE;
    if (error.name === 'OverconstrainedError') return '이 기기에서 요청한 마이크 설정을 지원하지 않습니다. 기본 마이크로 다시 시도하세요.';
  }
  if (error instanceof Error && error.message) return error.message;
  return '오디오 입력을 시작하지 못했습니다.';
}
