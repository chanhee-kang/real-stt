import { SAMPLE_RATE } from '@/lib/types';

export type ScribeConnection =
  | 'idle'
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'suspended'
  | 'needs-login'
  | 'error'
  | 'closed';

export class ScribeTokenError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ScribeTokenError';
    this.status = status;
  }
}

export type ScribeHandlers = {
  onState: (state: ScribeConnection, detail?: string) => void;
  onSessionStarted: (sessionId: string) => void;
  onPartial: (text: string, languageCode?: string) => void;
  onCommitted: (text: string, languageCode: string | undefined, meta: CommitMeta) => void;
  onDiarized: (payload: DiarizedPayload) => void;
  onSpeakersMerged: (fromId: string, toId: string) => void;
  onLanguage: (languageCode: string) => void;
  onWarning: (message: string) => void;
  onInsufficientAudio: (message: string) => void;
  onChunkTooLarge: (message: string) => void;
  onPartialLost: () => void;
};

export type CommitMeta = {
  segmentIndex?: number;
  timestamps: boolean;
};

export type DiarizedWord = {
  text?: string;
  type?: string;
  speaker_id?: string | null;
};

export type DiarizedPayload = {
  segmentIndex: number;
  text: string;
  words: DiarizedWord[];
};

type Incoming = {
  message_type?: string;
  text?: string;
  error?: string;
  warning?: string;
  session_id?: string;
  language_code?: string | null;
  segment_index?: number | null;
  words?: DiarizedWord[] | null;
  from_speaker_id?: string;
  to_speaker_id?: string;
};

type AfterClose = 'backoff' | 'immediate' | 'auth' | 'halt';

const NO_RETRY = new Set([
  'quota_exceeded',
  'unaccepted_terms',
  'unaccepted_terms_error',
  'invalid_request',
  'input_error',
]);

export function limitKeyterms(terms: string[], maxTerms = 100): string[] {
  const limited: string[] = [];
  let used = 0;
  for (const term of terms) {
    const cleaned = term.trim();
    if (!cleaned) continue;
    const next = used + cleaned.length + (limited.length > 0 ? 1 : 0);
    if (limited.length >= maxTerms || next > 1000) break;
    limited.push(cleaned);
    used = next;
  }
  return limited;
}

export function buildScribeUrl(input: {
  token: string;
  modelId: string;
  languageCode?: string;
  keyterms: string[];
  vadSilenceThresholdSecs: number;
  filterBackgroundAudio: boolean;
  diarize: boolean;
}): string {
  const liveModel = input.modelId === 'scribe_v3_live';
  const params = new URLSearchParams();
  params.set('model_id', liveModel ? 'scribe_v3_live' : 'scribe_v2_realtime');
  params.set('token', input.token);
  params.set('audio_format', 'pcm_16000');
  params.set('commit_strategy', liveModel ? 'turn_prediction' : 'vad');
  params.set('vad_silence_threshold_secs', String(input.vadSilenceThresholdSecs));
  params.set('include_language_detection', 'true');
  params.set('include_timestamps', 'true');
  params.set('diarize', liveModel && input.diarize ? 'true' : 'false');
  if (liveModel) params.set('multilang_mode', 'false');
  params.set('keepalive_interval_ms', '5000');
  if (!liveModel || !input.diarize) {
    params.set('filter_background_audio', input.filterBackgroundAudio ? 'true' : 'false');
  }
  if (input.languageCode && input.languageCode !== 'auto') {
    params.set('language_code', input.languageCode);
  }
  for (const term of limitKeyterms(input.keyterms, liveModel ? 100 : 50)) params.append('keyterms', term);
  return `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params.toString()}`;
}

export type ScribeClient = {
  start: () => Promise<void>;
  stop: () => void;
  sendAudio: (audioBase64: string) => boolean;
  forceCommit: () => boolean;
  isReady: () => boolean;
};

