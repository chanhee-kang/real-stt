'use client';

import { useEffect, useRef, useState } from 'react';
import { formatClock } from '@/lib/export/srt';
import { speakerMark } from '@/lib/stt/speakers';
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
  const scrollerRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !stickRef.current) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [segments]);

  const onScroll = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const stuck = distance < 48;
    stickRef.current = stuck;
    setPaused(!stuck);
  };

  const resume = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    stickRef.current = true;
    setPaused(false);
    scroller.scrollTop = scroller.scrollHeight;
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollerRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-4 md:px-8 md:py-8 lg:px-14"
      >
        <StageLine stage={stage} liveLabel={liveLabel} detail={detail} hasText={segments.length > 0} />
        {segments.length === 0 && stage !== 'error' && stage !== 'reconnecting' ? (
          <div className="flex min-h-[8rem] flex-1 flex-col justify-center md:min-h-[16rem]">
            {stage === 'listening' ? (
              <>
                <p className="text-sm text-muted">{liveLabel}</p>
                <p className="mt-2 text-[1.35rem] leading-relaxed text-ink">듣고 있습니다.</p>
                <p className="mt-2 text-sm text-muted">말이 확정되면 자막이 여기에 붙습니다.</p>
              </>
            ) : (
              <p className="max-w-md text-[1.35rem] leading-relaxed text-muted">
                녹음 버튼으로 받아쓰기를 시작하세요.
              </p>
            )}
          </div>
        ) : segments.length === 0 ? null : (
          <div className="max-w-[40rem]">
            {segments.map((segment) => (
              <SegmentRow
                key={segment.id}
                segment={segment}
                mode={mode}
                fontSize={fontSize}
                fileMode={fileMode}
                onRetry={onRetry}
                onSeek={onSeek}
              />
            ))}
          </div>
        )}
      </div>
      {paused && (
        <button
          type="button"
          onClick={resume}
          className="solid absolute bottom-4 left-1/2 min-h-11 -translate-x-1/2 touch-manipulation"
        >
          최신 자막으로
        </button>
      )}
    </div>
  );
}

function StageLine({
  stage,
  liveLabel,
  detail,
  hasText,
}: {
  stage: Stage;
  liveLabel: string;
  detail: string | null;
  hasText: boolean;
}) {
  if (stage === 'reading' || (stage === 'empty' && !hasText)) return null;
  if (stage === 'listening') {
    const connecting = liveLabel !== '녹음 중';
    return (
      <p className={`status-chip ${connecting ? 'is-connecting' : 'is-recording'} mb-6`}>
        {connecting ? liveLabel : '녹음 중'}
      </p>
    );
  }
  if (stage === 'reconnecting') {
    return <p className="note is-error mb-4">{detail ? `다시 연결 중. ${detail}` : '다시 연결 중'}</p>;
  }
  if (stage === 'error') {
    return <p className="note is-error mb-4">{detail || '오류'}</p>;
  }
  return null;
}

function SegmentRow({
  segment,
  mode,
  fontSize,
  fileMode,
  onRetry,
  onSeek,
}: {
  segment: Segment;
  mode: DisplayMode;
  fontSize: number;
  fileMode: boolean;
  onRetry: (segmentId: number) => void;
  onSeek: (seconds: number) => void;
}) {
  const partial = segment.status === 'partial';
  const showSource = mode !== 'translation' || partial;
  const showTranslation = mode !== 'source' && !partial && (segment.translatedText || segment.status === 'failed');
  const mark = !partial && segment.speaker ? speakerMark(segment.speaker) : null;

  return (
    <article className="segment flex items-start gap-3" style={{ fontSize }}>
      {mark ? (
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full text-xs font-medium text-white" style={{ background: mark.color }} aria-hidden="true">{mark.initial}</span>
      ) : (
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full text-xs font-medium text-white invisible" aria-hidden="true">·</span>
      )}
      <div className="min-w-0 flex-1">
        {!partial && segment.speaker && <p className="speaker-line">{segment.speaker}</p>}
        {showSource && (
          <p className={partial ? 'partial-line' : 'source-line'}>
            {segment.sourceText}
          </p>
        )}
        {showTranslation && (
          <p className="translation-line">{segment.translatedText}</p>
        )}
        {!partial && segment.status === 'translating' && !segment.translatedText && (
          <p className="mt-[0.35em] text-[0.82em] text-muted">번역 중</p>
        )}
        {segment.status === 'failed' && (
          <div className="mt-2">
            <p className="text-xs text-record">{segment.errorMessage || '번역에 실패했습니다.'}</p>
            <button
              type="button"
              onClick={() => onRetry(segment.id)}
              className="mt-1 text-xs text-record"
            >
              다시 시도
            </button>
          </div>
        )}
        {fileMode && !partial && typeof segment.mediaTime === 'number' && (
          <button
            type="button"
            onClick={() => onSeek(segment.mediaTime ?? 0)}
            className="mt-2 text-xs text-muted underline-offset-2 hover:underline"
          >
            {formatClock(segment.mediaTime)}으로 이동
          </button>
        )}
      </div>
    </article>
  );
}
