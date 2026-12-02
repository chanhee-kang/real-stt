'use client';

import { useEffect, useRef, useState, type UIEvent } from 'react';
import { formatClock } from '@/lib/export/srt';
import type { DisplayMode, Segment } from '@/lib/types';

type Stage = 'empty' | 'listening' | 'reconnecting' | 'error' | 'reading';

type TranscriptPaneProps = {
  segments: Segment[];
  mode: DisplayMode;
  fontSize: number;
  fileMode: boolean;
  stage: Stage;
  liveLabel: string;
  detail: string | null;
  onRetry: (segmentId: number) => void;
  onSeek: (seconds: number) => void;
};

function canScroll(node: HTMLDivElement | null): node is HTMLDivElement {
  return Boolean(node && node.isConnected && node.clientHeight > 0);
}

function scrollNodesToLatest(
  nodes: Array<HTMLDivElement | null>,
  ignoreScrollRef: { current: boolean },
): void {
  ignoreScrollRef.current = true;
  for (const scroller of nodes) {
    if (!canScroll(scroller)) continue;
    try {
      scroller.scrollTop = scroller.scrollHeight;
    } catch {
      // Detached or mid-layout nodes can throw in some WebKit builds.
    }
  }
  requestAnimationFrame(() => {
    ignoreScrollRef.current = false;
  });
}

export function TranscriptPane({
  segments,
  mode,
  fontSize,
  fileMode,
  stage,
  liveLabel,
  detail,
  onRetry,
  onSeek,
}: TranscriptPaneProps) {
  const sourceRef = useRef<HTMLDivElement>(null);
  const translationRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const ignoreScrollRef = useRef(false);
  const [paused, setPaused] = useState(false);
  const split = mode === 'both';
  const showSourcePane = mode !== 'translation';
  const showTranslationPane = mode !== 'source';

  // New recording / empty desk: re-stick and clear the "paused" chip.
  useEffect(() => {
    if (stage !== 'listening' && stage !== 'empty') return;
    stickRef.current = true;
    setPaused(false);
    const frame = requestAnimationFrame(() => {
      scrollNodesToLatest([sourceRef.current, translationRef.current], ignoreScrollRef);
    });
    return () => cancelAnimationFrame(frame);
  }, [stage]);

  useEffect(() => {
    if (!stickRef.current) return;
    const frame = requestAnimationFrame(() => {
      scrollNodesToLatest([sourceRef.current, translationRef.current], ignoreScrollRef);
    });
    return () => cancelAnimationFrame(frame);
  }, [segments, mode, showSourcePane, showTranslationPane]);

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    if (ignoreScrollRef.current) return;
    const scroller = event.currentTarget;
    if (!canScroll(scroller)) return;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const stuck = distance < 48;
    stickRef.current = stuck;
    setPaused(!stuck);
  };

  const resume = () => {
    stickRef.current = true;
    setPaused(false);
    scrollNodesToLatest([sourceRef.current, translationRef.current], ignoreScrollRef);
  };

  const emptyCopy = stage === 'listening'
    ? { title: liveLabel === '녹음 중' ? '듣고 있습니다' : liveLabel, body: '말이 확정되면 원문과 번역이 여기에 붙습니다.' }
    : { title: '녹음을 시작하세요', body: '해외 회의·뉴스 음성을 받아쓰고 바로 번역합니다.' };

  return (
    <div className="transcript-shell">
      {(stage === 'error' || stage === 'reconnecting') && (
        <p className="note is-error mb-2 shrink-0">
          {stage === 'reconnecting'
            ? (detail ? `다시 연결 중. ${detail}` : '다시 연결 중')
            : (detail || '오류')}
        </p>
      )}
      <div className={`transcript-board ${split ? 'is-split' : ''}`}>
        {showSourcePane && (
          <section className="transcript-pane-card">
            <header className="transcript-pane-head">
              <span>원문</span>
              {stage === 'listening' && <span className="status-chip is-recording">{liveLabel}</span>}
            </header>
            <div ref={sourceRef} onScroll={onScroll} className="transcript-pane-scroll" style={{ fontSize }}>
              {segments.length === 0 ? (
                <div className="transcript-empty">
                  <strong>{emptyCopy.title}</strong>
                  <p>{emptyCopy.body}</p>
                </div>
              ) : segments.map((segment) => (
                <SourceBlock
                  key={`src-${segment.id}`}
                  segment={segment}
                  fileMode={fileMode}
                  onSeek={onSeek}
                />
              ))}
            </div>
          </section>
        )}
        {showTranslationPane && (
          <section className="transcript-pane-card">
            <header className="transcript-pane-head">
              <span>번역</span>
            </header>
            <div ref={translationRef} onScroll={onScroll} className="transcript-pane-scroll" style={{ fontSize }}>
              {segments.length === 0 ? (
                <div className="transcript-empty">
                  <strong>{stage === 'listening' ? '번역 대기' : '번역본'}</strong>
                  <p>확정된 문장이 번역되면 이 칸에 표시됩니다.</p>
                </div>
              ) : segments.map((segment) => (
                <TranslationBlock
                  key={`tr-${segment.id}`}
                  segment={segment}
                  onRetry={onRetry}
                />
              ))}
            </div>
          </section>
        )}
      </div>
      {paused && (
        <button type="button" onClick={resume} className="app-btn app-btn-primary absolute bottom-4 left-1/2 z-[1] -translate-x-1/2">
          최신 자막으로
        </button>
      )}
    </div>
  );
}

function SourceBlock({
  segment,
  fileMode,
  onSeek,
}: {
  segment: Segment;
  fileMode: boolean;
  onSeek: (seconds: number) => void;
}) {
  const partial = segment.status === 'partial';
  return (
    <article className="segment-block">
      {!partial && segment.speaker && <p className="speaker-line">{segment.speaker}</p>}
      <p className={partial ? 'partial-line' : 'source-line'}>{segment.sourceText}</p>
      {fileMode && !partial && typeof segment.mediaTime === 'number' && (
        <button
          type="button"
          onClick={() => onSeek(segment.mediaTime ?? 0)}
          className="mt-2 text-xs text-muted underline-offset-2 hover:underline"
        >
          {formatClock(segment.mediaTime)}으로 이동
        </button>
      )}
    </article>
  );
}

function TranslationBlock({
  segment,
  onRetry,
}: {
  segment: Segment;
  onRetry: (segmentId: number) => void;
}) {
  const partial = segment.status === 'partial';
  if (partial) {
    return (
      <article className="segment-block">
        <p className="partial-line">번역 대기…</p>
      </article>
    );
  }
  return (
    <article className="segment-block">
      {segment.speaker && <p className="speaker-line">{segment.speaker}</p>}
      {segment.translatedText ? (
        <p className="translation-line">{segment.translatedText}</p>
      ) : segment.status === 'translating' || segment.status === 'committed' ? (
        <p className="partial-line">번역 중</p>
      ) : segment.status === 'failed' ? (
        <div>
          <p className="text-xs text-record">{segment.errorMessage || '번역에 실패했습니다.'}</p>
          <button type="button" onClick={() => onRetry(segment.id)} className="mt-1 text-xs text-record">
            다시 시도
          </button>
        </div>
      ) : (
        <p className="partial-line">—</p>
      )}
    </article>
  );
}
