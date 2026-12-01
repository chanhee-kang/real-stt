export type SourceKind = 'mic' | 'tab' | 'system' | 'file' | 'dual';

export type CaptureKind = Exclude<SourceKind, 'dual'>;

export type SegmentStatus = 'partial' | 'committed' | 'translating' | 'done' | 'failed';

export type CaptionStyle = 'da' | 'yo';

export type DisplayMode = 'both' | 'translation' | 'source';

export type Segment = {
  id: number;
  sourceId: SourceKind;
  status: SegmentStatus;
  sourceText: string;
  translatedText: string;
  lang?: string;
  lane?: string;
  speaker?: string;
  speakerId?: string;
  startedAt: number;
  committedAt?: number;
  firstTokenAt?: number;
  mediaTime?: number;
  errorMessage?: string;
};

export type GlossaryItem = {
  src: string;
  tgt: string;
  keyterm: boolean;
};

export type ContextPair = {
  source: string;
  translation?: string;
};

export type SttModelId = 'scribe_v3_live' | 'scribe_v2_realtime';

export const STT_MODELS: { id: SttModelId; label: string }[] = [
  { id: 'scribe_v3_live', label: 'Scribe v3 Live' },
  { id: 'scribe_v2_realtime', label: 'Scribe v2 Realtime' },
];

export function isSttModelId(value: unknown): value is SttModelId {
  return value === 'scribe_v3_live' || value === 'scribe_v2_realtime';
}

export type LiveSettings = {
  sourceKind: SourceKind;
  deviceId: string;
  sourceLang: string;
  targetLang: string;
  quality: boolean;
  style: CaptionStyle;
  chunkMs: number;
  vadSeconds: number;
  diarize: boolean;
  sttModel: SttModelId;
};

export type GuideKind = 'tab' | 'system' | 'browser';

export const SOURCE_OPTIONS: { id: SourceKind; label: string; hint: string }[] = [
  { id: 'system', label: '시스템', hint: '노트북 스피커·Zoom·Teams 재생음' },
  { id: 'dual', label: '마이크+시스템', hint: '내 목소리와 상대 소리를 따로 인식' },
  { id: 'tab', label: '탭', hint: '다른 탭의 영상·회의 소리' },
  { id: 'mic', label: '마이크', hint: '회의 중 내 발화' },
  { id: 'file', label: '파일', hint: '로컬 영상·음성' },
];

export const SOURCE_LANGUAGES = [
  { code: 'auto', label: '자동 감지' },
  { code: 'en', label: '영어' },
  { code: 'zh', label: '중국어' },
  { code: 'ja', label: '일본어' },
  { code: 'ko', label: '한국어' },
  { code: 'es', label: '스페인어' },
  { code: 'fr', label: '프랑스어' },
  { code: 'de', label: '독일어' },
] as const;

export const TARGET_LANGUAGES = SOURCE_LANGUAGES.filter((language) => language.code !== 'auto');

export function languageName(code: string | undefined): string {
  if (!code || code === 'auto') return '자동 감지';
  const match = SOURCE_LANGUAGES.find((language) => language.code === code);
  return match?.label ?? code;
}

export const PARTIAL_FORCE_COMMIT_MS = 1_800;
/** Soft line budget for captions + /api/translate jobs (API hard max is 8000). */
export const MAX_CAPTION_CHARS = 240;
/** Force a Scribe commit when the live partial grows past this length. */
export const MAX_PARTIAL_CHARS = 280;
/** Wait for Scribe session_started after opening the WebSocket. */
export const SCRIBE_CONNECT_TIMEOUT_MS = 12_000;
/** Abort /api/stt-token if ElevenLabs or DB stalls. */
export const SCRIBE_TOKEN_TIMEOUT_MS = 10_000;
/** Give up reconnecting after this many closed sockets. */
export const SCRIBE_MAX_RECONNECT_ATTEMPTS = 5;
export const RING_BUFFER_MS = 5_000;
export const DEFAULT_CHUNK_MS = 100;
export const MAX_CHUNK_MS = 250;
export const MIN_CHUNK_MS = 50;
/** Backup silence commit under turn_prediction; short enough for captions, long enough to avoid mid-clause chops. */
export const DEFAULT_VAD_SECONDS = 0.8;
export const TRANSLATE_CONCURRENCY = 8;
/** Prior captions fed to Claude; 1 keeps deixis without bloating TTFT. */
export const CONTEXT_PAIRS = 1;
export const QUEUE_DOWNGRADE_DEPTH = 6;
/** Client budget for the first SSE delta after /api/translate headers arrive. */
export const FIRST_TOKEN_TIMEOUT_MS = 10_000;
export const TRANSLATE_RATE_LIMIT = 180;
export const STT_TOKEN_RATE_LIMIT = 10;
export const SAMPLE_RATE = 16_000;
