import { primeAudioContext } from '@/lib/audio/capture';
import { SAMPLE_RATE } from '@/lib/types';
import type { ScribeClient, ScribeHandlers } from '@/lib/stt/scribeClient';

type VoiceHandlers = Pick<ScribeHandlers, 'onState' | 'onSessionStarted' | 'onPartial'> & {
  onFinal: (text: string, languageCode?: string) => void;
  onTranslation: (text: string) => void;
};

type Incoming = {
  message_type?: string;
  text?: string;
  error?: string;
  data?: string;
  sample_rate?: number;
  language_code?: string | null;
  status?: string;
};

const BRIDGE_FAILURE = '음성 번역 창에 연결하지 못했습니다. 이 서버가 웹소켓 중계를 실행 중인지 확인하세요. Vercel 서버리스는 이 연결을 유지하지 못하고, ElevenLabs 실시간 음성 번역은 Enterprise 워크스페이스만 지원합니다.';

function bridgeUrl(sourceLanguage: string, targetLanguage: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams();
  params.set('target_language', targetLanguage);
  if (sourceLanguage && sourceLanguage !== 'auto') params.set('source_language', sourceLanguage);
  return `${protocol}//${window.location.host}/api/voice-bridge?${params.toString()}`;
}

const playback: { context: AudioContext | null; nextAt: number } = { context: null, nextAt: 0 };

function playPcm16(base64: string, sampleRate: number): void {
  primeAudioContext();
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(Math.floor(bytes.byteLength / 2));
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = view.getInt16(index * 2, true) / 32768;
  }
  if (samples.length === 0) return;
  const Ctor = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  const context = playback.context ?? new Ctor();
  playback.context = context;
  if (context.state === 'suspended') void context.resume().catch(() => undefined);
  const buffer = context.createBuffer(1, samples.length, sampleRate || SAMPLE_RATE);
  buffer.copyToChannel(samples, 0);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  const startAt = Math.max(context.currentTime + 0.02, playback.nextAt);
  source.start(startAt);
  playback.nextAt = startAt + buffer.duration;
}

export function createVoiceClient(input: {
  sourceLanguage: string;
  targetLanguage: string;
  handlers: VoiceHandlers;
}): ScribeClient {
  let socket: WebSocket | null = null;
  let ready = false;
  let stopped = false;

  const sendPacket = (audioBase64: string) => {
    if (!ready || !socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({
      message_type: 'input_audio_chunk',
      audio_base_64: audioBase64,
    }));
    return true;
  };

  const handlePayload = (payload: Incoming) => {
    const messageType = payload.message_type ?? '';
    const languageCode = typeof payload.language_code === 'string' ? payload.language_code : undefined;
    if (messageType === 'session_started' || (messageType === 'status' && payload.status === 'started')) {
      if (!ready) {
        ready = true;
        input.handlers.onState('open');
        input.handlers.onSessionStarted(messageType);
      }
      return;
    }
    if (messageType === 'partial_transcript') {
      input.handlers.onPartial(payload.text ?? '', languageCode);
      return;
    }
    if (messageType === 'final_transcript') {
      input.handlers.onFinal(payload.text ?? '', languageCode);
      return;
    }
    if (messageType === 'translation') {
      if (payload.text?.trim()) input.handlers.onTranslation(payload.text);
      return;
    }
    if (messageType === 'audio' && payload.data) {
      try {
        playPcm16(payload.data, payload.sample_rate || SAMPLE_RATE);
      } catch (error) {
        console.warn('voice.play', error);
      }
      return;
    }
    if (messageType === 'translation_error' || messageType === 'audio_output_error' || messageType === 'transcriber_error') {
      input.handlers.onState('error', payload.error || '이 구간의 음성 번역에 실패했습니다.');
      return;
    }
    if (messageType === 'quota_exceeded' || messageType === 'payment_issue' || messageType === 'rate_limited') {
      stopped = true;
      input.handlers.onState('suspended', 'ElevenLabs 사용 한도 또는 결제 상태로 음성 번역이 멈췄습니다.');
      return;
    }
    if (messageType === 'auth_error' || messageType === 'unaccepted_terms' || messageType === 'error' || messageType === 'input_error') {
      stopped = true;
      const enterprise = /enterprise|not enabled|forbidden|permission/i.test(payload.error ?? '');
      input.handlers.onState('error', enterprise
        ? '실시간 음성 번역은 ElevenLabs Enterprise 워크스페이스에서만 열립니다.'
        : payload.error || '실시간 음성 번역을 시작하지 못했습니다.');
    }
  };

  return {
    isReady: () => ready,
    sendAudio: (audioBase64) => sendPacket(audioBase64),
    forceCommit: () => false,
    start: async () => {
      stopped = false;
      ready = false;
      playback.nextAt = 0;
      input.handlers.onState('connecting');
      const socketUrl = bridgeUrl(input.sourceLanguage, input.targetLanguage);
      await new Promise<void>((resolve) => {
        const next = new WebSocket(socketUrl);
        socket = next;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolve();
        };
        const timer = window.setTimeout(() => {
          if (!ready && !stopped) input.handlers.onState('error', BRIDGE_FAILURE);
          next.close();
          finish();
        }, 8000);
        next.onmessage = (event) => {
          try {
            const payload = JSON.parse(String(event.data)) as Incoming;
            const wasReady = ready;
            handlePayload(payload);
            if (!wasReady && (ready || stopped)) finish();
          } catch (error) {
            console.warn('voice.parse', error);
          }
        };
        next.onerror = () => {
          if (!ready && !stopped) input.handlers.onState('error', BRIDGE_FAILURE);
        };
        next.onclose = () => {
          const wasReady = ready;
          ready = false;
          if (!stopped && !settled) input.handlers.onState('error', wasReady ? '음성 번역 연결이 끊겼습니다.' : BRIDGE_FAILURE);
          finish();
        };
      });
    },
    stop: () => {
      stopped = true;
      ready = false;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ message_type: 'end_of_stream' }));
        socket.close();
      }
      socket = null;
      input.handlers.onState('closed');
    },
  };
}
