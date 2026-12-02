import { create } from 'zustand';
import type { Segment, SourceKind } from '@/lib/types';

type CommitInput = {
  sourceId: SourceKind;
  lane: string;
  text: string;
  lang?: string;
  mediaTime?: number;
  at: number;
  speaker?: string;
  speakerId?: string;
  usePartial: boolean;
  afterId?: number;
};

type PartialInput = {
  sourceId: SourceKind;
  lane: string;
  text: string;
  lang?: string;
  mediaTime?: number;
};

type SegmentState = {
  segments: Segment[];
  nextId: number;
  reset: () => void;
  hydrate: (segments: Segment[]) => void;
  upsertPartial: (input: PartialInput) => void;
  commitText: (input: CommitInput) => Segment | null;
  dropPartial: (lane?: string) => void;
  remapSpeaker: (fromId: string, toId: string, label: string) => void;
  patch: (id: number, partial: Partial<Segment>) => void;
  appendTranslation: (id: number, delta: string) => void;
  replaceTranslation: (id: number, text: string) => void;
  setTranslation: (id: number, text: string) => void;
  markFailed: (id: number, message: string) => void;
};

function findPartial(segments: Segment[], lane: string): { segment: Segment; index: number } | undefined {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment.status === 'partial' && (segment.lane ?? 'single') === lane) return { segment, index };
  }
  return undefined;
}

export const useSegmentStore = create<SegmentState>((set, get) => ({
  segments: [],
  nextId: 1,
  reset: () => set({ segments: [], nextId: 1 }),
  hydrate: (segments) => set({
    segments,
    nextId: segments.reduce((max, segment) => Math.max(max, segment.id), 0) + 1,
  }),
  upsertPartial: ({ sourceId, lane, text, lang, mediaTime }) => {
    if (!text.trim()) return;
    const state = get();
    const current = findPartial(state.segments, lane);
    if (current) {
      const updated: Segment = {
        ...current.segment,
        sourceText: text,
        lang: lang ?? current.segment.lang,
        mediaTime: mediaTime ?? current.segment.mediaTime,
      };
      const segments = state.segments.slice();
      segments[current.index] = updated;
      set({ segments });
      return;
    }
    const created: Segment = {
      id: state.nextId,
      sourceId,
      lane,
      status: 'partial',
      sourceText: text,
      translatedText: '',
      lang,
      startedAt: Date.now(),
      mediaTime,
    };
    set({ segments: [...state.segments, created], nextId: state.nextId + 1 });
  },
  commitText: ({ sourceId, lane, text, lang, mediaTime, at, speaker, speakerId, usePartial, afterId }) => {
    const cleaned = text.trim();
    const state = get();
    const segments = state.segments;
    const located = usePartial ? findPartial(segments, lane) : undefined;
    const previous = [...segments].reverse().find((segment) => segment.status !== 'partial' && (segment.lane ?? 'single') === lane);
    if (cleaned.length <= 2) {
      if (located) {
        const next = segments.slice();
        next.splice(located.index, 1);
        set({ segments: next });
      }
      return null;
    }
    if (
      previous
      && previous.sourceText.trim() === cleaned
      && (previous.speakerId ?? '') === (speakerId ?? '')
      && (previous.speaker ?? '') === (speaker ?? '')
    ) {
      if (located) {
        const next = segments.slice();
        next.splice(located.index, 1);
        set({ segments: next });
      }
      return null;
    }
    if (located) {
      const committed: Segment = {
        ...located.segment,
        sourceId,
        lane,
        sourceText: cleaned,
        status: 'committed',
        lang: lang ?? located.segment.lang,
        mediaTime: mediaTime ?? located.segment.mediaTime,
        committedAt: at,
        speaker,
        speakerId,
      };
      const next = segments.slice();
      next[located.index] = committed;
      set({ segments: next });
      return committed;
    }
    const created: Segment = {
      id: state.nextId,
      sourceId,
      lane,
      status: 'committed',
      sourceText: cleaned,
      translatedText: '',
      lang,
      startedAt: at,
      committedAt: at,
      mediaTime,
      speaker,
      speakerId,
    };
    if (afterId != null) {
      const index = segments.findIndex((segment) => segment.id === afterId);
      if (index >= 0) {
        const next = segments.slice();
        next.splice(index + 1, 0, created);
        set({ segments: next, nextId: state.nextId + 1 });
        return created;
      }
    }
    set({ segments: [...segments, created], nextId: state.nextId + 1 });
    return created;
  },
  dropPartial: (lane) => {
    const segments = get().segments;
    if (!lane) {
      set({ segments: segments.filter((segment) => segment.status !== 'partial') });
      return;
    }
    const located = findPartial(segments, lane);
    if (!located) return;
    const next = segments.slice();
    next.splice(located.index, 1);
    set({ segments: next });
  },
  remapSpeaker: (fromId, toId, label) => {
    set({
      segments: get().segments.map((segment) => (
        segment.speakerId === fromId ? { ...segment, speakerId: toId, speaker: label } : segment
      )),
    });
  },
  patch: (id, partial) => {
    set({
      segments: get().segments.map((segment) => (segment.id === id ? { ...segment, ...partial } : segment)),
    });
  },
  appendTranslation: (id, delta) => {
    set({
      segments: get().segments.map((segment) => {
        if (segment.id !== id) return segment;
        const status = segment.status === 'committed' || segment.status === 'partial' ? 'translating' : segment.status;
        return { ...segment, status, translatedText: segment.translatedText + delta };
      }),
    });
  },
  replaceTranslation: (id, text) => {
    set({
      segments: get().segments.map((segment) => {
        if (segment.id !== id) return segment;
        const status = segment.status === 'done' ? 'done' : 'translating';
        return { ...segment, status, translatedText: text, errorMessage: undefined };
      }),
    });
  },
  setTranslation: (id, text) => {
    set({
      segments: get().segments.map((segment) => (
        segment.id === id ? { ...segment, translatedText: text, status: 'done', errorMessage: undefined } : segment
      )),
    });
  },
  markFailed: (id, message) => {
    set({
      segments: get().segments.map((segment) => (
        segment.id === id ? { ...segment, status: 'failed', errorMessage: message } : segment
      )),
    });
  },
}));

export function selectPartial(segments: Segment[], lane?: string): Segment | undefined {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment.status !== 'partial') continue;
    if (!lane || (segment.lane ?? 'single') === lane) return segment;
  }
  return undefined;
}

export function selectPartials(segments: Segment[]): Segment[] {
  return segments.filter((segment) => segment.status === 'partial');
}
