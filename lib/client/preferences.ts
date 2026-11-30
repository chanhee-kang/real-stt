import { useSyncExternalStore } from 'react';
import type { DisplayMode, SourceKind } from '@/lib/types';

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
};

const DEFAULTS: DeskPreferences = {
  sourceKind: 'mic',
  sourceLang: 'auto',
  targetLang: 'ko',
  displayMode: 'both',
  fontSize: 16,
  diarize: true,
};

function parsePreferences(raw: string): DeskPreferences {
  if (!raw) return DEFAULTS;
  try {
    const parsed = JSON.parse(raw) as Partial<DeskPreferences>;
    return {
      sourceKind: SOURCES.includes(parsed.sourceKind as SourceKind) ? parsed.sourceKind as SourceKind : DEFAULTS.sourceKind,
      sourceLang: typeof parsed.sourceLang === 'string' && parsed.sourceLang.length <= 16 ? parsed.sourceLang : DEFAULTS.sourceLang,
      targetLang: typeof parsed.targetLang === 'string' && parsed.targetLang.length <= 16 ? parsed.targetLang : DEFAULTS.targetLang,
      displayMode: MODES.includes(parsed.displayMode as DisplayMode) ? parsed.displayMode as DisplayMode : DEFAULTS.displayMode,
      fontSize: typeof parsed.fontSize === 'number' && FONT_SIZES.includes(parsed.fontSize) ? parsed.fontSize : DEFAULTS.fontSize,
      diarize: typeof parsed.diarize === 'boolean' ? parsed.diarize : DEFAULTS.diarize,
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
