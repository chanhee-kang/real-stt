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
export const DISPLAY_AUDIO_NOTE = '탭·시스템 오디오는 Chrome 또는 Edge 데스크톱에서 사용할 수 있습니다.';
export const FILE_CAPTURE_MESSAGE = '이 브라우저에서는 파일 소리를 캡처할 수 없습니다. 마이크 녹음은 계속 사용할 수 있습니다.';

export type MediaCapabilities = {
  secureMic: boolean;
  tabAudio: boolean;
  systemAudio: boolean;
  /** True when tab works but full-desktop system loopback is unreliable (e.g. older macOS Chrome). */
  preferTabForPlayback: boolean;
  fileCapture: boolean;
  displayNote: string | null;
  fileNote: string | null;
  micNote: string | null;
  platformNote: string | null;
};

export type DisplayCaptureInfo = {
  requested: 'tab' | 'system';
  surface: 'tab' | 'system';
  fellBackToTab: boolean;
};

let lastDisplayCapture: DisplayCaptureInfo | null = null;

export function consumeDisplayCaptureInfo(): DisplayCaptureInfo | null {
  const info = lastDisplayCapture;
  lastDisplayCapture = null;
  return info;
}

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

function isMacDesktop(userAgent: string, platform: string, ios: boolean): boolean {
  if (ios) return false;
  return /Mac/i.test(platform) || /Macintosh|Mac OS X/i.test(userAgent);
}

