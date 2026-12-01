'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CaptionPopout } from '@/components/caption-popout';
import { FileStage } from '@/components/file-stage';
import { LatencyOverlay } from '@/components/latency-overlay';
import { ShareGuide } from '@/components/share-guide';
import { TranscriptPane } from '@/components/transcript-pane';
import { useLiveSession } from '@/components/use-live-session';
import { useDeskPreferences } from '@/lib/client/preferences';
import { useTheme } from '@/lib/client/theme';
import { primeAudioContext } from '@/lib/audio/capture';
import { describeMediaError, getMicrophoneStream, listAudioInputs, readMediaCapabilities, resolveSourceKind, sourceHelpText, type MediaCapabilities } from '@/lib/audio/sources';
import { downloadText } from '@/lib/export/download';
import { toSrt } from '@/lib/export/srt';
import { toTxt, type TxtVariant } from '@/lib/export/txt';
import { useSegmentStore } from '@/lib/store/segments';
import { STT_MODELS, type CaptionStyle, type DisplayMode, type LiveSettings, type SourceKind, type SttModelId } from '@/lib/types';
import {
  DEFAULT_CHUNK_MS,
  DEFAULT_VAD_SECONDS,
  MAX_CHUNK_MS,
  MIN_CHUNK_MS,
  SOURCE_LANGUAGES,
  SOURCE_OPTIONS,
  TARGET_LANGUAGES,
} from '@/lib/types';

const FONT_SIZES = [
  { id: 's', label: '작게', size: 14 },
  { id: 'm', label: '보통', size: 16 },
  { id: 'l', label: '크게', size: 18 },
  { id: 'xl', label: '아주 크게', size: 20 },
] as const;

const CONNECTION_LABEL = {
  idle: '대기',
  connecting: '연결 중',
  open: '연결됨',
  reconnecting: '다시 연결 중',
  suspended: '일시 중단',
  'needs-login': '로그인 필요',
  error: '오류',
  closed: '종료',
} as const;

type Activity = 'idle' | 'connecting' | 'reconnecting' | 'recording' | 'stopping' | 'error';

const ACTIVITY_LABEL: Record<Activity, string> = {
  idle: '대기',
  connecting: '연결 중',
  reconnecting: '다시 연결 중',
  recording: '녹음 중',
  stopping: '정지 중',
  error: '오류',
};

function activityOf(phase: string, connection: string): Activity {
  if (phase === 'stopping') return 'stopping';
  if (connection === 'error' || connection === 'suspended' || connection === 'needs-login') return 'error';
  if (connection === 'reconnecting') return 'reconnecting';
  if (phase === 'starting' || connection === 'connecting') return 'connecting';
  if (phase === 'live') return 'recording';
  return 'idle';
}

type HomeScreenProps = {
  elevenlabsConfigured: boolean;
  anthropicConfigured: boolean;
};

function subscribeToLocation(onStoreChange: () => void): () => void {
  window.addEventListener('popstate', onStoreChange);
  return () => window.removeEventListener('popstate', onStoreChange);
}

type Stage = 'empty' | 'listening' | 'reconnecting' | 'error' | 'reading';

