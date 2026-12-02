'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { ensureAudioContextRunning, parkAudioContext, primeAudioContext, startCapture, type CaptureHandle } from '@/lib/audio/capture';
import { createRingBuffer, type RingBuffer } from '@/lib/audio/ringBuffer';
import {
  consumeDisplayCaptureInfo,
  describeMediaError,
  getMicrophoneStream,
  getSourceStream,
  promptRecordDisplayAudio,
  readMediaCapabilities,
  SourceError,
} from '@/lib/audio/sources';
import type { LatencySample } from '@/lib/metrics/stats';
import { cleanTranslation } from '@/lib/translate/clean';
import { createTranslateQueue, type TranslateQueue } from '@/lib/translate/queue';
import { majoritySpeaker, speakerLabel, speakerRuns } from '@/lib/stt/speakers';
import { buildScribeUrl, createScribeClient, ScribeTokenError, type DiarizedPayload, type ScribeClient, type ScribeConnection } from '@/lib/stt/scribeClient';
import { selectPartial, selectPartials, useSegmentStore } from '@/lib/store/segments';
import type { CaptureKind, GlossaryItem, GuideKind, LiveSettings, Segment } from '@/lib/types';
import { splitCaptionText } from '@/lib/stt/splitCaption';
import {
  CONTEXT_PAIRS,
  MAX_PARTIAL_CHARS,
  MIN_CHUNK_MS,
  PARTIAL_FORCE_COMMIT_MS,
  RING_BUFFER_MS,
  SAMPLE_RATE,
  SCRIBE_TOKEN_TIMEOUT_MS,
} from '@/lib/types';

type Phase = 'idle' | 'starting' | 'live' | 'stopping';

type LiveSessionOptions = {
  elevenlabsConfigured: boolean;
  anthropicConfigured: boolean;
  configReady: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  settingsRef: RefObject<LiveSettings>;
  signedInRef: RefObject<boolean>;
  signedIn: boolean;
  onQualityChange: (quality: boolean) => void;
  onChunkMsChange: (chunkMs: number) => void;
};

const SESSION_KEY = 'lt.sessionId';

type FileBinding = {
  video: HTMLVideoElement;
  onPause: () => void;
  onPlay: () => void;
  onSeeking: () => void;
  onSeeked: () => void;
  onTime: () => void;
  onRate: () => void;
};

type LaneRole = 'single' | 'self' | 'other';

type SpeechClock = {
  onsetAt: number | null;
  wasSpeech: boolean;
  partialMs: number | undefined;
  lastPartialAt: number | null;
  latencyCaptured: boolean;
};

type PendingCommit = {
  lane: LaneRole;
  text: string;
  lang?: string;
  timer: number;
  segmentId?: number;
};

type Lane = {
  role: LaneRole;
  sourceKind: CaptureKind;
  fixedSpeaker: string | null;
  diarize: boolean;
  scribe: ScribeClient | null;
  capture: CaptureHandle | null;
  stream: MediaStream | null;
  ring: RingBuffer;
  connection: ScribeConnection;
  level: number;
  commitPending: boolean;
  nextIndex: number;
};

const SPEECH_RMS = 0.02;
const FORCE_COMMIT_FALLBACK_MS = 800;

function freshSpeech(): SpeechClock {
  return { onsetAt: null, wasSpeech: false, partialMs: undefined, lastPartialAt: null, latencyCaptured: false };
}