export function createScribeClient(input: {
  getSocketUrl: () => Promise<string>;
  handlers: ScribeHandlers;
}): ScribeClient {
  let socket: WebSocket | null = null;
  let generation = 0;
  let ready = false;
  let stopped = false;
  let expectClose = false;
  let attempt = 0;
  let authRetries = 0;
  let afterClose: AfterClose = 'backoff';
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  };

  const schedule = (delayMs: number) => {
    if (stopped || timer) return;
    input.handlers.onState('reconnecting');
    timer = setTimeout(() => {
      timer = null;
      void reconnect();
    }, delayMs);
  };

  const nextDelay = () => {
    const delay = Math.min(30_000, 1000 * 2 ** attempt);
    attempt += 1;
    return delay;
  };

  const sendPacket = (audioBase64: string, commit: boolean) => {
    if (!ready || !socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({
      message_type: 'input_audio_chunk',
      audio_base_64: audioBase64,
      commit,
      sample_rate: SAMPLE_RATE,
    }));
    return true;
  };

  const handlePayload = (payload: Incoming) => {
    const messageType = payload.message_type ?? '';
    const languageCode = typeof payload.language_code === 'string' ? payload.language_code : undefined;

    if (messageType === 'session_started') {
      ready = true;
      attempt = 0;
      authRetries = 0;
      input.handlers.onState('open');
      input.handlers.onSessionStarted(payload.session_id ?? '');
      return;
    }
    if (messageType === 'partial_transcript') {
      input.handlers.onPartial(payload.text ?? '', languageCode);
      return;
    }
    if (messageType === 'committed_transcript' || messageType === 'committed_transcript_with_timestamps') {
      input.handlers.onCommitted(payload.text ?? '', languageCode, {
        segmentIndex: typeof payload.segment_index === 'number' ? payload.segment_index : undefined,
        timestamps: messageType === 'committed_transcript_with_timestamps',
      });
      return;
    }
    if (messageType === 'diarized_transcript') {
      input.handlers.onDiarized({
        segmentIndex: typeof payload.segment_index === 'number' ? payload.segment_index : 0,
        text: payload.text ?? '',
        words: payload.words ?? [],
      });
      return;
    }
    if (messageType === 'speakers_merged' && payload.from_speaker_id && payload.to_speaker_id) {
      input.handlers.onSpeakersMerged(payload.from_speaker_id, payload.to_speaker_id);
      return;
    }
    if (messageType === 'warning') {
      input.handlers.onWarning(payload.warning ?? payload.error ?? 'warning');
      return;
    }
    if (languageCode) input.handlers.onLanguage(languageCode);
    if (messageType.includes('language')) return;
    if (!messageType || messageType === 'session_started') return;
    handleError(messageType, payload.error ?? payload.warning ?? messageType);
  };

  const handleError = (messageType: string, message: string) => {
    if (messageType === 'auth_error') {
      afterClose = 'auth';
      input.handlers.onState('reconnecting', message);
      return;
    }
    if (messageType === 'session_time_limit_exceeded') {
      afterClose = 'immediate';
      return;
    }
    if (messageType === 'chunk_size_exceeded') {
      input.handlers.onChunkTooLarge(message);
      afterClose = 'immediate';
      return;
    }
    if (messageType === 'insufficient_audio_activity') {
      input.handlers.onInsufficientAudio(message || '입력 소리가 없습니다.');
      afterClose = 'backoff';
      return;
    }
    if (NO_RETRY.has(messageType)) {
      stopped = true;
      afterClose = 'halt';
      const suspended = messageType === 'quota_exceeded' || messageType.includes('unaccepted');
      input.handlers.onState(
        suspended ? 'suspended' : 'error',
        suspended ? '일시 중단' : message || '요청 파라미터가 올바르지 않습니다.',
      );
      return;
    }
    afterClose = 'backoff';
  };

  const open = (url: string) => {
    const current = ++generation;
    ready = false;
    const next = new WebSocket(url);
    socket = next;
    next.onmessage = (event) => {
      if (current !== generation) return;
      try {
        const payload = JSON.parse(String(event.data)) as Incoming;
        handlePayload(payload);
      } catch (error) {
        console.warn('scribe.parse', error);
      }
    };
    next.onerror = () => {
      // The close handler decides whether to reconnect.
    };
    next.onclose = () => {
      if (current !== generation) return;
      ready = false;
      socket = null;
      if (!expectClose) input.handlers.onPartialLost();
      if (stopped || expectClose) {
        if (expectClose) input.handlers.onState('closed');
        return;
      }
      const action = afterClose;
      afterClose = 'backoff';
      if (action === 'halt') return;
      if (action === 'auth') {
        if (authRetries >= 1) {
          stopped = true;
          input.handlers.onState('needs-login', '인증에 실패했습니다. 다시 로그인해 주세요.');
          return;
        }
        authRetries += 1;
        schedule(0);
        return;
      }
      if (action === 'immediate') {
        attempt = 0;
        schedule(0);
        return;
      }
      schedule(nextDelay());
    };
  };

  async function reconnect() {
    if (stopped) return;
    try {
      const url = await input.getSocketUrl();
      if (stopped) return;
      open(url);
    } catch (error) {
      if (stopped) return;
      if (error instanceof ScribeTokenError && error.status === 401) {
        stopped = true;
        input.handlers.onState('needs-login', '로그인이 필요합니다.');
        return;
      }
      const message = error instanceof Error ? error.message : '다시 연결하지 못했습니다.';
      input.handlers.onState('reconnecting', message);
      schedule(nextDelay());
    }
  }

  return {
    isReady: () => ready,
    sendAudio: (audioBase64) => sendPacket(audioBase64, false),
    forceCommit: () => sendPacket('', true),
    start: async () => {
      stopped = false;
      expectClose = false;
      attempt = 0;
      authRetries = 0;
      afterClose = 'backoff';
      input.handlers.onState('connecting');
      try {
        const url = await input.getSocketUrl();
        if (stopped) return;
        open(url);
      } catch (error) {
        stopped = true;
        if (error instanceof ScribeTokenError && error.status === 401) {
          input.handlers.onState('needs-login', '로그인이 필요합니다.');
          return;
        }
        const message = error instanceof Error ? error.message : '토큰 발급에 실패했습니다.';
        input.handlers.onState('error', message);
      }
    },
    stop: () => {
      stopped = true;
      expectClose = true;
      ready = false;
      clearTimer();
      generation += 1;
      socket?.close();
      socket = null;
      input.handlers.onState('closed');
    },
  };
}