function chromiumMajor(userAgent: string): number | null {
  const match = userAgent.match(/(?:Chrome|Chromium|Edg|OPR)\/(\d+)/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

export function detectMediaCapabilities(input: MediaCapabilityInput = {}): MediaCapabilities {
  const userAgent = input.userAgent ?? '';
  const vendor = input.vendor ?? '';
  const platform = input.platform ?? '';
  const ios = isIosDevice(userAgent, platform, input.maxTouchPoints ?? 0);
  const android = /Android/i.test(userAgent);
  const chromiumDesktop = /Chrome|Chromium|Edg\/|OPR\//.test(userAgent)
    && !/CriOS|EdgiOS|FxiOS|OPiOS/.test(userAgent)
    && !ios
    && !android;
  const safari = ios || (/Safari\//.test(userAgent) && /Apple/.test(vendor) && !/Chrome|Chromium|CriOS|FxiOS|Edg\/|EdgiOS|OPR\/|OPiOS/.test(userAgent));
  const firefox = /Firefox\//.test(userAgent) && !ios;
  const secureMic = Boolean(input.secureContext && input.hasGetUserMedia);
  const hasDisplay = Boolean(input.secureContext && input.hasGetDisplayMedia);
  const mac = isMacDesktop(userAgent, platform, ios);
  const major = chromiumMajor(userAgent);
  // Tab audio: Chromium desktop. System/loopback: Windows Chromium always; macOS needs Chrome 141+ (and macOS 14.2+).
  const tabAudio = hasDisplay && chromiumDesktop;
  const systemAudio = tabAudio && (!mac || (major != null && major >= 141));
  const preferTabForPlayback = tabAudio && !systemAudio;
  const fileCapture = Boolean(input.hasCaptureStream) && !ios && !safari;
  let displayNote: string | null = null;
  let platformNote: string | null = null;
  if (ios) {
    displayNote = 'iPhone·iPad·Safari에서는 탭·시스템 오디오 공유 API가 없습니다. 마이크만 사용할 수 있습니다. 재생음은 Windows/macOS의 Chrome 또는 Edge에서 들으세요.';
  } else if (safari || firefox) {
    displayNote = 'Safari·Firefox는 탭·시스템 오디오 캡처를 지원하지 않습니다. Chrome 또는 Edge 데스크톱에서 열어 주세요.';
  } else if (!tabAudio) {
    displayNote = DISPLAY_AUDIO_NOTE;
  }
  if (mac && tabAudio && !systemAudio) {
    platformNote = '이 macOS Chrome에서는 전체 화면 시스템 오디오가 불안정하거나 없습니다. 입력에서 ‘탭’을 고르고 재생 중인 Chrome 탭 + 탭 오디오 공유를 쓰세요. 시스템 루프백은 Chrome 141+ / macOS 14.2+ 또는 BlackHole→마이크가 필요합니다.';
  } else if (mac && systemAudio) {
    platformNote = 'macOS 시스템 오디오는 전체 화면 + ‘시스템 오디오 공유’가 필요합니다. 안 되면 ‘탭’ 오디오를 쓰거나 BlackHole을 마이크로 선택하세요.';
  }
  return {
    secureMic,
    tabAudio,
    systemAudio,
    preferTabForPlayback,
    fileCapture,
    displayNote,
    fileNote: fileCapture ? null : FILE_CAPTURE_MESSAGE,
    micNote: secureMic ? null : INSECURE_MIC_MESSAGE,
    platformNote,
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
  monitorTypeSurfaces?: 'include' | 'exclude';
  windowAudio?: 'exclude' | 'window' | 'system';
};

function stopTracks(stream: MediaStream) {
  stream.getTracks().forEach((track) => track.stop());
}

async function waitForUnmute(track: MediaStreamTrack, timeoutMs: number): Promise<void> {
  if (!track.muted) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      track.removeEventListener('unmute', finish);
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    track.addEventListener('unmute', finish, { once: true });
  });
}

async function requireLiveDisplayAudio(stream: MediaStream, kind: 'tab' | 'system'): Promise<MediaStreamTrack> {
  const audio = stream.getAudioTracks()[0];
  if (!audio) {
    stopTracks(stream);
    if (kind === 'tab') {
      throw new SourceError(
        'NO_TAB_AUDIO',
        '탭 오디오가 공유되지 않았습니다. 공유 창에서 Chrome 탭을 고르고 ‘탭 오디오 공유’를 켠 뒤 다시 시도하세요.',
      );
    }
    throw new SourceError(
      'NO_SYSTEM_AUDIO',
      '시스템 오디오가 공유되지 않았습니다. 공유 창에서 ‘전체 화면’을 고르고 ‘시스템 오디오 공유’(또는 Also share system audio)를 켜세요. 창만 고르면 스피커 소리가 안 들어옵니다.',
    );
  }
  if (!audio.enabled) audio.enabled = true;
  await waitForUnmute(audio, 1000);
  if (audio.readyState === 'ended' || !audio.enabled || audio.muted) {
    stopTracks(stream);
    throw new SourceError(
      kind === 'tab' ? 'NO_TAB_AUDIO' : 'NO_SYSTEM_AUDIO',
      kind === 'tab'
        ? '탭 오디오 트랙이 음소거되었거나 종료되었습니다. 공유 창에서 ‘탭 오디오 공유’를 켠 뒤 다시 시도하세요.'
        : '시스템 오디오 트랙이 음소거되었거나 종료되었습니다. 전체 화면 + ‘시스템 오디오 공유’를 켠 상태로 다시 공유하세요.',
    );
  }
  return audio;
}

function isRetryableDisplayError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  return error instanceof DOMException
    && (error.name === 'OverconstrainedError' || error.name === 'TypeError');
}

async function captureDisplay(mode: 'tab' | 'system'): Promise<MediaStream> {
  const support = readMediaCapabilities();
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new SourceError('DISPLAY_MEDIA_UNSUPPORTED', support.displayNote || DISPLAY_AUDIO_NOTE);
  }
  if (mode === 'tab' && !support.tabAudio) {
    throw new SourceError('DISPLAY_MEDIA_UNSUPPORTED', support.displayNote || DISPLAY_AUDIO_NOTE);
  }
  if (mode === 'system' && !support.systemAudio) {
    throw new SourceError('DISPLAY_MEDIA_UNSUPPORTED', support.displayNote || DISPLAY_AUDIO_NOTE);
  }

  // Prefer picker settings that surface system/tab audio. The browser still requires the
  // share dialog; we cannot auto-check the audio box, only open it with the right pane.
  const attempts: TabCaptureConstraints[] = mode === 'system'
    ? [
      {
        video: { displaySurface: 'monitor' },
        audio: true,
        preferCurrentTab: false,
        selfBrowserSurface: 'exclude',
        systemAudio: 'include',
        windowAudio: 'system',
        surfaceSwitching: 'include',
        monitorTypeSurfaces: 'include',
      },
      {
        video: true,
        audio: true,
        preferCurrentTab: false,
        selfBrowserSurface: 'exclude',
        systemAudio: 'include',
        windowAudio: 'system',
        surfaceSwitching: 'include',
        monitorTypeSurfaces: 'include',
      },
      {
        video: true,
        audio: true,
        systemAudio: 'include',
      },
    ]
    : [
      {
        video: { displaySurface: 'browser' },
        audio: true,
        preferCurrentTab: false,
        selfBrowserSurface: 'exclude',
        systemAudio: 'exclude',
        surfaceSwitching: 'include',
        monitorTypeSurfaces: 'exclude',
      },
      {
        video: true,
        audio: true,
        preferCurrentTab: false,
        selfBrowserSurface: 'exclude',
        systemAudio: 'exclude',
        surfaceSwitching: 'include',
      },
      {
        video: true,
        audio: true,
      },
    ];

  let stream: MediaStream | null = null;
  let lastError: unknown;
  for (const constraints of attempts) {
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(constraints);
      break;
    } catch (error) {
      lastError = error;
      if (!isRetryableDisplayError(error)) throw error;
    }
  }
  if (!stream) {
    throw lastError instanceof Error
      ? lastError
      : new SourceError('DISPLAY_MEDIA_UNSUPPORTED', support.displayNote || DISPLAY_AUDIO_NOTE);
  }
  // Do not apply mic DSP constraints to display-audio tracks — that can renegotiate
  // loopback into silence on some Chromium builds. Leave the shared track as-is.
  return stream;
}

