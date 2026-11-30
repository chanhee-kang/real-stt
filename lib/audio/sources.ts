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
};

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
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new SourceError(
      'DISPLAY_MEDIA_UNSUPPORTED',
      '이 브라우저는 화면 공유 오디오를 지원하지 않습니다. Chrome 또는 Edge 데스크톱을 사용하세요.',
    );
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

export async function getSourceStream(
  kind: SourceKind,
  options: { deviceId?: string; video?: HTMLVideoElement | null } = {},
): Promise<MediaStream> {
  if (kind === 'dual') {
    throw new SourceError('DUAL_DIRECT', '마이크와 시스템 음성은 한 스트림으로 섞지 않습니다.');
  }

  if (kind === 'mic') {
    const audio: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    };
    if (options.deviceId) audio.deviceId = { exact: options.deviceId };
    return navigator.mediaDevices.getUserMedia({ audio });
  }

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
  await video.play();
  if (!video.captureStream) {
    throw new SourceError(
      'CAPTURE_STREAM_UNSUPPORTED',
      '이 브라우저는 파일 오디오 캡처를 지원하지 않습니다. Chrome 또는 Edge를 사용하세요.',
    );
  }
  const stream = video.captureStream();
  if (stream.getAudioTracks().length === 0) {
    throw new SourceError('NO_FILE_AUDIO', '파일에서 오디오 트랙을 찾지 못했습니다.');
  }
  return stream;
}

export function describeMediaError(error: unknown): string {
  if (error instanceof SourceError) return error.message;
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return '권한 요청이 취소되었거나 거부되었습니다.';
    if (error.name === 'NotFoundError') return '사용할 입력 장치를 찾지 못했습니다.';
    if (error.name === 'NotReadableError') return '입력 장치를 열 수 없습니다. 다른 앱이 사용 중일 수 있습니다.';
    if (error.name === 'AbortError') return '입력 요청이 중단되었습니다.';
  }
  if (error instanceof Error && error.message) return error.message;
  return '오디오 입력을 시작하지 못했습니다.';
}
