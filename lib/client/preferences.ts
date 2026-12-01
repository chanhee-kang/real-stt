import { useSyncExternalStore } from 'react';
import type { DisplayMode, OutputMode, SourceKind, SttModelId } from '@/lib/types';
import { isSttModelId } from '@/lib/types';

const KEY = 'lt.settings';
const EVENT = 'lt-preferences';

const SOURCES: readonly SourceKind[] = ['mic', 'tab', 'system', 'dual', 'file'];
const MODES: readonly DisplayMode[] = ['both', 'translation', 'source'];
const FONT_SIZES = [14, 16, 18, 20];

export type CaptionDirection = 'to-ko' | 'ko-en';

export type DeskPreferences = {
  sourceKind: SourceKind;
  sourceLang: string;
  targetLang: string;
  displayMode: DisplayMode;
  fontSize: number;
  diarize: boolean;
  captionDirection: CaptionDirection;
  restoreSourceLang: string;
  restoreTargetLang: string;
  sttModel: SttModelId;
  outputMode: OutputMode;
};

const DEFAULTS: DeskPreferences = {
  sourceKind: 'mic',
  sourceLang: 'auto',
  targetLang: 'ko',
  displayMode: 'both',
  fontSize: 16,
  diarize: true,
  captionDirection: 'to-ko',
  restoreSourceLang: 'auto',
  restoreTargetLang: 'ko',
  sttModel: 'scribe_v3_live',
  outputMode: 'text',
};

function isCaptionDirection(value: unknown): value is CaptionDirection {
  return value === 'to-ko' || value === 'ko-en';
}

function languageCode(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 && value.length <= 16 ? value : fallback;
}

function parsePreferences(raw: string): DeskPreferences {
  if (!raw) return DEFAULTS;
  try {
    const parsed = JSON.parse(raw) as Partial<DeskPreferences>;
    const captionDirection = isCaptionDirection(parsed.captionDirection) ? parsed.captionDirection : DEFAULTS.captionDirection;
    const englishCaptions = captionDirection === 'ko-en';
    return {
      sourceKind: SOURCES.includes(parsed.sourceKind as SourceKind) ? parsed.sourceKind as SourceKind : DEFAULTS.sourceKind,
      sourceLang: englishCaptions ? 'ko' : languageCode(parsed.sourceLang, DEFAULTS.sourceLang),
      targetLang: englishCaptions ? 'en' : languageCode(parsed.targetLang, DEFAULTS.targetLang),
      displayMode: MODES.includes(parsed.displayMode as DisplayMode) ? parsed.displayMode as DisplayMode : DEFAULTS.displayMode,
      fontSize: typeof parsed.fontSize === 'number' && FONT_SIZES.includes(parsed.fontSize) ? parsed.fontSize : DEFAULTS.fontSize,
      diarize: typeof parsed.diarize === 'boolean' ? parsed.diarize : DEFAULTS.diarize,
      captionDirection,
      restoreSourceLang: languageCode(parsed.restoreSourceLang, DEFAULTS.restoreSourceLang),
      restoreTargetLang: languageCode(parsed.restoreTargetLang, DEFAULTS.restoreTargetLang),
      sttModel: isSttModelId(parsed.sttModel) ? parsed.sttModel : DEFAULTS.sttModel,
      outputMode: parsed.outputMode === 'voice' ? 'voice' : 'text',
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
