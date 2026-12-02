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

type SourceTab = 'mic' | 'system' | 'file';

const SOURCE_TABS: { id: SourceTab; label: string }[] = [
  { id: 'mic', label: '마이크' },
  { id: 'system', label: '시스템' },
  { id: 'file', label: 'mp4' },
];

const SHARE_KINDS: SourceKind[] = ['system', 'dual', 'tab'];

function activityOf(phase: string, connection: string): Activity {
  if (phase === 'stopping') return 'stopping';
  if (connection === 'error' || connection === 'suspended' || connection === 'needs-login') return 'error';
  if (connection === 'reconnecting') return 'reconnecting';
  if (phase === 'starting' || connection === 'connecting') return 'connecting';
  if (phase === 'live') return 'recording';
  return 'idle';
}

function tabOf(kind: SourceKind): SourceTab {
  if (kind === 'file') return 'file';
  if (kind === 'mic') return 'mic';
  return 'system';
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
  const { sourceKind: preferredSource, sourceLang, targetLang, displayMode, fontSize, sttModel } = preferences;
  // Speaker labels come from dual mic+system lanes after share; no Scribe diarize toggle in the UI.
  const diarize = false;
  const media = useSyncExternalStore(subscribeMedia, readMediaCapabilities, () => null);
  const sourceKind = resolveSourceKind(preferredSource, media);
  const sourceDowngraded = Boolean(media && preferredSource !== sourceKind);
  const inputHelp = sourceHelpText(sourceKind, media);
  const activeTab = tabOf(sourceKind);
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
  const [deeplConfigured, setDeeplConfigured] = useState(false);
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

  const setSourceTab = (tab: SourceTab) => {
    if (tab === 'mic') {
      setSourceKind('mic');
      return;
    }
    if (tab === 'file') {
      setSourceKind('file');
      return;
    }
    if (SHARE_KINDS.includes(sourceKind)) return;
    const fallback = (['system', 'dual', 'tab'] as const).find((kind) => sourceAllowed(kind, media)) ?? 'system';
    setSourceKind(fallback);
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
        return response.json() as Promise<{ elevenlabsConfigured?: boolean; anthropicConfigured?: boolean; deeplConfigured?: boolean }>;
      })
      .then((body) => {
        if (cancelled || !body) return;
        setElevenlabsConfigured(Boolean(body.elevenlabsConfigured));
        setAnthropicConfigured(Boolean(body.anthropicConfigured));
        setDeeplConfigured(Boolean(body.deeplConfigured));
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

  const copyTranscript = async () => {
    const rows = useSegmentStore.getState().segments;
    const hasText = rows.some((segment) => segment.status !== 'partial' && segment.sourceText.trim());
    if (!hasText) {
      setExportNote('복사할 확정 대본이 없습니다.');
      return;
    }
    try {
      await navigator.clipboard.writeText(toTxt(rows, 'bilingual'));
      setExportNote('대역 대본을 복사했습니다.');
    } catch {
      setExportNote('클립보드에 복사하지 못했습니다.');
    }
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
  const buttonStatus = session.error
    || session.notice
    || (session.connectionDetail && session.connection !== 'open' ? session.connectionDetail : null);
  const recordLabel = session.phase === 'live'
    ? '정지'
    : session.phase === 'starting'
      ? '연결 중'
      : session.phase === 'stopping'
        ? '정지 중'
        : '녹음 시작';
  const isRecording = session.phase === 'live';

  const logout = () => {
    void fetch('/api/auth/logout', { method: 'POST' }).then(() => {
      window.dispatchEvent(new Event('auth-changed'));
      router.push('/');
    });
  };

  return (
    <div className="app-shell">
      <header className="app-topbar">
        <div className="app-brand">
          <span className="app-brand-mark" aria-hidden="true">실</span>
          <h1 className="app-brand-name">실시간 번역</h1>
          <span className={`status-chip is-${activity === 'idle' ? (session.connection === 'error' || session.connection === 'suspended' || session.connection === 'needs-login' ? 'error' : 'idle') : activity}`} role="status">
            {chipLabel}
          </span>
        </div>
        <div className="app-lang-pair" aria-label="언어">
          <label className="sr-only" htmlFor="source-lang">원문 언어</label>
          <select id="source-lang" value={sourceLang} disabled={live} onChange={(event) => setSourceLang(event.target.value)}>
            {SOURCE_LANGUAGES.map((language) => <option key={language.code} value={language.code}>{language.label}</option>)}
          </select>
          <span className="app-lang-arrow" aria-hidden="true">→</span>
          <label className="sr-only" htmlFor="target-lang">번역 언어</label>
          <select id="target-lang" value={targetLang} onChange={(event) => setTargetLang(event.target.value)}>
            {TARGET_LANGUAGES.map((language) => <option key={language.code} value={language.code}>{language.label}</option>)}
          </select>
        </div>
        <div className="app-top-actions">
          <CaptionPopout
            segments={segments}
            mode={displayMode}
            fontSize={fontSize}
            theme={theme}
            onRetry={session.retrySegment}
          />
          <button
            type="button"
            className="app-link"
            aria-pressed={theme === 'dark'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            {theme === 'dark' ? '라이트' : '다크'}
          </button>
          <a href="/glossary" className="app-link">용어집</a>
          {email ? (
            <button type="button" className="app-link" onClick={logout}>로그아웃</button>
          ) : (
            <a href="/login" className="app-link">로그인</a>
          )}
        </div>
      </header>

      <div className="app-body">
        <div className="app-chrome">
          <div className="app-alerts">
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
            {configReady && elevenlabsConfigured && anthropicConfigured && !deeplConfigured && (
              <p className="note">
                DEEPL_API_KEY가 없어 Haiku만으로 번역합니다. DeepL을 넣으면 확정 문장을 먼저 자막에 띄운 뒤 Haiku가 다듬습니다.
              </p>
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
            {exportNote && <p role="status" className="note">{exportNote}</p>}
          </div>

          <div className="app-source-tabs" role="tablist" aria-label="입력 소스">
            {SOURCE_TABS.map((tab) => {
              const capabilityBlocked = tab.id === 'mic'
                ? !sourceAllowed('mic', media)
                : tab.id === 'file'
                  ? !sourceAllowed('file', media)
                  : !SHARE_KINDS.some((kind) => sourceAllowed(kind, media));
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  aria-pressed={activeTab === tab.id}
                  disabled={live || capabilityBlocked}
                  onClick={() => setSourceTab(tab.id)}
                  className="app-source-tab"
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <details
            className="app-controls-drawer"
            open={controlsOpen}
            onToggle={(event) => setControlsOpen(event.currentTarget.open)}
          >
            <summary>입력·표시 설정</summary>
            <div className="app-source-meta">
              {activeTab === 'system' && (
                <label className="app-field">
                  공유 방식
                  <select
                    value={SHARE_KINDS.includes(sourceKind) ? sourceKind : 'system'}
                    disabled={live}
                    onChange={(event) => setSourceKind(event.target.value as SourceKind)}
                  >
                    {SHARE_KINDS.map((kind) => {
                      const option = SOURCE_OPTIONS.find((item) => item.id === kind);
                      const allowed = sourceAllowed(kind, media);
                      return (
                        <option key={kind} value={kind} disabled={!allowed}>
                          {option?.label ?? kind}{allowed ? '' : ' (불가)'}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}
              {(sourceKind === 'mic' || sourceKind === 'dual') && (
                <label className="app-field min-w-0 md:min-w-44">
                  마이크
                  <span className="flex items-center gap-2">
                    <select className="min-w-0 flex-1" value={deviceId} disabled={live} onChange={(event) => setDeviceId(event.target.value)}>
                      <option value="">기본 장치</option>
                      {devices.map((device) => (
                        <option key={device.deviceId} value={device.deviceId}>{device.label || '마이크'}</option>
                      ))}
                    </select>
                    <button type="button" className="quiet-action" onClick={() => void refreshDevices()} disabled={live}>장치</button>
                  </span>
                  {deviceNote && <span className="app-help is-warn">{deviceNote}</span>}
                </label>
              )}
              <label className="app-field">
                문체
                <select value={style} onChange={(event) => setStyle(event.target.value as CaptionStyle)}>
                  <option value="da">합니다체 (~다)</option>
                  <option value="yo">해요체 (~요)</option>
                </select>
              </label>
              <label className="app-field">
                인식 모델
                <select
                  value={sttModel}
                  disabled={live}
                  onChange={(event) => setPreferences({ sttModel: event.target.value as SttModelId })}
                >
                  {STT_MODELS.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                </select>
              </label>
              <button
                type="button"
                aria-pressed={quality}
                onClick={() => setQuality((current) => !current)}
                className={`text-toggle ${quality ? 'is-on' : ''}`}
              >
                품질 우선
              </button>
              <div className="desk-mode-group flex items-center gap-1 rounded-[var(--radius-md)] bg-soft p-1" role="group" aria-label="표시">
                {([['both', '원문+번역'], ['translation', '번역만'], ['source', '원문만']] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={displayMode === id}
                    onClick={() => setDisplayMode(id)}
                    className={`min-h-9 rounded-[var(--radius-sm)] px-3 py-1.5 text-xs touch-manipulation ${displayMode === id ? 'bg-surface text-ink shadow-[var(--shadow-1)]' : 'text-muted'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {sttModel === 'scribe_v2_realtime' && (
              <p className="app-help">Scribe v2 Realtime은 침묵으로 문장을 끊습니다. 턴 예측은 Scribe v3 Live만 됩니다.</p>
            )}
            {sourceDowngraded && (
              <p className="app-help is-warn">
                선택한 {SOURCE_OPTIONS.find((option) => option.id === preferredSource)?.label ?? preferredSource}은(는) 이 브라우저에서 쓸 수 없어 마이크로 바꿨습니다.
              </p>
            )}
            {inputHelp && <p className="app-help">{inputHelp}</p>}
            {media?.displayNote && sourceKind !== 'system' && sourceKind !== 'dual' && sourceKind !== 'tab' && (
              <p className="app-help">{media.displayNote}</p>
            )}
            {media?.platformNote && (sourceKind === 'system' || sourceKind === 'dual') && (
              <p className="app-help">{media.platformNote}</p>
            )}
            {media && sourceKind === 'file' && media.fileNote && (
              <p className="app-help">{media.fileNote}</p>
            )}
            {media && !media.secureMic && (
              <p className="app-help is-warn">{media.micNote}</p>
            )}

            <details className="details-advanced">
              <summary>청크·VAD 조정 (긴 발화는 자동 분할)</summary>
              <div className="flex flex-wrap gap-x-6 gap-y-2 pb-2">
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
          </details>

          <div className={`app-status-row ${activity === 'recording' ? 'is-live' : ''}`} role="status">
            <span className={`app-rec-dot ${activity === 'recording' ? 'is-live' : ''}`} aria-hidden="true" />
            <strong>{ACTIVITY_LABEL[activity]}</strong>
            <span className="app-status-timer tabular-nums">{formatTimer(elapsedMs)}</span>
            <span className="app-status-conn">{CONNECTION_LABEL[session.connection]}{buttonStatus ? ` · ${buttonStatus}` : ''}</span>
            {latencyTools && (
              <button type="button" className="app-link ml-auto" onClick={() => setShowLatency((current) => !current)}>지연 계측</button>
            )}
          </div>
        </div>

        <section className={`app-main min-h-0 overflow-hidden ${sourceKind === 'file' ? 'has-file' : ''}`}>
          {sourceKind === 'file' && (
            <FileStage
              videoRef={videoRef}
              partial={latest?.status === 'partial'}
              overlaySource={latest?.sourceText ?? ''}
              overlayTranslation={latest?.status === 'partial' ? '' : latest?.translatedText ?? ''}
              overlaySpeaker={latest?.status === 'partial' ? '' : latest?.speaker ?? ''}
              onCodecError={setCodecError}
            />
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
      </div>

      <footer className="app-dock shrink-0">
        <div className="app-dock-left">
          <div className="app-size-group" role="group" aria-label="글자 크기">
            {FONT_SIZES.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={fontSize === item.size}
                aria-label={item.label}
                onClick={() => setFontSize(item.size)}
                style={{ fontSize: item.size }}
              >
                가
              </button>
            ))}
          </div>
        </div>
        <div className="app-dock-center">
          <div className={`app-meter ${session.levelAlert ? 'is-alert' : ''}`} role="meter" aria-label={session.levelAlert ? '입력 없음' : '입력 레벨'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={meter}>
            <span style={{ width: `${meter}%` }} />
          </div>
          <button
            type="button"
            onClick={onPrimary}
            disabled={session.phase === 'starting' || session.phase === 'stopping' || email === undefined}
            className={`app-btn ${isRecording ? 'app-btn-danger' : 'app-btn-primary'}`}
            aria-label={recordLabel}
            aria-pressed={isRecording}
          >
            {recordLabel}
          </button>
        </div>
        <div className="app-dock-right">
          <button type="button" className="app-btn" onClick={() => void copyTranscript()}>복사</button>
          <details className="export-menu">
            <summary className="app-btn">TXT</summary>
            <div className="export-menu-list">
              <button type="button" onClick={() => exportTranscript('txt', 'bilingual')}>TXT 대역</button>
              <button type="button" onClick={() => exportTranscript('txt', 'translation')}>TXT 번역</button>
              <button type="button" onClick={() => exportTranscript('txt', 'source')}>TXT 원문</button>
              <button type="button" onClick={() => exportTranscript('srt')}>SRT</button>
            </div>
          </details>
        </div>
      </footer>
      {session.guide && <ShareGuide kind={session.guide} onClose={session.clearGuide} />}
      {latencyTools && showLatency && <LatencyOverlay samples={session.samples} onClose={() => setShowLatency(false)} />}
    </div>
  );
}