function formatTimer(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function subscribeMedia(): () => void {
  return () => {};
}

function sourceAllowed(kind: SourceKind, media: MediaCapabilities | null): boolean {
  if (!media) return true;
  if (kind === 'tab') return media.tabAudio;
  if (kind === 'system' || kind === 'dual') return media.systemAudio;
  return true;
}

export function HomeScreen({ elevenlabsConfigured: initialElevenlabs, anthropicConfigured: initialAnthropic }: HomeScreenProps) {
  const search = useSyncExternalStore(subscribeToLocation, () => window.location.search, () => '');
  const latencyTools = new URLSearchParams(search).get('latency') === '1';
  const [preferences, setPreferences] = useDeskPreferences();
  const [theme, setTheme] = useTheme();
  const { sourceKind: preferredSource, sourceLang, targetLang, displayMode, fontSize, diarize, sttModel } = preferences;
  const media = useSyncExternalStore(subscribeMedia, readMediaCapabilities, () => null);
  const sourceKind = resolveSourceKind(preferredSource, media);
  const sourceDowngraded = Boolean(media && preferredSource !== sourceKind);
  const inputHelp = sourceHelpText(sourceKind, media);
  const [deviceId, setDeviceId] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [quality, setQuality] = useState(false);
  const [style, setStyle] = useState<CaptionStyle>('da');
  const [chunkMs, setChunkMs] = useState(DEFAULT_CHUNK_MS);
  const [vadSeconds, setVadSeconds] = useState(DEFAULT_VAD_SECONDS);
  const [showLatency, setShowLatency] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [codecError, setCodecError] = useState<string | null>(null);
  const [deviceNote, setDeviceNote] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  const [configReady, setConfigReady] = useState(false);
  const [elevenlabsConfigured, setElevenlabsConfigured] = useState(initialElevenlabs);
  const [anthropicConfigured, setAnthropicConfigured] = useState(initialAnthropic);
  const [elapsedExtra, setElapsedExtra] = useState(0);
  const [controlsOpen, setControlsOpen] = useState(true);
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const settingsRef = useRef<LiveSettings>({
    sourceKind, deviceId, sourceLang, targetLang, quality, style, chunkMs, vadSeconds, diarize, sttModel,
  });
  const signedInRef = useRef(false);
  const segments = useSegmentStore((state) => state.segments);

  const session = useLiveSession({
    elevenlabsConfigured,
    anthropicConfigured,
    configReady,
    videoRef,
    settingsRef,
    signedInRef,
    signedIn: Boolean(email),
    onQualityChange: setQuality,
    onChunkMsChange: setChunkMs,
  });

  const setSourceKind = (next: SourceKind) => {
    if (!sourceAllowed(next, media)) return;
    setPreferences({ sourceKind: next });
  };
  const setSourceLang = (next: string) => setPreferences({ sourceLang: next });
  const setTargetLang = (next: string) => setPreferences({ targetLang: next });
  const setDisplayMode = (next: DisplayMode) => setPreferences({ displayMode: next });
  const setFontSize = (next: number) => setPreferences({ fontSize: next });

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/config', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) return null;
        return response.json() as Promise<{ elevenlabsConfigured?: boolean; anthropicConfigured?: boolean }>;
      })
      .then((body) => {
        if (cancelled || !body) return;
        setElevenlabsConfigured(Boolean(body.elevenlabsConfigured));
        setAnthropicConfigured(Boolean(body.anthropicConfigured));
        setConfigReady(true);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    settingsRef.current = {
      sourceKind, deviceId, sourceLang, targetLang, quality, style, chunkMs, vadSeconds, diarize, sttModel,
    };
    signedInRef.current = Boolean(email);
  }, [sourceKind, deviceId, sourceLang, targetLang, quality, style, chunkMs, vadSeconds, diarize, sttModel, email]);

  useEffect(() => {
    const load = async () => {
      const response = await fetch('/api/auth/me', { cache: 'no-store' });
      if (!response.ok) {
        setEmail(null);
        return;
      }
      const body = await response.json() as { email?: string };
      setEmail(body.email ?? null);
    };
    const onAuth = () => { void load(); };
    void load();
    void listAudioInputs().then(setDevices).catch(() => undefined);
    window.addEventListener('auth-changed', onAuth);
    return () => window.removeEventListener('auth-changed', onAuth);
  }, []);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const sync = () => setControlsOpen(!query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  const live = session.phase === 'live' || session.phase === 'starting';

  useEffect(() => {
    if (!live) return;
    const started = Date.now();
    const id = window.setInterval(() => setElapsedExtra(Date.now() - started), 250);
    return () => window.clearInterval(id);
  }, [live]);
  const stage: Stage = session.connection === 'reconnecting'
    ? 'reconnecting'
    : session.error || session.connection === 'error' || session.connection === 'suspended' || session.connection === 'needs-login'
      ? 'error'
      : live
        ? 'listening'
        : segments.length === 0
          ? 'empty'
          : 'reading';
  const latest = segments[segments.length - 1];
  const meter = Math.min(100, Math.round(Math.sqrt(session.level) * 220));
  const elapsedMs = live
    ? session.recordedSeconds * 1000 + elapsedExtra
    : session.recordedSeconds * 1000;
  const refreshDevices = async () => {
    try {
      const probe = await getMicrophoneStream();
      probe.getTracks().forEach((track) => track.stop());
      setDevices(await listAudioInputs());
      setDeviceNote(null);
    } catch (cause) {
      setDeviceNote(describeMediaError(cause));
    }
  };

  const exportTranscript = (kind: 'txt' | 'srt', variant: TxtVariant = 'bilingual') => {
    const rows = useSegmentStore.getState().segments;
    const hasText = rows.some((segment) => segment.status !== 'partial' && segment.sourceText.trim());
    if (!hasText) {
      setExportNote('내보낼 확정 대본이 없습니다.');
      return;
    }
    setExportNote(null);
    if (kind === 'srt') {
      downloadText('transcript.srt', toSrt(rows, {
        fileMode: sourceKind === 'file',
        sessionStartedAt: session.sessionStartedAt ?? rows[0]?.startedAt ?? Date.now(),
      }), 'application/x-subrip;charset=utf-8');
      return;
    }
    const filename = variant === 'source' ? 'transcript-source.txt' : variant === 'translation' ? 'transcript-ko.txt' : 'transcript-bilingual.txt';
    downloadText(filename, toTxt(rows, variant), 'text/plain;charset=utf-8');
  };

  const onPrimary = () => {
    if (session.phase === 'live') {
      void session.stop();
      return;
    }
    primeAudioContext();
    if (!email) {
      router.push('/login?next=/');
      return;
    }
    void session.start();
  };

  const activity = activityOf(session.phase, session.connection);
  const chipLabel = activity === 'idle' || activity === 'error'
    ? CONNECTION_LABEL[session.connection]
    : ACTIVITY_LABEL[activity];
  const showBanner = activity === 'connecting' || activity === 'reconnecting' || activity === 'recording' || activity === 'stopping';
  const buttonStatus = session.error
    || session.notice
    || (session.connectionDetail && session.connection !== 'open' ? session.connectionDetail : null);
  const recordLabel = session.phase === 'live'
    ? '정지'
    : session.phase === 'starting'
      ? '연결 중'
      : session.phase === 'stopping'
        ? '정지 중'
        : '녹음';

  const exportMenu = () => (
    <details className="export-menu">
      <summary className="cursor-pointer text-sm text-ink">내보내기</summary>
      <div className="export-menu-list">
        <button type="button" onClick={() => exportTranscript('txt', 'bilingual')}>TXT 대역</button>
        <button type="button" onClick={() => exportTranscript('txt', 'translation')}>TXT 번역</button>
        <button type="button" onClick={() => exportTranscript('txt', 'source')}>TXT 원문</button>
        <button type="button" onClick={() => exportTranscript('srt')}>SRT</button>
      </div>
    </details>
  );

  const logout = () => {
    void fetch('/api/auth/logout', { method: 'POST' }).then(() => {
      window.dispatchEvent(new Event('auth-changed'));
      router.push('/');
    });
  };

  return (
    <div className="desk flex h-dvh min-h-0 w-full flex-col overflow-hidden bg-paper pt-[env(safe-area-inset-top)] text-ink">
      <header className="desk-bar">
        <div className="desk-bar-brand min-w-0">
          <h1 className="desk-title">실시간 번역</h1>
          <span className={`status-chip is-${activity === 'idle' ? (session.connection === 'error' || session.connection === 'suspended' || session.connection === 'needs-login' ? 'error' : 'idle') : activity}`} role="status">
            {chipLabel}
          </span>
        </div>
        <div className="desk-bar-actions">
          <CaptionPopout
            segments={segments}
            mode={displayMode}
            fontSize={fontSize}
            theme={theme}
            onRetry={session.retrySegment}
          />
          <button
            type="button"
            className="desk-link"
            aria-pressed={theme === 'dark'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            {theme === 'dark' ? '라이트' : '다크'}
          </button>
          <a href="/glossary" className="desk-link">용어집</a>
          {email ? (
            <button type="button" className="desk-link" onClick={logout}>로그아웃</button>
          ) : (
            <a href="/login" className="desk-link">로그인</a>
          )}
          {exportMenu()}
        </div>
      </header>
      {showBanner && (
        <div className={`status-banner is-${activity}`} role="status">
          <span className="status-banner-mark" aria-hidden="true" />
          <p>
            <strong>{ACTIVITY_LABEL[activity]}</strong>
            <span>
              {activity === 'connecting' && (
                session.connection === 'connecting'
                  ? (session.connectionDetail || '음성 인식에 연결하고 있습니다.')
                  : '공유·마이크 입력을 준비하는 중입니다.'
              )}
              {activity === 'reconnecting' && (session.connectionDetail || '연결이 끊겨 다시 잇는 중입니다.')}
              {activity === 'recording' && '말이 확정되면 자막이 붙습니다.'}
              {activity === 'stopping' && '녹음을 마치고 있습니다.'}
            </span>
          </p>
          {activity === 'recording' && <span className="status-banner-time">{formatTimer(elapsedMs)}</span>}
        </div>
      )}
      <div className="flex flex-col gap-2 px-4 pt-4 md:px-8 md:pt-5 lg:px-14">
        {configReady && (!elevenlabsConfigured || !anthropicConfigured) && (
          <div role="alert" className="note">
            <strong>API 키가 설정되지 않았습니다.</strong>
            <p>
              {!elevenlabsConfigured && 'ELEVENLABS_API_KEY '}
              {!anthropicConfigured && 'ANTHROPIC_API_KEY '}
              가 서버에 없습니다. 화면은 열리지만 실시간 전사와 번역은 시작되지 않고, 가짜 자막을 만들지 않습니다. 키는 브라우저로 보내지 않습니다.
            </p>
          </div>
        )}
        {codecError && <p className="note is-error">{codecError}</p>}
        {session.error && (
          <p role="status" className="note is-error">
            {session.error}
            {session.connection === 'needs-login' && (
              <> <a href="/login?next=/">로그인</a></>
            )}
          </p>
        )}
        {session.notice && <p role="status" className="note">{session.notice}</p>}
      </div>

      <details
        className="desk-controls"
        open={controlsOpen}
        onToggle={(event) => setControlsOpen(event.currentTarget.open)}
      >
        <summary className="desk-controls-summary">
          <span>입력·언어 설정</span>
          <span className="desk-controls-hint">{SOURCE_OPTIONS.find((option) => option.id === sourceKind)?.label} · {targetLang}</span>
        </summary>
        <div className="desk-controls-body">
          <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
            <div className="flex min-w-0 flex-1 flex-wrap items-end gap-x-4 gap-y-3">
              <label className="field">
                입력
                <select className="underline-control min-w-0 md:min-w-[11.5rem]" value={sourceKind} disabled={live} onChange={(event) => setSourceKind(event.target.value as SourceKind)}>
                  {SOURCE_OPTIONS.map((option) => {
                    const allowed = sourceAllowed(option.id, media);
                    return <option key={option.id} value={option.id} disabled={!allowed}>{option.label}{allowed ? '' : ' (불가)'}</option>;
                  })}
                </select>
              </label>
              {(sourceKind === 'mic' || sourceKind === 'dual') && (
                <label className="field min-w-0 md:min-w-40">
                  마이크
                  <span className="flex items-end gap-3">
                    <select className="underline-control" value={deviceId} disabled={live} onChange={(event) => setDeviceId(event.target.value)}>
                      <option value="">기본 장치</option>
                      {devices.map((device) => (
                        <option key={device.deviceId} value={device.deviceId}>{device.label || '마이크'}</option>
                      ))}
                    </select>
                    <button type="button" className="quiet-action" onClick={() => void refreshDevices()} disabled={live}>장치</button>
                  </span>
                  {deviceNote && <span className="text-xs text-record">{deviceNote}</span>}
                </label>
              )}
              <label className="field">
                원문 언어
                <select className="underline-control" value={sourceLang} disabled={live} onChange={(event) => setSourceLang(event.target.value)}>
                  {SOURCE_LANGUAGES.map((language) => <option key={language.code} value={language.code}>{language.label}</option>)}
                </select>
              </label>
              <label className="field">
                번역 언어
                <select className="underline-control" value={targetLang} onChange={(event) => setTargetLang(event.target.value)}>
                  {TARGET_LANGUAGES.map((language) => <option key={language.code} value={language.code}>{language.label}</option>)}
                </select>
              </label>
              <label className="field">
                문체
                <select className="underline-control" value={style} onChange={(event) => setStyle(event.target.value as CaptionStyle)}>
                  <option value="da">합니다체 (~다)</option>
                  <option value="yo">해요체 (~요)</option>
                </select>
              </label>
              <label className="field">
                인식 모델
                <select
                  className="underline-control"
                  value={sttModel}
                  disabled={live}
                  onChange={(event) => setPreferences({ sttModel: event.target.value as SttModelId })}
                >
                  {STT_MODELS.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                </select>
              </label>
              <div className="desk-toggle-row flex flex-wrap items-end gap-2">
                <button
                  type="button"
                  aria-pressed={diarize && sourceKind !== 'dual' && sttModel === 'scribe_v3_live'}
                  disabled={live || sourceKind === 'dual' || sttModel !== 'scribe_v3_live'}
                  onClick={() => setPreferences({ diarize: !diarize })}
                  className={`text-toggle ${diarize && sourceKind !== 'dual' && sttModel === 'scribe_v3_live' ? 'is-on' : ''}`}
                >
                  화자 분리
                </button>
                <button
                  type="button"
                  aria-pressed={quality}
                  onClick={() => setQuality((current) => !current)}
                  className={`text-toggle ${quality ? 'is-on' : ''}`}
                >
                  품질 우선
                </button>
              </div>
            </div>
          </div>
          {sttModel === 'scribe_v2_realtime' && (
            <p className="mt-2 text-xs leading-5 text-muted">Scribe v2 Realtime은 침묵으로 문장을 끊습니다. 턴 예측과 화자 분리는 Scribe v3 Live만 됩니다.</p>
          )}
          {sourceDowngraded && (
            <p className="mt-2 text-xs leading-5 text-record">
              선택한 {SOURCE_OPTIONS.find((option) => option.id === preferredSource)?.label ?? preferredSource}은(는) 이 브라우저에서 쓸 수 없어 마이크로 바꿨습니다.
            </p>
          )}
          {inputHelp && (
            <p className="mt-2 text-xs leading-5 text-muted">{inputHelp}</p>
          )}
          {media?.displayNote && sourceKind !== 'system' && sourceKind !== 'dual' && sourceKind !== 'tab' && (
            <p className="mt-2 text-xs leading-5 text-muted">{media.displayNote}</p>
          )}
          {media?.platformNote && (sourceKind === 'system' || sourceKind === 'dual') && (
            <p className="mt-2 text-xs leading-5 text-muted">{media.platformNote}</p>
          )}
          {media && sourceKind === 'file' && media.fileNote && (
            <p className="mt-2 text-xs leading-5 text-muted">{media.fileNote}</p>
          )}
          {media && !media.secureMic && (
            <p className="mt-2 text-xs leading-5 text-record">{media.micNote}</p>
          )}
          <details className="mt-2 text-xs text-muted">
            <summary className="cursor-pointer py-2">청크·VAD 조정 (긴 발화는 자동 분할)</summary>
            <div className="mt-1 flex flex-wrap gap-x-6 gap-y-2 pb-1">
              <label className="flex min-h-11 items-center gap-2">
                청크 {chunkMs}ms
                <input type="range" min={MIN_CHUNK_MS} max={MAX_CHUNK_MS} step={10} value={chunkMs} disabled={live} onChange={(event) => setChunkMs(Number(event.target.value))} />
              </label>
              <label className="flex min-h-11 items-center gap-2">
                침묵 {vadSeconds.toFixed(1)}초
                <input type="range" min={0.5} max={1.5} step={0.1} value={vadSeconds} disabled={live} onChange={(event) => setVadSeconds(Number(event.target.value))} />
              </label>
            </div>
          </details>
          {sourceKind !== 'dual' && diarize ? (
            <p className="mt-2 text-xs text-muted">한 입력에서 화자를 나눠 확정 자막에 붙입니다. 배경음 필터와는 함께 쓰지 않습니다.</p>
          ) : null}
        </div>
      </details>
      <div className="desk-view-bar">
        <div className="flex items-center gap-1" role="group" aria-label="글자 크기">
          <span className="mr-2 text-xs text-muted">글자 크기</span>
          {FONT_SIZES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={fontSize === item.size}
              aria-label={item.label}
              onClick={() => setFontSize(item.size)}
              className={`grid h-11 min-w-11 place-items-center rounded-lg leading-none touch-manipulation ${fontSize === item.size ? 'bg-soft text-ink' : 'text-muted'}`}
              style={{ fontSize: item.size }}
            >
              가
            </button>
          ))}
        </div>
        <div className="desk-mode-group flex items-center gap-1 rounded-lg bg-soft p-1" role="group" aria-label="표시">
          {([['both', '원문+번역'], ['translation', '번역만'], ['source', '원문만']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={displayMode === id}
              onClick={() => setDisplayMode(id)}
              className={`min-h-10 rounded-md px-3 py-2 text-xs touch-manipulation ${displayMode === id ? 'bg-paper text-ink' : 'text-muted'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <section className={`flex min-h-0 flex-1 overflow-hidden ${sourceKind === 'file' ? 'flex-col lg:flex-row' : 'flex-col'}`}>
        {sourceKind === 'file' && (
          <div className="lg:w-[46%]">
            <FileStage
              videoRef={videoRef}
              partial={latest?.status === 'partial'}
              overlaySource={latest?.sourceText ?? ''}
              overlayTranslation={latest?.status === 'partial' ? '' : latest?.translatedText ?? ''}
              overlaySpeaker={latest?.status === 'partial' ? '' : latest?.speaker ?? ''}
              onCodecError={setCodecError}
            />
          </div>
        )}
        <TranscriptPane
          segments={segments}
          mode={displayMode}
          fontSize={fontSize}
          fileMode={sourceKind === 'file'}
          stage={stage}
          liveLabel={activity === 'connecting' || activity === 'reconnecting' ? ACTIVITY_LABEL[activity] : '녹음 중'}
          detail={session.error || session.connectionDetail}
          onRetry={session.retrySegment}
          onSeek={(seconds) => {
            if (videoRef.current) videoRef.current.currentTime = seconds;
          }}
        />
      </section>

      {(latencyTools || exportNote) && (
        <div className="flex items-center gap-3 px-4 py-1 md:px-8 lg:px-14">
          {latencyTools && (
            <button type="button" className="text-xs text-muted" onClick={() => setShowLatency((current) => !current)}>지연 계측</button>
          )}
          {exportNote && <span className="text-xs text-muted">{exportNote}</span>}
        </div>
      )}

      <footer className="desk-footer shrink-0">
        <div className="desk-footer-inner">
          <p className="desk-footer-timer tabular-nums">{formatTimer(elapsedMs)}</p>
          <div className="desk-footer-meter-wrap mx-auto flex flex-col items-center gap-1">
            <div className={`meter desk-footer-meter ${session.levelAlert ? 'outline outline-1 outline-offset-2 outline-[#ff3b30]' : ''}`} role="meter" aria-label={session.levelAlert ? '입력 없음' : '입력 레벨'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={meter}>
              <span style={{ width: `${meter}%` }} />
            </div>
            <p className={`text-[10px] leading-none tabular-nums ${session.levelAlert ? 'text-record' : 'text-muted'}`}>
              {live ? (session.levelAlert || meter < 2 ? '입력 무음' : `입력 ${meter}%`) : '입력 대기'}
            </p>
          </div>
          <button
            type="button"
            onClick={onPrimary}
            disabled={session.phase === 'starting' || session.phase === 'stopping' || email === undefined}
            className={`record-button touch-manipulation ${session.phase === 'live' ? 'is-recording' : ''} ${session.phase === 'starting' ? 'is-connecting' : ''} ${session.phase === 'stopping' ? 'is-stopping' : ''}`}
            aria-label={recordLabel}
            aria-pressed={session.phase === 'live'}
          >
            {activity === 'recording' || activity === 'stopping' ? <span className="block size-2.5 rounded-[2px] bg-white" /> : null}
          </button>
          <p className={`desk-footer-status ${session.error ? 'text-record' : 'text-muted'}`}>
            {activity === 'recording' ? '녹음 중' : activity === 'idle' ? recordLabel : ACTIVITY_LABEL[activity]}
            {buttonStatus ? ` · ${buttonStatus}` : ''}
          </p>
        </div>
      </footer>
      {session.guide && <ShareGuide kind={session.guide} onClose={session.clearGuide} />}
      {latencyTools && showLatency && <LatencyOverlay samples={session.samples} onClose={() => setShowLatency(false)} />}
    </div>
  );
}