export function useLiveSession(options: LiveSessionOptions) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [connection, setConnection] = useState<ScribeConnection>('idle');
  const [connectionDetail, setConnectionDetail] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [levelAlert, setLevelAlert] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [guide, setGuide] = useState<GuideKind | null>(null);
  const [samples, setSamples] = useState<LatencySample[]>([]);
  const [sessionStartedAt, setSessionStartedAt] = useState<number | null>(null);
  const [noteId, setNoteId] = useState<string | null>(null);
  const [recordedSeconds, setRecordedSeconds] = useState(0);
  const router = useRouter();

  const phaseRef = useRef<Phase>('idle');
  const lanesRef = useRef<Lane[]>([]);
  const pendingRef = useRef(new Map<string, PendingCommit>());
  const recentCommitRef = useRef(new Map<string, { text: string; at: number }>());
  const partialStableRef = useRef(new Map<string, { text: string; at: number }>());
  const speechRef = useRef(new Map<string, SpeechClock>());
  const sessionIdRef = useRef<string | null>(null);
  const noteEpochRef = useRef(0);
  const localOnlyRef = useRef(false);
  const endedRef = useRef(true);
  const restoredRef = useRef(false);
  const pausedRef = useRef(false);
  const stoppingRef = useRef(false);
  const activeRef = useRef(false);
  const keytermsRef = useRef<string[]>([]);
  const detectedLangRef = useRef<string | undefined>(undefined);
  const mediaTimeRef = useRef<number | undefined>(undefined);
  const seekingRef = useRef(false);
  const chunkOverrideRef = useRef<number | null>(null);
  const qualityOverrideRef = useRef<boolean | null>(null);
  const levelAlertRef = useRef(false);
  const connectionRef = useRef<ScribeConnection>('idle');
  const connectionDetailRef = useRef<string | null>(null);
  const warnedSaveRef = useRef(false);
  const fileBindingRef = useRef<FileBinding | null>(null);
  const timersRef = useRef<number[]>([]);
  const queueRef = useRef<TranslateQueue | null>(null);
  const draftsRef = useRef(new Map<number, LatencySample>());
  const audioClockRef = useRef({ accumulatedMs: 0, runningSince: null as number | null });
  const stopRef = useRef<() => Promise<void>>(async () => {});

  const chunkMs = () => chunkOverrideRef.current ?? options.settingsRef.current.chunkMs;
  const qualityOn = () => qualityOverrideRef.current ?? options.settingsRef.current.quality;

  const speech = (role: string) => {
    const existing = speechRef.current.get(role);
    if (existing) return existing;
    const created = freshSpeech();
    speechRef.current.set(role, created);
    return created;
  };

  const publish = (sample: LatencySample) => {
    setSamples((current) => {
      const index = current.findIndex((item) => item.segmentId === sample.segmentId);
      if (index === -1) return [...current, sample].slice(-300);
      const next = current.slice();
      next[index] = { ...next[index], ...sample };
      return next;
    });
    const sessionId = sessionIdRef.current;
    if (!sessionId) return;
    void fetch('/api/metrics', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...sample, sessionId }),
    }).catch(() => undefined);
  };

  const queue = () => {
    if (queueRef.current) return queueRef.current;
    queueRef.current = createTranslateQueue({
      getSessionId: () => sessionIdRef.current,
      getTargetLang: () => options.settingsRef.current.targetLang,
      getStyle: () => options.settingsRef.current.style,
      isQuality: () => qualityOn(),
      setQuality: (value) => {
        qualityOverrideRef.current = value;
        options.onQualityChange(value);
      },
      onQualityDowngrade: () => {
        setNotice('번역 대기열이 5건을 넘어 품질 모드를 끄고 빠른 모델로 바꿨습니다.');
      },
      getContext: (segmentId) => useSegmentStore.getState().segments
        .filter((segment) => segment.id < segmentId && segment.status !== 'partial')
        .slice(-CONTEXT_PAIRS)
        .map((segment) => ({
          source: segment.sourceText,
          translation: segment.status === 'done' && segment.translatedText ? segment.translatedText : undefined,
        })),
      onDelta: (segmentId, delta) => useSegmentStore.getState().appendTranslation(segmentId, delta),
      onReplace: (segmentId, text) => useSegmentStore.getState().replaceTranslation(segmentId, text),
      onNotice: (message) => setNotice(message),
      onFirstToken: (segmentId, at) => {
        useSegmentStore.getState().patch(segmentId, { firstTokenAt: at });
        const draft = draftsRef.current.get(segmentId);
        if (!draft?.committedAt) return;
        const translateTtftMs = at - draft.committedAt;
        publish({
          ...draft,
          firstTokenAt: at,
          translateTtftMs,
          totalMs: (draft.commitLagMs ?? 0) + translateTtftMs,
        });
      },
      onDone: (segmentId, text) => useSegmentStore.getState().setTranslation(segmentId, text),
      onFailed: (segmentId, info) => {
        useSegmentStore.getState().markFailed(segmentId, info.message);
        setNotice(info.message);
      },
    });
    return queueRef.current;
  };

  const publishConnection = () => {
    const states = lanesRef.current.map((lane) => lane.connection);
    if (states.length === 0) return;
    const next: ScribeConnection = states.includes('suspended')
      ? 'suspended'
      : states.includes('needs-login')
        ? 'needs-login'
        : states.includes('error')
          ? 'error'
          : states.includes('reconnecting')
            ? 'reconnecting'
            : states.every((state) => state === 'open')
              ? 'open'
              : states.includes('connecting') || states.includes('open')
                ? 'connecting'
                : states.every((state) => state === 'closed')
                  ? 'closed'
                  : 'connecting';
    connectionRef.current = next;
    setConnection(next);
    if (next === 'open') setConnectionDetail(null);
  };

  const publishLevel = () => {
    const loudest = lanesRef.current.reduce((max, lane) => Math.max(max, lane.level), 0);
    setLevel(loudest);
  };

  const rememberCommit = (segment: Segment, role: string) => {
    const clock = speech(role);
    const sample: LatencySample = {
      segmentId: segment.id,
      chunkMs: chunkMs(),
      partialMs: clock.partialMs,
      commitLagMs: clock.lastPartialAt ? Date.now() - clock.lastPartialAt : undefined,
      committedAt: segment.committedAt,
    };
    draftsRef.current.set(segment.id, sample);
    publish(sample);
    clock.partialMs = undefined;
    clock.lastPartialAt = null;
    clock.latencyCaptured = false;
    clock.onsetAt = null;
    clock.wasSpeech = false;
  };

  const acceptCommit = (input: {
    lane: LaneRole;
    sourceKind: CaptureKind;
    text: string;
    lang?: string;
    speaker?: string;
    speakerId?: string;
    usePartial: boolean;
    afterId?: number;
  }): Segment | null => {
    const settings = options.settingsRef.current;
    const pieces = splitCaptionText(input.text);
    if (pieces.length === 0) return null;
    let afterId = input.afterId;
    let first: Segment | null = null;
    const at = Date.now();
    for (let index = 0; index < pieces.length; index += 1) {
      const piece = pieces[index];
      const partial = selectPartial(useSegmentStore.getState().segments, input.lane);
      const lang = input.lang || partial?.lang || (settings.sourceLang !== 'auto' ? settings.sourceLang : detectedLangRef.current);
      const segment = useSegmentStore.getState().commitText({
        sourceId: input.sourceKind,
        lane: input.lane,
        text: piece,
        lang,
        speaker: input.speaker,
        speakerId: input.speakerId,
        usePartial: input.usePartial && index === 0,
        afterId: index === 0 ? input.afterId : afterId,
        mediaTime: partial?.mediaTime ?? (input.sourceKind === 'file' ? mediaTimeRef.current : undefined),
        at,
      });
      if (!segment) continue;
      rememberCommit(segment, input.lane);
      useSegmentStore.getState().patch(segment.id, { status: 'translating' });
      queue().enqueue({
        segmentId: segment.id,
        text: segment.sourceText,
        sourceLang: segment.lang,
      });
      afterId = segment.id;
      if (!first) first = segment;
    }
    return first;
  };

  const clearPending = (key?: string) => {
    if (!key) {
      for (const item of pendingRef.current.values()) window.clearTimeout(item.timer);
      pendingRef.current.clear();
      return;
    }
    const item = pendingRef.current.get(key);
    if (!item) return;
    window.clearTimeout(item.timer);
    pendingRef.current.delete(key);
  };

  const commitRuns = (lane: Lane, text: string, lang: string | undefined, words: DiarizedPayload['words'], segmentId?: number) => {
    const runs = speakerRuns(words.map((word) => ({
      text: word.text ?? '',
      type: word.type,
      speakerId: word.speaker_id,
    })));
    const usable = runs.filter((run) => run.text.trim().length > 2);
    const speakerId = majoritySpeaker(usable.length > 0 ? usable : runs);
    if (segmentId != null) {
      useSegmentStore.getState().patch(segmentId, {
        speaker: lane.fixedSpeaker ?? speakerLabel(speakerId),
        speakerId,
      });
      return;
    }
    const previous = [...useSegmentStore.getState().segments].reverse().find((segment) => (
      segment.status !== 'partial'
      && (segment.lane ?? 'single') === lane.role
      && segment.sourceText.trim() === text.trim()
    ));
    if (previous && Date.now() - (previous.committedAt ?? 0) < 10_000) {
      useSegmentStore.getState().patch(previous.id, {
        speaker: lane.fixedSpeaker ?? speakerLabel(speakerId),
        speakerId,
      });
      return;
    }
    const pieces = usable.length > 0 ? usable : [{ text, speakerId: undefined as string | undefined }];
    let afterId: number | undefined;
    pieces.forEach((piece, index) => {
      const created = acceptCommit({
        lane: lane.role,
        sourceKind: lane.sourceKind,
        text: piece.text || text,
        lang,
        speaker: lane.fixedSpeaker ?? speakerLabel(piece.speakerId),
        speakerId: piece.speakerId,
        usePartial: index === 0,
        afterId,
      });
      if (created) afterId = created.id;
    });
  };

  const armPending = (lane: Lane, segmentIndex: number, text: string, lang?: string) => {
    const key = `${lane.role}:${segmentIndex}`;
    const existing = pendingRef.current.get(key);
    if (existing) window.clearTimeout(existing.timer);
    const normalized = text.trim();
    const recent = recentCommitRef.current.get(lane.role);
    if (recent && recent.text === normalized && Date.now() - recent.at < 2500) {
      pendingRef.current.set(key, {
        lane: lane.role,
        text,
        lang: lang ?? existing?.lang,
        timer: 0,
        segmentId: existing?.segmentId,
      });
      return;
    }
    let segmentId = existing?.segmentId;
    if (segmentId == null) {
      const created = acceptCommit({
        lane: lane.role,
        sourceKind: lane.sourceKind,
        text,
        lang: lang ?? existing?.lang,
        speaker: lane.fixedSpeaker ?? undefined,
        usePartial: true,
      });
      segmentId = created?.id;
      if (created) recentCommitRef.current.set(lane.role, { text: normalized, at: Date.now() });
    } else if (normalized && existing && existing.text.trim() !== normalized) {
      useSegmentStore.getState().patch(segmentId, {
        sourceText: normalized,
        lang: lang ?? existing.lang,
      });
    }
    pendingRef.current.set(key, {
      lane: lane.role,
      text,
      lang: lang ?? existing?.lang,
      timer: 0,
      segmentId,
    });
  };

  const requestForceCommit = (role?: LaneRole) => {
    const lanes = role ? lanesRef.current.filter((lane) => lane.role === role) : lanesRef.current;
    for (const lane of lanes) {
      if (lane.commitPending) continue;
      const partial = selectPartial(useSegmentStore.getState().segments, lane.role);
      const ready = lane.scribe?.isReady() ?? false;
      lane.scribe?.forceCommit();
      if (!partial || partial.sourceText.trim().length <= 2) continue;
      lane.commitPending = true;
      const id = partial.id;
      window.setTimeout(() => {
        lane.commitPending = false;
        const still = selectPartial(useSegmentStore.getState().segments, lane.role);
        if (still?.id !== id) return;
        acceptCommit({
          lane: lane.role,
          sourceKind: lane.sourceKind,
          text: still.sourceText,
          lang: still.lang,
          speaker: lane.fixedSpeaker ?? undefined,
          usePartial: true,
        });
      }, ready ? FORCE_COMMIT_FALLBACK_MS : 0);
    }
  };

  const flushRing = (lane: Lane) => {
    const scribe = lane.scribe;
    if (!scribe?.isReady()) return;
    const items = lane.ring.drain();
    const rest: typeof items = [];
    let blocked = false;
    for (const item of items) {
      if (blocked || !scribe.sendAudio(item.audioBase64)) {
        blocked = true;
        rest.push(item);
      }
    }
    for (const item of rest) lane.ring.push(item);
  };

  const releaseFileBinding = () => {
    const binding = fileBindingRef.current;
    if (!binding) return;
    binding.video.removeEventListener('pause', binding.onPause);
    binding.video.removeEventListener('play', binding.onPlay);
    binding.video.removeEventListener('seeking', binding.onSeeking);
    binding.video.removeEventListener('seeked', binding.onSeeked);
    binding.video.removeEventListener('timeupdate', binding.onTime);
    binding.video.removeEventListener('ratechange', binding.onRate);
    fileBindingRef.current = null;
  };

  const clearTimers = () => {
    for (const timer of timersRef.current) window.clearInterval(timer);
    timersRef.current = [];
  };

  const markRunning = () => {
    if (audioClockRef.current.runningSince == null) audioClockRef.current.runningSince = Date.now();
  };

  const markPaused = () => {
    const clock = audioClockRef.current;
    if (clock.runningSince == null) return;
    clock.accumulatedMs += Date.now() - clock.runningSince;
    clock.runningSince = null;
  };

  const audioSeconds = () => {
    const clock = audioClockRef.current;
    const extra = clock.runningSince == null ? 0 : Date.now() - clock.runningSince;
    return (clock.accumulatedMs + extra) / 1000;
  };

  const checkpointBody = () => {
    const segments = useSegmentStore.getState().segments.filter((segment) => segment.status !== 'partial');
    return segments.length === 0 ? null : JSON.stringify(segments);
  };

  const persistSegments = async () => {
    if (localOnlyRef.current) return;
    const sessionId = sessionIdRef.current;
    const body = checkpointBody();
    if (!sessionId || !body) return;
    const response = await fetch(`/api/sessions/${sessionId}/segments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      keepalive: true,
    });
    if (!response.ok && !warnedSaveRef.current) {
      warnedSaveRef.current = true;
      setNotice('대본 저장에 실패했습니다. 화면의 대본은 유지됩니다.');
    }
  };

  const rememberSession = (sessionId: string, ended: boolean) => {
    sessionIdRef.current = sessionId;
    endedRef.current = ended;
    localStorage.setItem(SESSION_KEY, sessionId);
    setNoteId(sessionId);
  };

  const releaseLanes = () => {
    clearPending();
    for (const lane of lanesRef.current) {
      lane.scribe?.stop();
      void lane.capture?.stop();
      lane.stream?.getTracks().forEach((track) => track.stop());
    }
    lanesRef.current = [];
  };

  const stop = async () => {
    if (!activeRef.current || stoppingRef.current) return;
    stoppingRef.current = true;
    setPhase('stopping');
    phaseRef.current = 'stopping';
    clearTimers();
    for (const partial of selectPartials(useSegmentStore.getState().segments)) {
      const lane = lanesRef.current.find((item) => item.role === partial.lane) ?? lanesRef.current[0];
      if (!lane || partial.sourceText.trim().length <= 2) continue;
      acceptCommit({
        lane: lane.role,
        sourceKind: lane.sourceKind,
        text: partial.sourceText,
        lang: partial.lang,
        speaker: lane.fixedSpeaker ?? partial.speaker,
        speakerId: partial.speakerId,
        usePartial: true,
      });
    }
    for (const lane of lanesRef.current) lane.scribe?.forceCommit();
    queue().cancelAll();
    for (const segment of useSegmentStore.getState().segments) {
      if (segment.status !== 'translating' && segment.status !== 'committed') continue;
      if (segment.translatedText.trim()) {
        useSegmentStore.getState().setTranslation(segment.id, cleanTranslation(segment.translatedText, segment.sourceText));
      } else {
        useSegmentStore.getState().markFailed(segment.id, '번역이 중단되었습니다.');
      }
    }
    releaseFileBinding();
    pausedRef.current = false;
    releaseLanes();
    markPaused();
    setRecordedSeconds(audioSeconds());
    const sessionId = sessionIdRef.current;
    try {
      await persistSegments();
      endedRef.current = true;
      if (sessionId && !localOnlyRef.current) {
        await fetch(`/api/sessions/${sessionId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endedAt: new Date().toISOString(), audioSeconds: audioSeconds() }),
          keepalive: true,
        });
      }
    } catch (stopError) {
      console.warn('session.end', stopError);
    }
    activeRef.current = false;
    stoppingRef.current = false;
    setPhase('idle');
    phaseRef.current = 'idle';
    setLevel(0);
  };

  const persistRef = useRef(persistSegments);
  const releaseLiveRef = useRef<() => void>(() => {});

  useEffect(() => {
    stopRef.current = stop;
    persistRef.current = persistSegments;
    releaseLiveRef.current = () => {
      if (!activeRef.current) return;
      void persistRef.current();
      for (const item of pendingRef.current.values()) window.clearTimeout(item.timer);
      pendingRef.current.clear();
      for (const lane of lanesRef.current) {
        lane.scribe?.stop();
        void lane.capture?.stop();
        lane.stream?.getTracks().forEach((track) => track.stop());
      }
      lanesRef.current = [];
      activeRef.current = false;
    };
  });

  useEffect(() => {
    const onHide = () => { void persistRef.current(); };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      releaseLiveRef.current();
    };
  }, []);

  useEffect(() => {
    if (!options.signedIn || restoredRef.current) return;
    restoredRef.current = true;
    const sessionId = localStorage.getItem(SESSION_KEY);
    if (!sessionId) return;
    const epoch = noteEpochRef.current;
    const restore = async () => {
      const [sessionResponse, segmentResponse] = await Promise.all([
        fetch(`/api/sessions/${sessionId}`, { cache: 'no-store' }),
        fetch(`/api/sessions/${sessionId}/segments`, { cache: 'no-store' }),
      ]);
      if (epoch !== noteEpochRef.current || activeRef.current) return;
      if (!sessionResponse.ok || !segmentResponse.ok) return;
      const session = await sessionResponse.json() as {
        startedAt: string;
        endedAt: string | null;
        audioSeconds: number | null;
      };
      const body = await segmentResponse.json() as { segments?: Segment[] };
      if (epoch !== noteEpochRef.current || activeRef.current) return;
      const segments = (body.segments ?? []).filter((segment) => segment.status !== 'partial');
      rememberSession(sessionId, Boolean(session.endedAt));
      useSegmentStore.getState().hydrate(segments);
      setSessionStartedAt(new Date(session.startedAt).getTime());
      const seconds = typeof session.audioSeconds === 'number' ? session.audioSeconds : 0;
      setRecordedSeconds(seconds);
      audioClockRef.current = { accumulatedMs: seconds * 1000, runningSince: null };
      if (!session.endedAt) {
        setConnection('closed');
        setNotice('새로고침으로 실시간 연결이 끊겼습니다. 대본은 이 세션에 남아 있습니다. 시작을 누르면 새 녹음으로 초기화됩니다.');
      }
    };
    void restore();
  }, [options.signedIn]);

  const bindLane = (lane: Lane) => {
    let safeSocket = false;
    const scribe = createScribeClient({
      recoverInvalidRequest: () => {
        if (safeSocket) return false;
        safeSocket = true;
        lane.diarize = false;
        setNotice('음성 인식 설정이 거절되어 Scribe v3 Live 기본 설정으로 다시 연결합니다.');
        return true;
      },
      getSocketUrl: async () => {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), SCRIBE_TOKEN_TIMEOUT_MS);
        let response: Response;
        try {
          response = await fetch('/api/stt-token', { method: 'POST', signal: controller.signal });
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') {
            throw new ScribeTokenError(
              'ElevenLabs 토큰 발급이 시간 초과되었습니다. 네트워크와 ELEVENLABS_API_KEY를 확인하세요.',
              504,
            );
          }
          throw error;
        } finally {
          window.clearTimeout(timer);
        }
        const payload = await response.json().catch(() => ({})) as { token?: string; modelId?: string; message?: string };
        if (!response.ok || !payload.token) {
          throw new ScribeTokenError(payload.message || 'ElevenLabs 토큰 발급에 실패했습니다.', response.status);
        }
        const current = options.settingsRef.current;
        const selected = current.sttModel === 'scribe_v2_realtime' ? 'scribe_v2_realtime' : 'scribe_v3_live';
        return buildScribeUrl({
          token: payload.token,
          modelId: safeSocket ? 'scribe_v3_live' : selected,
          languageCode: current.sourceLang,
          keyterms: keytermsRef.current,
          vadSilenceThresholdSecs: current.vadSeconds,
          diarize: lane.diarize,
          // Mic-only: browser NS + Scribe background filter. Never on system/tab (blanks / drops speech).
          filterBackgroundAudio: !lane.diarize && lane.sourceKind === 'mic',
          playbackAudio: lane.sourceKind === 'system' || lane.sourceKind === 'tab',
          safe: safeSocket,
        });
      },
      handlers: {
        onState: (state, detail) => {
          lane.connection = state;
          publishConnection();
          if (detail) {
            connectionDetailRef.current = detail;
            setConnectionDetail(detail);
          }
          if (state === 'suspended') setNotice(detail || '일시 중단. ElevenLabs 한도 또는 약관을 확인하세요.');
          if (state === 'error' || state === 'needs-login' || state === 'suspended') {
            const message = detail
              || (state === 'needs-login' ? '로그인이 필요합니다.' : '음성 인식 연결에 실패했습니다.');
            setError(message);
            if (phaseRef.current === 'live') void stopRef.current();
          }
        },
        onSessionStarted: () => flushRing(lane),
        onPartial: (text, languageCode) => {
          if (!text.trim()) return;
          const clock = speech(lane.role);
          if (!clock.latencyCaptured) {
            clock.partialMs = clock.onsetAt ? Date.now() - clock.onsetAt : undefined;
            clock.latencyCaptured = true;
          }
          clock.lastPartialAt = Date.now();
          if (languageCode) detectedLangRef.current = languageCode;
          useSegmentStore.getState().upsertPartial({
            sourceId: lane.sourceKind,
            lane: lane.role,
            text,
            lang: languageCode || detectedLangRef.current,
            mediaTime: lane.sourceKind === 'file' ? mediaTimeRef.current : undefined,
          });
          // Long continuous speech: force a commit boundary before captions/translate stall.
          if (text.trim().length >= MAX_PARTIAL_CHARS) requestForceCommit(lane.role);
        },
        onCommitted: (text, languageCode, meta) => {
          if (languageCode) detectedLangRef.current = languageCode;
          const normalized = text.trim();
          if (!normalized) return;
          const recent = recentCommitRef.current.get(lane.role);
          if (recent && recent.text === normalized && Date.now() - recent.at < 2500) {
            if (lane.diarize && meta.segmentIndex != null) {
              const key = `${lane.role}:${meta.segmentIndex}`;
              const pending = pendingRef.current.get(key);
              if (pending && languageCode) pending.lang = languageCode;
              lane.nextIndex = Math.max(lane.nextIndex, meta.segmentIndex + 1);
            }
            return;
          }
          if (!lane.diarize) {
            recentCommitRef.current.set(lane.role, { text: normalized, at: Date.now() });
            acceptCommit({
              lane: lane.role,
              sourceKind: lane.sourceKind,
              text,
              lang: languageCode,
              speaker: lane.fixedSpeaker ?? undefined,
              usePartial: true,
            });
            return;
          }
          if (meta.segmentIndex == null) {
            const pending = [...pendingRef.current.entries()].reverse().find(([, item]) => (
              item.lane === lane.role && item.text.trim() === normalized
            )) ?? [...pendingRef.current.entries()].reverse().find(([, item]) => item.lane === lane.role);
            if (pending) {
              if (languageCode) pending[1].lang = languageCode;
              if (normalized && pending[1].text.trim() !== normalized) {
                pending[1].text = text;
                if (pending[1].segmentId != null) {
                  useSegmentStore.getState().patch(pending[1].segmentId, {
                    sourceText: normalized,
                    lang: languageCode ?? pending[1].lang,
                  });
                }
              }
              return;
            }
          }
          const segmentIndex = meta.segmentIndex ?? lane.nextIndex;
          lane.nextIndex = Math.max(lane.nextIndex, segmentIndex + 1);
          armPending(lane, segmentIndex, text, languageCode);
        },
        onDiarized: (payload) => {
          const key = `${lane.role}:${payload.segmentIndex}`;
          const pending = pendingRef.current.get(key);
          clearPending(key);
          commitRuns(lane, payload.text || pending?.text || '', pending?.lang, payload.words, pending?.segmentId);
        },
        onSpeakersMerged: (fromId, toId) => {
          const label = speakerLabel(toId) ?? toId;
          useSegmentStore.getState().remapSpeaker(fromId, toId, label);
        },
        onLanguage: (languageCode) => {
          detectedLangRef.current = languageCode;
          const partial = selectPartial(useSegmentStore.getState().segments, lane.role);
          if (partial) useSegmentStore.getState().patch(partial.id, { lang: languageCode });
        },
        onWarning: (message) => setNotice(message),
        onInsufficientAudio: (message) => {
          levelAlertRef.current = true;
          setLevelAlert(true);
          setNotice(message || '입력 소리가 없습니다.');
        },
        onChunkTooLarge: () => {
          const next = Math.max(MIN_CHUNK_MS, chunkMs() - 50);
          chunkOverrideRef.current = next;
          const samples = Math.round((next / 1000) * SAMPLE_RATE);
          for (const item of lanesRef.current) item.capture?.setChunkSamples(samples);
          options.onChunkMsChange(next);
          setNotice(`청크가 너무 커서 ${next}ms로 줄였습니다.`);
        },
        onPartialLost: () => {
          const partial = selectPartial(useSegmentStore.getState().segments, lane.role);
          if (!partial || partial.sourceText.trim().length <= 2) return;
          if (lane.diarize) {
            armPending(lane, lane.nextIndex, partial.sourceText, partial.lang);
            lane.nextIndex += 1;
            return;
          }
          acceptCommit({
            lane: lane.role,
            sourceKind: lane.sourceKind,
            text: partial.sourceText,
            lang: partial.lang,
            speaker: lane.fixedSpeaker ?? undefined,
            usePartial: true,
          });
        },
      },
    });
    lane.scribe = scribe;
    return scribe;
  };

  const start = async () => {
    if (phaseRef.current === 'starting' || phaseRef.current === 'live' || phaseRef.current === 'stopping') return;
    primeAudioContext();
    setError(null);
    setNotice(null);
    setGuide(null);
    setLevelAlert(false);
    levelAlertRef.current = false;
    if (!options.signedInRef.current) {
      void parkAudioContext();
      router.push('/login?next=/');
      return;
    }
    if (options.configReady && (!options.elevenlabsConfigured || !options.anthropicConfigured)) {
      const missing = [
        options.elevenlabsConfigured ? '' : 'ELEVENLABS_API_KEY',
        options.anthropicConfigured ? '' : 'ANTHROPIC_API_KEY',
      ].filter(Boolean).join(', ');
      void parkAudioContext();
      setError(`${missing}가 없습니다. Vercel 환경 변수에 이 이름을 넣고 다시 배포하세요.`);
      return;
    }
    const settings = options.settingsRef.current;
    if (settings.sourceKind === 'file' && !options.videoRef.current?.src) {
      void parkAudioContext();
      setError('재생할 파일을 먼저 선택하세요.');
      return;
    }

    phaseRef.current = 'starting';
    setPhase('starting');
    const epoch = noteEpochRef.current;
    const cancelled = () => epoch !== noteEpochRef.current;
    const fileMode = settings.sourceKind === 'file';
    // Dual mic+system lanes label 나/상대 after share; Scribe diarize stays off (no UI toggle).
    const singleDiarize = false;
    type LanePlan = Pick<Lane, 'role' | 'sourceKind' | 'fixedSpeaker' | 'diarize'>;
    let plans: LanePlan[] = [];

    const opened: MediaStream[] = [];
    const abandon = () => {
      const ownsLanes = lanesRef.current.some((lane) => lane.stream != null && opened.includes(lane.stream));
      opened.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
      if (!ownsLanes) return;
      releaseFileBinding();
      releaseLanes();
      clearTimers();
      markPaused();
      activeRef.current = false;
      stoppingRef.current = false;
      void parkAudioContext();
    };
    try {
      if (fileMode) {
        plans = [{
          role: 'single',
          sourceKind: 'file',
          fixedSpeaker: null,
          diarize: singleDiarize,
        }];
        const stream = await getSourceStream('file', { video: options.videoRef.current });
        if (cancelled()) {
          stream.getTracks().forEach((track) => track.stop());
          abandon();
          return;
        }
        opened.push(stream);
      } else {
        // Every non-file record start opens getDisplayMedia on capable browsers (RST-33).
        // Mic-only is the fallback when share is unsupported or cancelled — never skip the picker.
        const media = readMediaCapabilities();
        const prefer = settings.sourceKind === 'tab' || (media.preferTabForPlayback && settings.sourceKind !== 'system')
          ? 'tab' as const
          : 'system' as const;
        let displayStream: MediaStream | null = null;
        let displaySurface: 'system' | 'tab' | null = null;
        let micFallbackNotice: string | null = null;

        if (media.tabAudio || media.systemAudio) {
          try {
            const prompted = await promptRecordDisplayAudio(prefer);
            if (prompted) {
              displayStream = prompted.stream;
              displaySurface = prompted.surface;
              await ensureAudioContextRunning();
              const displayInfo = consumeDisplayCaptureInfo();
              if (displayInfo?.fellBackToTab) {
                setNotice('시스템 오디오 대신 탭 오디오로 연결했습니다. 내 마이크(나)와 공유 재생음(상대)을 함께 듣습니다.');
              } else {
                setNotice(
                  prompted.surface === 'tab'
                    ? '탭 오디오(상대)와 마이크(나)를 함께 듣습니다. 공유만으로는 내 목소리가 들어가지 않습니다.'
                    : '시스템 오디오(상대)와 마이크(나)를 함께 듣습니다. 공유만으로는 내 목소리가 들어가지 않습니다.',
                );
              }
            } else {
              micFallbackNotice = media.displayNote
                || '이 브라우저에서는 화면·오디오 공유를 열 수 없습니다. 마이크로만 녹음합니다.';
            }
          } catch (cause) {
            if (cause instanceof SourceError && cause.code === 'SHARE_CANCELLED') {
              micFallbackNotice = cause.message;
            } else {
              throw cause;
            }
          }
        } else {
          micFallbackNotice = media.displayNote
            || '이 브라우저에서는 탭·시스템 오디오를 쓸 수 없습니다. 마이크로만 녹음합니다.';
        }

        if (cancelled()) {
          displayStream?.getTracks().forEach((track) => track.stop());
          abandon();
          return;
        }

        if (displayStream && displaySurface) {
          // RST-37: share success must keep a mic lane. System/tab loopback has no local mic,
          // so always-share used to replace mic with display-only and drop the user's voice.
          plans = [
            { role: 'other', sourceKind: displaySurface, fixedSpeaker: '상대', diarize: false },
            { role: 'self', sourceKind: 'mic', fixedSpeaker: '나', diarize: false },
          ];
          opened.push(displayStream);
          const mic = await getMicrophoneStream(settings.deviceId || undefined);
          if (cancelled()) {
            mic.getTracks().forEach((track) => track.stop());
            abandon();
            return;
          }
          opened.push(mic);
        } else {
          if (micFallbackNotice) setNotice(micFallbackNotice);
          plans = [{
            role: 'single',
            sourceKind: 'mic',
            fixedSpeaker: null,
            diarize: singleDiarize,
          }];
          const mic = await getMicrophoneStream(settings.deviceId || undefined);
          if (cancelled()) {
            mic.getTracks().forEach((track) => track.stop());
            abandon();
            return;
          }
          opened.push(mic);
        }
      }
    } catch (cause) {
      if (cancelled()) {
        abandon();
        return;
      }
      opened.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
      const video = options.videoRef.current;
      if (fileMode && video && !video.paused) video.pause();
      phaseRef.current = 'idle';
      setPhase('idle');
      void parkAudioContext();
      if (cause instanceof SourceError && cause.code === 'NO_TAB_AUDIO') setGuide('tab');
      else if (cause instanceof SourceError && (cause.code === 'NO_SYSTEM_AUDIO' || cause.code === 'DISPLAY_MEDIA_UNSUPPORTED')) {
        setGuide(cause.code === 'DISPLAY_MEDIA_UNSUPPORTED' ? 'browser' : 'system');
      }
      setError(describeMediaError(cause));
      return;
    }

    let glossaryResponse: Response;
    try {
    if (cancelled()) {
      abandon();
      return;
    }
    // RST-39: every record start is a fresh note — clear captions, queue, and prior session.
    const previousSessionId = sessionIdRef.current;
    const previousWasOpen = Boolean(previousSessionId) && !endedRef.current && !localOnlyRef.current;
    const previousAudioSeconds = audioSeconds();
    queue().cancelAll();
    clearPending();
    recentCommitRef.current.clear();
    partialStableRef.current.clear();
    draftsRef.current.clear();
    speechRef.current = new Map();
    useSegmentStore.getState().reset();
    setSamples([]);
    setRecordedSeconds(0);
    setSessionStartedAt(Date.now());
    audioClockRef.current = { accumulatedMs: 0, runningSince: null };
    if (previousWasOpen && previousSessionId) {
      void fetch(`/api/sessions/${previousSessionId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endedAt: new Date().toISOString(), audioSeconds: previousAudioSeconds }),
        keepalive: true,
      }).catch(() => undefined);
    }
    endedRef.current = true;
    sessionIdRef.current = null;

    const localFallback = '데이터베이스에 저장하지 않고 이 브라우저에서만 녹음합니다. 노트를 남기려면 Vercel의 DATABASE_URL을 확인하세요.';
    const sessionResponse = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceKind: settings.sourceKind,
        sourceLang: settings.sourceLang,
        targetLang: settings.targetLang,
        quality: qualityOn(),
      }),
    });
    glossaryResponse = await fetch('/api/glossary');

    if (cancelled()) {
      abandon();
      return;
    }
    if (!sessionResponse.ok) {
      const body = await sessionResponse.json().catch(() => ({})) as { error?: string; message?: string };
      const databaseDown = sessionResponse.status >= 500
        || body.error === 'not_configured'
        || (body.error ?? '').startsWith('database');
      if (!databaseDown) {
        opened.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
        phaseRef.current = 'idle';
        setPhase('idle');
        void parkAudioContext();
        if (sessionResponse.status === 401) {
          setConnection('needs-login');
          setError('로그인이 필요합니다.');
          router.push('/login?next=/');
          return;
        }
        setError(body.message || '세션을 시작하지 못했습니다.');
        return;
      }
    }
    if (cancelled()) {
      abandon();
      return;
    }
    {
      const sessionBody = sessionResponse.ok
        ? await sessionResponse.json() as { sessionId?: string; localOnly?: boolean; message?: string }
        : { localOnly: true };
      const localOnly = Boolean(sessionBody.localOnly) || !sessionBody.sessionId;
      const sessionId = sessionBody.sessionId || crypto.randomUUID();
      localOnlyRef.current = localOnly;
      rememberSession(sessionId, false);
      if (localOnly) setNotice(sessionBody.message || localFallback);
    }
    if (glossaryResponse.ok) {
      const glossary = await glossaryResponse.json() as { items?: GlossaryItem[] };
      keytermsRef.current = (glossary.items ?? []).filter((item) => item.keyterm).map((item) => item.src);
    } else {
      keytermsRef.current = [];
    }
    if (cancelled()) {
      abandon();
      return;
    }

    activeRef.current = true;
    warnedSaveRef.current = false;
    pausedRef.current = false;
    detectedLangRef.current = undefined;
    mediaTimeRef.current = options.videoRef.current?.currentTime;
    draftsRef.current.clear();
    chunkOverrideRef.current = null;
    qualityOverrideRef.current = null;
    speechRef.current = new Map();
    clearPending();
    markRunning();

    const lanes: Lane[] = plans.map((plan, index) => ({
      ...plan,
      scribe: null,
      capture: null,
      stream: opened[index] ?? null,
      ring: createRingBuffer(RING_BUFFER_MS),
      // Stay idle until scribe.start() so the share-picker phase is not labeled “STT connecting”.
      connection: 'idle',
      level: 0,
      commitPending: false,
      nextIndex: 0,
    }));
    lanesRef.current = lanes;

    try {
    for (const lane of lanes) {
      const stream = lane.stream;
      const audioTrack = stream?.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.onended = () => { void stopRef.current(); };
        audioTrack.onmute = () => {
          if (lane.sourceKind !== 'system' && lane.sourceKind !== 'tab') return;
          levelAlertRef.current = true;
          setLevelAlert(true);
          setNotice('공유 오디오가 음소거되었습니다. 브라우저 공유 표시줄에서 오디오 공유가 켜져 있는지 확인하세요.');
        };
      }
      let levelSentAt = 0;
      let peakRms = 0;
      if (cancelled()) {
        abandon();
        return;
      }
      const playback = lane.sourceKind === 'system' || lane.sourceKind === 'tab';
      const noiseMode = playback ? 'playback' as const : lane.sourceKind === 'file' ? 'file' as const : 'mic' as const;
      lane.capture = await startCapture(stream as MediaStream, {
        onChunk: (audioBase64, durationMs) => {
          if (pausedRef.current && lane.sourceKind === 'file') return;
          const scribe = lane.scribe;
          if (!scribe?.isReady() || lane.ring.pending > 0) {
            lane.ring.push({ audioBase64, durationMs });
            flushRing(lane);
            return;
          }
          if (!scribe.sendAudio(audioBase64)) lane.ring.push({ audioBase64, durationMs });
        },
        onLevel: (rms) => {
          lane.level = rms;
          if (rms > peakRms) peakRms = rms;
          const now = performance.now();
          if (now - levelSentAt > 100) {
            levelSentAt = now;
            publishLevel();
          }
          const speaking = rms >= SPEECH_RMS;
          const clock = speech(lane.role);
          if (speaking && !clock.wasSpeech) clock.onsetAt = Date.now();
          clock.wasSpeech = speaking;
          if (speaking && levelAlertRef.current) {
            levelAlertRef.current = false;
            setLevelAlert(false);
          }
        },
      }, {
        chunkSamples: Math.round((chunkMs() / 1000) * SAMPLE_RATE),
        playbackGain: playback ? 1.8 : noiseMode === 'mic' ? 1.15 : 1,
        displayAudio: playback,
        noiseMode,
      });

      // Soft warn only — do not kill the session on a short quiet stretch after share.
      if (playback) {
        window.setTimeout(() => {
          if (!activeRef.current || cancelled()) return;
          const peak = Math.max(peakRms, lane.capture?.getPeakRms() ?? 0);
          if (peak >= SPEECH_RMS * 0.25) return;
          const track = lane.stream?.getAudioTracks()[0];
          if (!track || track.readyState !== 'live') return;
          levelAlertRef.current = true;
          setLevelAlert(true);
          setNotice(
            lane.sourceKind === 'tab'
              ? '아직 탭 오디오 레벨이 약합니다. 해당 탭에서 재생 중인지, ‘탭 오디오 공유’가 켜져 있는지 확인하세요.'
              : '아직 시스템 오디오 레벨이 약합니다. 전체 화면 + ‘시스템 오디오 공유’인지, 지금 소리가 나는지 확인하세요. 계속 무음이면 입력에서 ‘탭’을 쓰세요.',
          );
        }, 5000);
      }
    }

    const fileLane = lanes.find((lane) => lane.sourceKind === 'file');
    if (fileLane && options.videoRef.current) {
      const video = options.videoRef.current;
      const onPause = () => {
        pausedRef.current = true;
        markPaused();
        void fileLane.capture?.suspend();
      };
      const onPlay = () => {
        video.playbackRate = 1;
        pausedRef.current = false;
        markRunning();
        void fileLane.capture?.resume();
      };
      const onSeeking = () => {
        seekingRef.current = true;
        requestForceCommit(fileLane.role);
      };
      const onSeeked = () => { seekingRef.current = false; };
      const onTime = () => {
        if (!seekingRef.current) mediaTimeRef.current = video.currentTime;
      };
      const onRate = () => {
        if (video.playbackRate !== 1) video.playbackRate = 1;
      };
      video.addEventListener('pause', onPause);
      video.addEventListener('play', onPlay);
      video.addEventListener('seeking', onSeeking);
      video.addEventListener('seeked', onSeeked);
      video.addEventListener('timeupdate', onTime);
      video.addEventListener('ratechange', onRate);
      fileBindingRef.current = { video, onPause, onPlay, onSeeking, onSeeked, onTime, onRate };
    }

    for (const lane of lanes) {
      const scribe = bindLane(lane);
      try {
        await scribe.start();
      } catch (cause) {
        if (cancelled()) {
          abandon();
          return;
        }
        releaseFileBinding();
        releaseLanes();
        clearTimers();
        markPaused();
        activeRef.current = false;
        phaseRef.current = 'idle';
        setPhase('idle');
        void parkAudioContext();
        const detail = cause instanceof Error && cause.message
          ? cause.message
          : connectionDetailRef.current || '음성 인식에 연결하지 못했습니다.';
        setError(detail);
        return;
      }
      if (cancelled() || !activeRef.current) {
        abandon();
        return;
      }
      if (!scribe.isReady()) {
        releaseFileBinding();
        releaseLanes();
        clearTimers();
        markPaused();
        activeRef.current = false;
        phaseRef.current = 'idle';
        setPhase('idle');
        void parkAudioContext();
        setError(connectionDetailRef.current || '음성 인식 세션이 준비되지 않았습니다. 다시 시도하세요.');
        return;
      }
    }
    } catch (cause) {
      if (cancelled()) {
        abandon();
        return;
      }
      releaseFileBinding();
      releaseLanes();
      clearTimers();
      markPaused();
      activeRef.current = false;
      phaseRef.current = 'idle';
      setPhase('idle');
      void parkAudioContext();
      setError(describeMediaError(cause));
      return;
    }
    if (cancelled()) {
      abandon();
      return;
    }
    if (
      connectionRef.current === 'error'
      || connectionRef.current === 'needs-login'
      || connectionRef.current === 'suspended'
      || connectionRef.current === 'connecting'
      || connectionRef.current === 'reconnecting'
    ) {
      const detail = connectionRef.current === 'needs-login'
        ? '로그인이 필요합니다.'
        : connectionDetailRef.current || '음성 인식에 연결하지 못했습니다. 다시 시도하세요.';
      await stopRef.current();
      setError(detail);
      return;
    }

    timersRef.current.push(window.setInterval(() => {
      const partials = selectPartials(useSegmentStore.getState().segments);
      const live = new Set<string>();
      const now = Date.now();
      for (const partial of partials) {
        const key = partial.lane ?? 'single';
        live.add(key);
        const trimmed = partial.sourceText.trim();
        // Max-length boundary (also covers growth without a stable pause).
        if (trimmed.length >= MAX_PARTIAL_CHARS) {
          partialStableRef.current.set(key, { text: partial.sourceText, at: now });
          requestForceCommit(partial.lane as LaneRole | undefined);
          continue;
        }
        const previous = partialStableRef.current.get(key);
        if (!previous || previous.text !== partial.sourceText) {
          partialStableRef.current.set(key, { text: partial.sourceText, at: now });
          continue;
        }
        // Stable partial + VAD/turn backup: commit so captions keep moving.
        if (now - previous.at < PARTIAL_FORCE_COMMIT_MS) continue;
        partialStableRef.current.set(key, { text: partial.sourceText, at: now });
        requestForceCommit(partial.lane as LaneRole | undefined);
      }
      for (const key of partialStableRef.current.keys()) {
        if (!live.has(key)) partialStableRef.current.delete(key);
      }
    }, 500));
    timersRef.current.push(window.setInterval(() => { void persistSegments(); }, 10_000));

    phaseRef.current = 'live';
    setPhase('live');
    } catch (cause) {
      if (cancelled()) {
        abandon();
        return;
      }
      opened.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
      releaseFileBinding();
      releaseLanes();
      clearTimers();
      markPaused();
      activeRef.current = false;
      phaseRef.current = 'idle';
      setPhase('idle');
      void parkAudioContext();
      setError(describeMediaError(cause));
    }
  };

  const clearWorkspace = () => {
    queue().cancelAll();
    clearPending();
    recentCommitRef.current.clear();
    partialStableRef.current.clear();
    draftsRef.current.clear();
    sessionIdRef.current = null;
    localOnlyRef.current = false;
    endedRef.current = true;
    localStorage.removeItem(SESSION_KEY);
    setNoteId(null);
    setRecordedSeconds(0);
    setSessionStartedAt(null);
    setSamples([]);
    setConnection('idle');
    connectionRef.current = 'idle';
    setConnectionDetail(null);
    setNotice(null);
    setError(null);
    setLevel(0);
    setLevelAlert(false);
    levelAlertRef.current = false;
    audioClockRef.current = { accumulatedMs: 0, runningSince: null };
    useSegmentStore.getState().reset();
    phaseRef.current = 'idle';
    setPhase('idle');
    void parkAudioContext();
  };

  const newNote = async () => {
    noteEpochRef.current += 1;
    const epoch = noteEpochRef.current;
    if (activeRef.current && !stoppingRef.current) await stop();
    if (epoch !== noteEpochRef.current) return;
    clearWorkspace();
  };

  const openNote = async (sessionId: string) => {
    if (phaseRef.current === 'live' || phaseRef.current === 'starting' || phaseRef.current === 'stopping') return;
    const epoch = noteEpochRef.current;
    const [sessionResponse, segmentResponse] = await Promise.all([
      fetch(`/api/sessions/${sessionId}`, { cache: 'no-store' }),
      fetch(`/api/sessions/${sessionId}/segments`, { cache: 'no-store' }),
    ]);
    if (epoch !== noteEpochRef.current || activeRef.current) return;
    if (!sessionResponse.ok || !segmentResponse.ok) return;
    const loaded = await sessionResponse.json() as {
      startedAt: string;
      endedAt: string | null;
      audioSeconds: number | null;
    };
    const body = await segmentResponse.json() as { segments?: Segment[] };
    if (epoch !== noteEpochRef.current || activeRef.current) return;
    const segments = (body.segments ?? []).filter((segment) => segment.status !== 'partial');
    rememberSession(sessionId, Boolean(loaded.endedAt));
    useSegmentStore.getState().hydrate(segments);
    setSessionStartedAt(new Date(loaded.startedAt).getTime());
    const seconds = typeof loaded.audioSeconds === 'number' ? loaded.audioSeconds : 0;
    setRecordedSeconds(seconds);
    audioClockRef.current = { accumulatedMs: seconds * 1000, runningSince: null };
    setError(null);
    if (!loaded.endedAt) {
      setConnection('closed');
      setNotice('새로고침으로 실시간 연결이 끊겼습니다. 대본은 이 세션에 남아 있습니다. 시작을 누르면 새 녹음으로 초기화됩니다.');
      return;
    }
    setConnection('idle');
    connectionRef.current = 'idle';
    setConnectionDetail(null);
    setNotice(null);
  };

  const retrySegment = (segmentId: number) => {
    const segment = useSegmentStore.getState().segments.find((item) => item.id === segmentId);
    if (!segment || !sessionIdRef.current) return;
    useSegmentStore.getState().patch(segmentId, {
      status: 'translating',
      translatedText: '',
      errorMessage: undefined,
      firstTokenAt: undefined,
    });
    queue().enqueue({ segmentId, text: segment.sourceText, sourceLang: segment.lang });
  };

  return {
    phase,
    connection,
    connectionDetail,
    level,
    levelAlert,
    error,
    notice,
    guide,
    samples,
    sessionStartedAt,
    noteId,
    recordedSeconds,
    start,
    stop,
    newNote,
    openNote,
    retrySegment,
    clearGuide: () => setGuide(null),
    clearNotice: () => setNotice(null),
  };
}
