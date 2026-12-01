import { useSyncExternalStore } from 'react';
import type { DisplayMode, SourceKind, SttModelId } from '@/lib/types';
import { isSttModelId } from '@/lib/types';

const KEY = 'lt.settings';
const EVENT = 'lt-preferences';

const SOURCES: readonly SourceKind[] = ['mic', 'tab', 'system', 'dual', 'file'];
const MODES: readonly DisplayMode[] = ['both', 'translation', 'source'];
const FONT_SIZES = [14, 16, 18, 20];

export type DeskPreferences = {
  sourceKind: SourceKind;
  sourceLang: string;
  targetLang: string;
  displayMode: DisplayMode;
  fontSize: number;
  diarize: boolean;
  sttModel: SttModelId;
};

const DEFAULTS: DeskPreferences = {
  // Prefer system audio for laptop speaker / meeting playback; unsupported browsers fall back to mic in the desk UI.
  sourceKind: 'system',
  sourceLang: 'auto',
  targetLang: 'ko',
  displayMode: 'both',
  fontSize: 16,
  diarize: false,
  sttModel: 'scribe_v3_live',
};

function languageCode(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 && value.length <= 16 ? value : fallback;
}

function parsePreferences(raw: string): DeskPreferences {
  if (!raw) return DEFAULTS;
  try {
    const parsed = JSON.parse(raw) as Partial<DeskPreferences> & {
      captionDirection?: unknown;
      restoreSourceLang?: unknown;
      restoreTargetLang?: unknown;
    };
    // Legacy 「영어 자막」 mode forced ko→en; ignore that flag and keep free language picks.
    return {
      sourceKind: SOURCES.includes(parsed.sourceKind as SourceKind) ? parsed.sourceKind as SourceKind : DEFAULTS.sourceKind,
      sourceLang: languageCode(parsed.sourceLang, DEFAULTS.sourceLang),
      targetLang: languageCode(parsed.targetLang, DEFAULTS.targetLang),
      displayMode: MODES.includes(parsed.displayMode as DisplayMode) ? parsed.displayMode as DisplayMode : DEFAULTS.displayMode,
      fontSize: typeof parsed.fontSize === 'number' && FONT_SIZES.includes(parsed.fontSize) ? parsed.fontSize : DEFAULTS.fontSize,
      diarize: typeof parsed.diarize === 'boolean' ? parsed.diarize : DEFAULTS.diarize,
      sttModel: isSttModelId(parsed.sttModel) ? parsed.sttModel : DEFAULTS.sttModel,
    };
  } catch {
    return DEFAULTS;
  }
}

function subscribe(onStoreChange: () => void): () => void {
  window.addEventListener('storage', onStoreChange);
  window.addEventListener(EVENT, onStoreChange);
  return () => {
    window.removeEventListener('storage', onStoreChange);
    window.removeEventListener(EVENT, onStoreChange);
  };
}

function readRaw(): string {
  return localStorage.getItem(KEY) ?? '';
}

export function useDeskPreferences(): [DeskPreferences, (patch: Partial<DeskPreferences>) => void] {
  const raw = useSyncExternalStore(subscribe, readRaw, () => '');
  const value = parsePreferences(raw);
  const patch = (partial: Partial<DeskPreferences>) => {
    const current = parsePreferences(localStorage.getItem(KEY) ?? '');
    localStorage.setItem(KEY, JSON.stringify({ ...current, ...partial }));
    window.dispatchEvent(new Event(EVENT));
  };
  return [value, patch];
}