export async function listAudioInputs(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((device) => device.kind === 'audioinput');
}

async function reinforceMicNoiseConstraints(stream: MediaStream): Promise<MediaStream> {
  const track = stream.getAudioTracks()[0];
  if (!track?.applyConstraints) return stream;
  try {
    await track.applyConstraints({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
  } catch {
    // Browser may reject a second apply; keep the stream from getUserMedia.
  }
  return stream;
}

export async function getMicrophoneStream(deviceId?: string): Promise<MediaStream> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new SourceError('INSECURE_CONTEXT', INSECURE_MIC_MESSAGE);
  }
  // Mic-only DSP. Never apply these to getDisplayMedia tracks — that blanks Win Chrome loopback.
  const spoken: MediaTrackConstraints = {
    echoCancellation: { ideal: true },
    noiseSuppression: { ideal: true },
    autoGainControl: { ideal: true },
    channelCount: { ideal: 1 },
  };
  const attempts: MediaStreamConstraints[] = [];
  if (deviceId) attempts.push({ audio: { ...spoken, deviceId: { ideal: deviceId } } });
  attempts.push({ audio: spoken });
  attempts.push({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  attempts.push({ audio: true });
  let last: unknown;
  for (const constraints of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      return reinforceMicNoiseConstraints(stream);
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

export type RecordDisplayAudio = {
  stream: MediaStream;
  surface: 'system' | 'tab';
  fellBackToTab: boolean;
};

export type RecordDisplayPrefer = 'system' | 'tab';

/**
 * Always open the share picker on capable Chromium desktops (record-start auto-share).
 * Returns null when display audio APIs are unavailable. Throws SHARE_CANCELLED when the
 * user dismisses the picker so callers can fall back to mic with clear UX.
 */
export async function promptRecordDisplayAudio(
  prefer: RecordDisplayPrefer = 'system',
): Promise<RecordDisplayAudio | null> {
  const support = readMediaCapabilities();
  if (!support.tabAudio && !support.systemAudio) return null;

  const wantSystem = prefer === 'system' && support.systemAudio;
  const wantTab = support.tabAudio;
  try {
    if (wantSystem) {
      try {
        const display = await captureDisplay('system');
        await requireLiveDisplayAudio(display, 'system');
        lastDisplayCapture = { requested: 'system', surface: 'system', fellBackToTab: false };
        return { stream: display, surface: 'system', fellBackToTab: false };
      } catch (error) {
        if (!(error instanceof SourceError) || error.code !== 'NO_SYSTEM_AUDIO') throw error;
        // Monitor share without audio → offer tab next (still a picker).
      }
    }
    if (!wantTab) {
      throw new SourceError(
        'NO_SYSTEM_AUDIO',
        '시스템 오디오가 공유되지 않았습니다. 전체 화면 + ‘시스템 오디오 공유’를 켠 뒤 다시 시도하세요.',
      );
    }
    const tab = await captureDisplay('tab');
    await requireLiveDisplayAudio(tab, 'tab');
    lastDisplayCapture = {
      requested: wantSystem ? 'system' : 'tab',
      surface: 'tab',
      fellBackToTab: wantSystem,
    };
    return { stream: tab, surface: 'tab', fellBackToTab: wantSystem };
  } catch (error) {
    if (error instanceof SourceError && error.code === 'DISPLAY_MEDIA_UNSUPPORTED') return null;
    if (error instanceof SourceError && error.code === 'SHARE_CANCELLED') throw error;
    if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError')) {
      throw new SourceError(
        'SHARE_CANCELLED',
        '화면 공유를 취소했습니다. 마이크로만 녹음합니다.',
      );
    }
    throw error;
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
    const prompted = await promptRecordDisplayAudio(kind === 'tab' ? 'tab' : 'system');
    if (!prompted) {
      throw new SourceError('DISPLAY_MEDIA_UNSUPPORTED', readMediaCapabilities().displayNote || DISPLAY_AUDIO_NOTE);
    }
    return prompted.stream;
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
    if (error.name === 'NotAllowedError') {
      return '공유 또는 마이크 권한 요청이 취소되었거나 거부되었습니다. 공유 창에서 오디오 공유를 켠 뒤 다시 시도하세요.';
    }
    if (error.name === 'NotFoundError') return '사용할 마이크를 찾지 못했습니다.';
    if (error.name === 'NotReadableError') return '오디오 장치를 열 수 없습니다. 다른 앱이 사용 중일 수 있습니다.';
    if (error.name === 'AbortError') return '오디오 요청이 중단되었습니다.';
    if (error.name === 'SecurityError') return INSECURE_MIC_MESSAGE;
    if (error.name === 'OverconstrainedError') return '이 기기에서 요청한 오디오 설정을 지원하지 않습니다. 다시 시도하세요.';
  }
  if (error instanceof Error && error.message) return error.message;
  return '오디오 입력을 시작하지 못했습니다.';
}

export function resolveSourceKind(preferred: SourceKind, media: MediaCapabilities | null): SourceKind {
  if (!media) return preferred;
  if (preferred === 'dual') {
    if (media.systemAudio) return 'dual';
    if (media.tabAudio) return 'tab';
    return 'mic';
  }
  if (preferred === 'system') {
    if (media.systemAudio) return 'system';
    if (media.tabAudio) return 'tab';
    return 'mic';
  }
  if (preferred === 'tab') return media.tabAudio ? 'tab' : 'mic';
  return preferred;
}

export function sourceHelpText(kind: SourceKind, media: MediaCapabilities | null): string | null {
  const shareHint = media && !media.tabAudio && !media.systemAudio
    ? (media.displayNote || DISPLAY_AUDIO_NOTE)
    : '녹음 시작마다 화면·오디오 공유 창이 열립니다. 공유를 취소하면 마이크로만 녹음합니다.';
  if (kind === 'mic') {
    if (media && !media.tabAudio && !media.systemAudio) {
      return `${media.displayNote} 마이크는 브라우저 잡음 억제와 Scribe 배경음 필터를 켭니다.`;
    }
    return `${shareHint} 공유에 성공하면 마이크(나)와 재생음(상대)을 함께 듣습니다.`;
  }
  if (kind === 'tab') {
    if (media && !media.tabAudio) return media.displayNote;
    return `${shareHint} 소리가 나는 Chrome 탭 + ‘탭 오디오 공유’를 켜세요. 마이크(나)도 함께 연결됩니다.`;
  }
  if (kind === 'system') {
    if (media && !media.systemAudio && !media.tabAudio) return media.platformNote || media.displayNote;
    return `${shareHint} Windows Chrome/Edge는 ‘전체 화면’ + ‘시스템 오디오 공유’를 권장합니다. 마이크(나)도 함께 연결됩니다.`;
  }
  if (kind === 'dual') {
    if (media && !media.systemAudio && !media.tabAudio) return media.platformNote || media.displayNote;
    return `${shareHint} 공유(상대) 후 마이크(나)를 허용하면 따로 표시됩니다.`;
  }
  return null;
}
