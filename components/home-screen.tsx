'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FileStage } from '@/components/file-stage';
import { LatencyOverlay } from '@/components/latency-overlay';
import { ShareGuide } from '@/components/share-guide';
import { TranscriptPane } from '@/components/transcript-pane';
import { useLiveSession } from '@/components/use-live-session';
import { useDeskPreferences } from '@/lib/client/preferences';
import { useTheme } from '@/lib/client/theme';
import { primeAudioContext } from '@/lib/audio/capture';
import { describeMediaError, getMicrophoneStream, listAudioInputs, readMediaCapabilities, type MediaCapabilities } from '@/lib/audio/sources';
import { downloadText } from '@/lib/export/download';
import { toSrt } from '@/lib/export/srt';
import { toTxt, type TxtVariant } from '@/lib/export/txt';
import { useSegmentStore } from '@/lib/store/segments';
import type { CaptionStyle, DisplayMode, LiveSettings, SourceKind } from '@/lib/types';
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
  if (connection === 'reconnecting') return 'reconnecting';
  if (phase === 'starting' || connection === 'connecting') return 'connecting';
  if (phase === 'live') return 'recording';
  if (connection === 'error' || connection === 'suspended' || connection === 'needs-login') return 'error';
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

type NoteItem = {
  id: string;
  sourceKind: string;
  startedAt: string;
  endedAt: string | null;
  audioSeconds: number | null;
  preview: string | null;
};

