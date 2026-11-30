'use client';

import { useEffect, useState } from 'react';
import type { RefObject } from 'react';

type FileStageProps = {
  videoRef: RefObject<HTMLVideoElement | null>;
  partial: boolean;
  overlaySource: string;
  overlayTranslation: string;
  overlaySpeaker?: string;
  onCodecError: (message: string | null) => void;
};

export function FileStage({ videoRef, partial, overlaySource, overlayTranslation, overlaySpeaker, onCodecError }: FileStageProps) {
  const [fileName, setFileName] = useState<string | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const lockRate = () => {
      if (video.playbackRate !== 1) video.playbackRate = 1;
    };
    video.addEventListener('ratechange', lockRate);
    return () => video.removeEventListener('ratechange', lockRate);
  }, [videoRef]);

  const onFile = (file: File) => {
    const video = videoRef.current;
    if (!video) return;
    const previous = video.dataset.objectUrl;
    if (previous) URL.revokeObjectURL(previous);
    const url = URL.createObjectURL(file);
    video.dataset.objectUrl = url;
    video.src = url;
    video.playbackRate = 1;
    setFileName(file.name);
    onCodecError(null);
  };

  return (
    <section className="flex min-h-0 flex-col gap-3 border-b border-line px-4 py-4 md:px-8 lg:border-r lg:border-b-0 lg:py-6 lg:pr-6 lg:pl-14">
      <div className="flex items-end justify-between gap-3">
        <label className="field">
          로컬 파일
          <input
            type="file"
            accept="video/*,audio/*"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onFile(file);
            }}
            className="file-pick"
          />
        </label>
        {fileName && <p className="max-w-[14rem] truncate text-xs text-muted">{fileName}</p>}
      </div>
      <div className="relative overflow-hidden bg-ink">
        <video
          ref={videoRef}
          controls
          playsInline
          preload="metadata"
          onError={() => onCodecError('이 브라우저는 파일의 코덱을 재생할 수 없습니다. H.264/AAC mp4를 사용하세요.')}
          className="aspect-video w-full bg-black"
        />
        <div className="pointer-events-none absolute inset-x-0 bottom-16 bg-ink px-3 py-2 text-paper">
          {!partial && overlaySpeaker && (
            <p className="mb-1 text-[0.6875rem] tracking-[0.08em] text-paper/70">{overlaySpeaker}</p>
          )}
          {overlayTranslation && (
            <p className="font-text text-base leading-snug">{overlayTranslation}</p>
          )}
          <p className={partial || !overlayTranslation ? 'text-sm italic text-paper/70' : 'mt-1 text-xs text-paper/70'}>
            {overlaySource || '자막이 여기 표시됩니다'}
          </p>
        </div>
      </div>
      <p className="text-xs leading-5 text-muted">
        재생 속도는 1배속으로 고정됩니다. 일시정지는 음성 전송을 멈추고, 탐색은 진행 중인 문장을 확정합니다. 파일은 서버로 올라가지 않습니다.
      </p>
    </section>
  );
}
