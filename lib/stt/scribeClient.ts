import {
  SAMPLE_RATE,
  SCRIBE_CONNECT_TIMEOUT_MS,
  SCRIBE_MAX_RECONNECT_ATTEMPTS,
} from '@/lib/types';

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
  'resource_exhausted',
  'unaccepted_terms',
  'unaccepted_terms_error',
  'invalid_request',
  'input_error',
]);

const CONNECT_FAIL_MESSAGE = '음성 인식 서버가 응답하지 않습니다. 네트워크와 ElevenLabs 상태를 확인한 뒤 다시 시도하세요.';
const RECONNECT_FAIL_MESSAGE = '음성 인식에 반복해서 연결하지 못했습니다. 잠시 후 다시 시도하세요.';

function scribeFailureMessage(messageType: string): string {
  if (messageType === 'quota_exceeded' || messageType === 'resource_exhausted') {
    return 'ElevenLabs 사용 한도에 도달했습니다. 계정 크레딧과 요금제를 확인하세요.';
  }
  if (messageType.includes('unaccepted')) return 'ElevenLabs 약관 동의가 필요합니다. 콘솔에서 약관을 확인하세요.';
  if (messageType === 'invalid_request') return '음성 인식 설정이 거절되었습니다. 녹음을 다시 시작하세요.';
  if (messageType === 'input_error') return '음성 형식이 올바르지 않습니다. 녹음을 다시 시작하세요.';
  return '음성 인식 연결에 실패했습니다.';
}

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

const IGNORED_EVENTS = new Set([
  'committed_transcript_entities',
  'redacted_transcript',
  'edited_transcript',
  'speaker_names',
]);

const COMMIT_EVENTS = new Set([
  'committed_transcript',
  'committed_transcript_with_timestamps',
  'final_transcript',
  'final_transcript_with_timestamps',
]);