function formatTimer(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function formatNoteWhen(iso: string): string {
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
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

function noteLabel(note: NoteItem): string {
  const text = note.preview?.trim();
  if (!text) return formatNoteWhen(note.startedAt);
  return text.length > 28 ? `${text.slice(0, 28)}…` : text;
}

export function HomeScreen({ elevenlabsConfigured, anthropicConfigured }: HomeScreenProps) {
  const search = useSyncExternalStore(subscribeToLocation, () => window.location.search, () => '');
  const latencyTools = new URLSearchParams(search).get('latency') === '1';
  const [preferences, setPreferences] = useDeskPreferences();
  const [theme, setTheme] = useTheme();
  const { sourceKind: preferredSource, sourceLang, targetLang, displayMode, fontSize, diarize, captionDirection } = preferences;
  const englishCaptions = captionDirection === 'ko-en';
  const media = useSyncExternalStore(subscribeMedia, readMediaCapabilities, () => null);
  const sourceKind = sourceAllowed(preferredSource, media) ? preferredSource : 'mic';
  const [deviceId, setDeviceId] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [quality, setQuality] = useState(false);
  const [style, setStyle] = useState<CaptionStyle>('da');
  const [chunkMs, setChunkMs] = useState(DEFAULT_CHUNK_MS);
  const [vadSeconds, setVadSeconds] = useState(DEFAULT_VAD_SECONDS);
  const [showLatency, setShowLatency] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [codecError, setCodecError] = useState<string | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [deviceNote, setDeviceNote] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [elapsedExtra, setElapsedExtra] = useState(0);
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const settingsRef = useRef<LiveSettings>({
    sourceKind, deviceId, sourceLang, targetLang, quality, style, chunkMs, vadSeconds, diarize,
  });
  const signedInRef = useRef(false);
  const segments = useSegmentStore((state) => state.segments);

  const session = useLiveSession({
    elevenlabsConfigured,
    anthropicConfigured,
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
  const setSourceLang = (next: string) => {
    if (englishCaptions) return;
    setPreferences({ sourceLang: next });
  };
  const setTargetLang = (next: string) => {
    if (englishCaptions) return;
    setPreferences({ targetLang: next });
  };
  const toggleEnglishCaptions = () => {
    if (englishCaptions) {
      setPreferences({
        captionDirection: 'to-ko',
        sourceLang: preferences.restoreSourceLang,
        targetLang: preferences.restoreTargetLang,
      });
      return;
    }
    setPreferences({
      captionDirection: 'ko-en',
      restoreSourceLang: sourceLang,
      restoreTargetLang: targetLang,
      sourceLang: 'ko',
      targetLang: 'en',
    });
  };
  const setDisplayMode = (next: DisplayMode) => setPreferences({ displayMode: next });
  const setFontSize = (next: number) => setPreferences({ fontSize: next });

  useEffect(() => {
    settingsRef.current = {
      sourceKind, deviceId, sourceLang, targetLang, quality, style, chunkMs, vadSeconds, diarize,
    };
    signedInRef.current = Boolean(email);
  }, [sourceKind, deviceId, sourceLang, targetLang, quality, style, chunkMs, vadSeconds, diarize, email]);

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
    if (!notesOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNotesOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [notesOpen]);

  const live = session.phase === 'live' || session.phase === 'starting';

  useEffect(() => {
    if (!email) return;
    const load = async () => {
      const response = await fetch('/api/sessions', { cache: 'no-store' });
      if (!response.ok) return;
      const body = await response.json() as { notes?: NoteItem[] };
      setNotes(body.notes ?? []);
    };
    void load();
  }, [email, session.phase, session.noteId]);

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
  const visibleNotes = email ? notes : [];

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

  const currentNote = visibleNotes.find((note) => note.id === session.noteId);
  const noteTitle = currentNote ? noteLabel(currentNote) : '새 노트';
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

  return (
    <div className="desk flex h-dvh min-h-0 w-full overflow-hidden bg-paper pt-[env(safe-area-inset-top)] text-ink">
      {notesOpen && (
        <button
          type="button"
          className="fixed inset-0 z-30 bg-ink/40 md:hidden"
          aria-label="노트 목록 닫기"
          onClick={() => setNotesOpen(false)}
        />
      )}
      <aside className={`desk-drawer ${notesOpen ? 'flex' : 'hidden'} fixed inset-y-0 left-0 z-40 h-dvh w-[min(18.5rem,88vw)] flex-col bg-paper pt-[env(safe-area-inset-top)] md:static md:flex md:h-auto md:w-[280px] md:pt-0`}>
        <div className="flex items-center justify-between px-4 pb-2 pt-4">
          <p className="text-base font-medium tracking-tight">실시간 번역</p>
          <button type="button" className="h-11 px-2 text-sm text-muted md:hidden" onClick={() => setNotesOpen(false)}>
            닫기
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {!email && email !== undefined && (
            <p className="px-3 py-2 text-sm text-muted">로그인하면 노트가 남습니다.</p>
          )}
          {email && visibleNotes.length === 0 && (
            <p className="px-3 py-2 text-sm text-muted">아직 노트가 없습니다.</p>
          )}
          <ul>
            {visibleNotes.map((note) => {
              const selected = note.id === session.noteId;
              return (
                <li key={note.id}>
                  <button
                    type="button"
                    disabled={live}
                    onClick={() => {
                      setNotesOpen(false);
                      void session.openNote(note.id);
                    }}
                    className={`note-item ${selected ? 'is-selected' : ''}`}
                  >
                    <span className="block truncate text-sm text-ink">{noteLabel(note)}</span>
                    <span className="mt-0.5 block text-xs text-muted">{formatNoteWhen(note.startedAt)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="flex flex-col gap-2 border-t border-line px-5 py-4 text-sm">
          <button
            type="button"
            aria-pressed={theme === 'dark'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="w-fit text-ink"
          >
            {theme === 'dark' ? '라이트 모드' : '다크 모드'}
          </button>
          <a href="/glossary" className="text-ink">용어집</a>
          {email ? (
            <>
              <span className="truncate text-xs text-muted">{email}</span>
              <button
                type="button"
                className="w-fit text-muted"
                onClick={() => {
                  void fetch('/api/auth/logout', { method: 'POST' }).then(() => {
                    window.dispatchEvent(new Event('auth-changed'));
                    router.push('/');
                  });
                }}
              >
                로그아웃
              </button>
            </>
          ) : (
            <a href="/login" className="text-ink">로그인</a>
          )}
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="desk-bar">
        <button
          type="button"
          className="grid h-11 w-11 shrink-0 place-items-center md:hidden"
          aria-label="노트 목록"
          aria-expanded={notesOpen}
          onClick={() => setNotesOpen(true)}
        >
          <span className="flex flex-col gap-1" aria-hidden="true">
            <span className="block h-0.5 w-4 rounded-full bg-ink" />
            <span className="block h-0.5 w-4 rounded-full bg-ink" />
            <span className="block h-0.5 w-4 rounded-full bg-ink" />
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="desk-title">{noteTitle}</h1>
        </div>
        <span className={`status-chip is-${activity === 'idle' ? (session.connection === 'error' || session.connection === 'suspended' || session.connection === 'needs-login' ? 'error' : 'idle') : activity}`} role="status">
          {chipLabel}
        </span>
        {exportMenu()}
      </header>
      {showBanner && (
        <div className={`status-banner is-${activity}`} role="status">
          <span className="status-banner-mark" aria-hidden="true" />
          <p>
            <strong>{ACTIVITY_LABEL[activity]}</strong>
            <span>
              {activity === 'connecting' && '음성 인식에 연결하고 있습니다.'}
              {activity === 'reconnecting' && (session.connectionDetail || '연결이 끊겨 다시 잇는 중입니다.')}
              {activity === 'recording' && '말이 확정되면 자막이 붙습니다.'}
              {activity === 'stopping' && '녹음을 마치고 있습니다.'}
            </span>
          </p>
          {activity === 'recording' && <span className="status-banner-time">{formatTimer(elapsedMs)}</span>}
        </div>
      )}
      <div className="flex flex-col gap-2 px-4 pt-4 md:px-8 md:pt-5 lg:px-14">
        {(!elevenlabsConfigured || !anthropicConfigured) && (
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

      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 px-4 md:px-8 lg:px-14">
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
            <select className="underline-control" value={sourceLang} disabled={live || englishCaptions} onChange={(event) => setSourceLang(event.target.value)}>
              {SOURCE_LANGUAGES.map((language) => <option key={language.code} value={language.code}>{language.label}</option>)}
            </select>
          </label>
          <label className="field">
            번역 언어
            <select className="underline-control" value={targetLang} disabled={englishCaptions} onChange={(event) => setTargetLang(event.target.value)}>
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
          <div className="flex items-end gap-3">
            <button
              type="button"
              aria-pressed={englishCaptions}
              disabled={live}
              onClick={toggleEnglishCaptions}
              className={`text-toggle ${englishCaptions ? 'is-on' : ''}`}
            >
              영어 자막
            </button>
            <button
              type="button"
              aria-pressed={diarize && sourceKind !== 'dual'}
              disabled={live || sourceKind === 'dual'}
              onClick={() => setPreferences({ diarize: !diarize })}
              className={`text-toggle ${diarize && sourceKind !== 'dual' ? 'is-on' : ''}`}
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
      {englishCaptions && (
        <p className="mt-2 px-4 text-xs leading-5 text-muted md:px-8 lg:px-14">한국어를 말하면 영어 자막이 나옵니다. 원문 언어는 한국어로 고정됩니다.</p>
      )}
      {media?.displayNote && (
        <p className="mt-2 px-4 text-xs leading-5 text-muted md:px-8 lg:px-14">{media.displayNote}</p>
      )}
      {media && sourceKind === 'file' && media.fileNote && (
        <p className="mt-2 px-4 text-xs leading-5 text-muted md:px-8 lg:px-14">{media.fileNote}</p>
      )}
      {media && !media.secureMic && (
        <p className="mt-2 px-4 text-xs leading-5 text-record md:px-8 lg:px-14">{media.micNote}</p>
      )}
      <details className="px-4 text-xs text-muted md:px-8 lg:px-14">
        <summary className="cursor-pointer">청크·VAD 조정</summary>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
          <label className="flex items-center gap-2">
            청크 {chunkMs}ms
            <input type="range" min={MIN_CHUNK_MS} max={MAX_CHUNK_MS} step={10} value={chunkMs} disabled={live} onChange={(event) => setChunkMs(Number(event.target.value))} />
          </label>
          <label className="flex items-center gap-2">
            침묵 {vadSeconds.toFixed(1)}초
            <input type="range" min={0.5} max={1.5} step={0.1} value={vadSeconds} disabled={live} onChange={(event) => setVadSeconds(Number(event.target.value))} />
          </label>
        </div>
      </details>

      {sourceKind === 'dual' ? (
        <p className="mt-3 px-4 text-xs text-muted md:px-8 lg:px-14">마이크와 시스템 음성을 각각 인식해 나와 상대로 표시합니다. 한 스트림으로 섞지 않습니다.</p>
      ) : diarize ? (
        <p className="mt-3 px-4 text-xs text-muted md:px-8 lg:px-14">한 입력에서 화자를 나눠 확정 자막에 붙입니다. 배경음 필터와는 함께 쓰지 않습니다.</p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-y border-line px-4 py-2.5 md:px-8 lg:px-14">
        <div className="flex items-center gap-1" role="group" aria-label="글자 크기">
          <span className="mr-2 text-xs text-muted">글자 크기</span>
          {FONT_SIZES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={fontSize === item.size}
              aria-label={item.label}
              onClick={() => setFontSize(item.size)}
              className={`grid h-10 min-w-10 place-items-center rounded-lg leading-none ${fontSize === item.size ? 'bg-soft text-ink' : 'text-muted'}`}
              style={{ fontSize: item.size }}
            >
              가
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-soft p-1" role="group" aria-label="표시">
          {([['both', '원문+번역'], ['translation', '번역만'], ['source', '원문만']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={displayMode === id}
              onClick={() => setDisplayMode(id)}
              className={`rounded-md px-2.5 py-1 text-xs ${displayMode === id ? 'bg-paper text-ink' : 'text-muted'}`}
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

      <footer className="desk-footer shrink-0 bg-paper px-4 pt-3 pb-[max(0.85rem,env(safe-area-inset-bottom))]">
        <div className="flex flex-col items-center gap-2">
          <p className="text-base font-medium tracking-[0.04em] text-ink tabular-nums">{formatTimer(elapsedMs)}</p>
          <div className={`meter mx-auto ${session.levelAlert ? 'outline outline-1 outline-offset-2 outline-[#ff3b30]' : ''}`} role="meter" aria-label={session.levelAlert ? '입력 없음' : '입력 레벨'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={meter}>
            <span style={{ width: `${meter}%` }} />
          </div>
          <button
            type="button"
            onClick={onPrimary}
            disabled={session.phase === 'starting' || session.phase === 'stopping' || email === undefined}
            className={`record-button touch-manipulation ${session.phase === 'live' ? 'is-recording' : ''} ${session.phase === 'starting' ? 'is-connecting' : ''} ${session.phase === 'stopping' ? 'is-stopping' : ''}`}
            aria-label={recordLabel}
            aria-pressed={session.phase === 'live'}
          >
            {activity === 'recording' || activity === 'stopping' ? <span className="block size-3.5 rounded-[3px] bg-white" /> : null}
          </button>
          <p className={`max-w-md px-4 text-center text-xs ${session.error ? 'text-record' : 'text-muted'}`}>
            {activity === 'recording' ? '녹음 중' : activity === 'idle' ? recordLabel : ACTIVITY_LABEL[activity]}
            {buttonStatus ? ` · ${buttonStatus}` : ''}
          </p>
        </div>
      </footer>
      {session.guide && <ShareGuide kind={session.guide} onClose={session.clearGuide} />}
      {latencyTools && showLatency && <LatencyOverlay samples={session.samples} onClose={() => setShowLatency(false)} />}
      </div>
    </div>
  );
}