export function buildScribeUrl(input: {
  token: string;
  modelId: string;
  languageCode?: string;
  keyterms: string[];
  vadSilenceThresholdSecs: number;
  filterBackgroundAudio: boolean;
  diarize: boolean;
  /** Laptop speaker / tab loopback — quieter and less mic-like; lower VAD threshold. */
  playbackAudio?: boolean;
  safe?: boolean;
}): string {
  const modelId = input.safe || input.modelId !== 'scribe_v2_realtime' ? 'scribe_v3_live' : 'scribe_v2_realtime';
  const liveModel = modelId === 'scribe_v3_live';
  const vadSeconds = Math.min(3, Math.max(0.3, input.vadSilenceThresholdSecs));
  const params = new URLSearchParams();
  params.set('model_id', modelId);
  params.set('token', input.token);
  params.set('audio_format', 'pcm_16000');
  // turn_prediction (v3 Live) commits when the speaker finishes; VAD silence is the backup.
  params.set('commit_strategy', input.safe || !liveModel ? 'vad' : 'turn_prediction');
  params.set('vad_silence_threshold_secs', String(vadSeconds));
  params.set('include_language_detection', 'true');
  params.set('include_timestamps', 'true');
  if (!input.safe) {
    // Mic + filter_background_audio: lower VAD threshold (Scribe defaults ~0.15 when filtering).
    // Playback/system stays moderately sensitive; never enable background filter on loopback.
    const vadThreshold = input.filterBackgroundAudio
      ? '0.2'
      : input.playbackAudio
        ? '0.25'
        : '0.35';
    params.set('vad_threshold', vadThreshold);
    params.set('min_speech_duration_ms', input.filterBackgroundAudio ? '120' : '100');
    params.set('min_silence_duration_ms', '100');
    params.set('keepalive_interval_ms', '5000');
    params.set('no_verbatim', 'true');
  }
  if (!input.safe && liveModel) {
    params.set('diarize', input.diarize ? 'true' : 'false');
    params.set('multilang_mode', 'false');
    // filter_background_audio is mic-only (and mutually exclusive with diarize).
    if (!input.diarize) params.set('filter_background_audio', input.filterBackgroundAudio ? 'true' : 'false');
  }
  if (input.languageCode && input.languageCode !== 'auto') {
    params.set('language_code', input.languageCode);
  }
  if (!input.safe) {
    for (const term of limitKeyterms(input.keyterms, liveModel ? 100 : 50)) params.append('keyterms', term);
  }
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
  recoverInvalidRequest?: () => boolean;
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
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let readyWaiter: { resolve: () => void; reject: (error: Error) => void } | null = null;
  let initialConnect = false;

  const clearTimer = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  };

  const clearConnectTimer = () => {
    if (!connectTimer) return;
    clearTimeout(connectTimer);
    connectTimer = null;
  };

  const failReadyWaiter = (message: string) => {
    const waiter = readyWaiter;
    readyWaiter = null;
    waiter?.reject(new Error(message));
  };

  const resolveReadyWaiter = () => {
    const waiter = readyWaiter;
    readyWaiter = null;
    waiter?.resolve();
  };

  const hardFail = (state: 'error' | 'needs-login' | 'suspended', message: string) => {
    stopped = true;
    afterClose = 'halt';
    clearTimer();
    clearConnectTimer();
    initialConnect = false;
    input.handlers.onState(state, message);
    failReadyWaiter(message);
    try {
      socket?.close();
    } catch {
      // ignore
    }
  };

  const schedule = (delayMs: number) => {
    if (stopped || timer) return;
    if (attempt >= SCRIBE_MAX_RECONNECT_ATTEMPTS) {
      hardFail('error', RECONNECT_FAIL_MESSAGE);
      return;
    }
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

  const armConnectTimeout = () => {
    clearConnectTimer();
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (stopped || ready) return;
      hardFail('error', CONNECT_FAIL_MESSAGE);
    }, SCRIBE_CONNECT_TIMEOUT_MS);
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
      initialConnect = false;
      clearConnectTimer();
      input.handlers.onState('open');
      input.handlers.onSessionStarted(payload.session_id ?? '');
      resolveReadyWaiter();
      return;
    }
    if (messageType === 'partial_transcript') {
      input.handlers.onPartial(payload.text ?? '', languageCode);
      return;
    }
    if (COMMIT_EVENTS.has(messageType)) {
      input.handlers.onCommitted(payload.text ?? '', languageCode, {
        segmentIndex: typeof payload.segment_index === 'number' ? payload.segment_index : undefined,
        timestamps: messageType.endsWith('_with_timestamps'),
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
      input.handlers.onWarning('음성 인식 경고가 있습니다. 녹음은 계속됩니다.');
      return;
    }
    if (languageCode) input.handlers.onLanguage(languageCode);
    if (messageType.includes('language')) return;
    if (!messageType || messageType === 'session_started' || IGNORED_EVENTS.has(messageType)) return;
    handleError(messageType, payload.error ?? payload.warning ?? messageType);
  };

  const handleError = (messageType: string, _message: string) => {
    if (messageType === 'auth_error') {
      afterClose = 'auth';
      input.handlers.onState('reconnecting', '음성 인식 인증에 실패했습니다. 다시 연결합니다.');
      return;
    }
    if (messageType === 'session_time_limit_exceeded') {
      afterClose = 'immediate';
      input.handlers.onState('reconnecting', '인식 세션 시간이 끝나 다시 연결합니다.');
      return;
    }
    if (messageType === 'chunk_size_exceeded') {
      input.handlers.onChunkTooLarge('음성 조각이 너무 큽니다.');
      afterClose = 'immediate';
      return;
    }
    if (messageType === 'insufficient_audio_activity') {
      input.handlers.onInsufficientAudio('입력 소리가 없습니다.');
      afterClose = 'backoff';
      return;
    }
    if (messageType === 'commit_throttled') {
      input.handlers.onWarning('문장 확정이 잠시 밀렸습니다. 인식은 계속됩니다.');
      return;
    }
    if (messageType === 'rate_limited' || messageType === 'queue_overflow') {
      afterClose = 'backoff';
      input.handlers.onState('reconnecting', 'ElevenLabs 요청이 몰렸습니다. 잠시 후 다시 연결합니다.');
      return;
    }
    if (messageType === 'error' || messageType === 'transcriber_error') {
      afterClose = 'backoff';
      input.handlers.onState('reconnecting', '음성 인식 중 오류가 나 다시 연결합니다.');
      return;
    }
    if (messageType === 'invalid_request' && input.recoverInvalidRequest?.()) {
      afterClose = 'immediate';
      input.handlers.onState('reconnecting', '음성 인식 설정을 기본값으로 낮춰 다시 연결합니다.');
      socket?.close();
      return;
    }
    if (NO_RETRY.has(messageType)) {
      hardFail(
        messageType === 'quota_exceeded' || messageType === 'resource_exhausted' || messageType.includes('unaccepted')
          ? 'suspended'
          : 'error',
        scribeFailureMessage(messageType),
      );
      return;
    }
    afterClose = 'backoff';
  };

  const open = (url: string) => {
    const current = ++generation;
    ready = false;
    clearConnectTimer();
    armConnectTimeout();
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
    let closed = false;
    next.onclose = () => {
      if (current !== generation || closed) return;
      closed = true;
      ready = false;
      socket = null;
      clearConnectTimer();
      if (!expectClose) input.handlers.onPartialLost();
      if (stopped || expectClose) {
        if (expectClose) input.handlers.onState('closed');
        if (initialConnect) failReadyWaiter(CONNECT_FAIL_MESSAGE);
        return;
      }
      const action = afterClose;
      afterClose = 'backoff';
      if (action === 'halt') {
        if (initialConnect) failReadyWaiter(CONNECT_FAIL_MESSAGE);
        return;
      }
      if (action === 'auth') {
        if (authRetries >= 1) {
          hardFail('needs-login', '인증에 실패했습니다. 다시 로그인해 주세요.');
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
        hardFail('needs-login', '로그인이 필요합니다.');
        return;
      }
      if (attempt >= SCRIBE_MAX_RECONNECT_ATTEMPTS) {
        hardFail('error', error instanceof Error ? error.message : RECONNECT_FAIL_MESSAGE);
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
      initialConnect = true;
      clearTimer();
      clearConnectTimer();
      input.handlers.onState('connecting');
      try {
        const url = await input.getSocketUrl();
        if (stopped) {
          throw new Error(CONNECT_FAIL_MESSAGE);
        }
        await new Promise<void>((resolve, reject) => {
          readyWaiter = { resolve, reject };
          open(url);
        });
      } catch (error) {
        stopped = true;
        clearConnectTimer();
        clearTimer();
        initialConnect = false;
        readyWaiter = null;
        if (error instanceof ScribeTokenError && error.status === 401) {
          input.handlers.onState('needs-login', '로그인이 필요합니다.');
          throw error;
        }
        const message = error instanceof Error && error.message
          ? error.message
          : '토큰 발급에 실패했습니다.';
        // hardFail may already have published error/needs-login/suspended.
        const alreadyTerminal = message === CONNECT_FAIL_MESSAGE
          || message === RECONNECT_FAIL_MESSAGE
          || message.includes('로그인이 필요합니다')
          || message.includes('인증에 실패');
        if (!alreadyTerminal) input.handlers.onState('error', message);
        throw error instanceof Error ? error : new Error(message);
      }
    },
    stop: () => {
      stopped = true;
      expectClose = true;
      ready = false;
      initialConnect = false;
      clearTimer();
      clearConnectTimer();
      generation += 1;
      failReadyWaiter(CONNECT_FAIL_MESSAGE);
      socket?.close();
      socket = null;
      input.handlers.onState('closed');
    },
  };
}
