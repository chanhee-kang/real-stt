'use client';

import { useState } from 'react';
import type { GuideKind } from '@/lib/types';

type ShareGuideProps = {
  kind: GuideKind;
  onClose: () => void;
};

export function ShareGuide({ kind, onClose }: ShareGuideProps) {
  const [platform] = useState<'unknown' | 'windows' | 'macos' | 'other'>(() => {
    if (typeof navigator === 'undefined') return 'unknown';
    const agent = navigator.userAgent;
    if (/Win/i.test(agent)) return 'windows';
    if (/Mac/i.test(agent)) return 'macos';
    return 'other';
  });

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-ink/40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:items-center sm:p-4" role="presentation">
      <div role="dialog" aria-modal="true" aria-labelledby="share-guide-title" className="max-h-[min(88dvh,40rem)] w-full max-w-lg overflow-y-auto border border-line bg-paper p-5">
        <h2 id="share-guide-title" className="font-text text-xl font-normal md:text-2xl">
          {kind === 'tab' && '탭 오디오가 필요합니다'}
          {kind === 'system' && '시스템 오디오가 필요합니다'}
          {kind === 'browser' && '이 브라우저는 1차에서 지원하지 않습니다'}
        </h2>
        {kind === 'tab' && <TabGuide />}
        {kind === 'system' && <SystemGuide platform={platform} />}
        {kind === 'browser' && (
          <p className="mt-3 text-sm leading-6 text-ink/80">
            Safari·Firefox·iPhone·iPad에서는 탭·시스템 오디오 API가 없어 녹음이 마이크로만 진행됩니다. 노트북 재생음·회의 앱 소리는 Windows/macOS의 Chrome 또는 Edge에서 녹음을 누르면 바로 열리는 공유 창으로 들으세요.
          </p>
        )}
        <button type="button" onClick={onClose} className="solid mt-6 min-h-11 w-full touch-manipulation sm:w-auto">
          닫기
        </button>
      </div>
    </div>
  );
}

function TabGuide() {
  return (
    <div className="mt-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm leading-6 text-ink/80">
        <li>다른 탭에서 영상·회의 탭을 재생합니다.</li>
        <li>공유 창에서 Chrome 탭을 고릅니다. 번역기 탭은 목록에서 빠집니다.</li>
        <li>아래 그림처럼 탭 오디오 공유를 켭니다.</li>
      </ol>
      <div className="mt-4 border border-line p-4">
        <p className="text-sm font-medium text-ink">공유할 항목 선택</p>
        <div className="mt-3 flex gap-2 text-xs">
          <span className="border border-line px-2 py-1">전체 화면</span>
          <span className="border border-line px-2 py-1">창</span>
          <span className="bg-ink px-2 py-1 text-paper">Chrome 탭</span>
        </div>
        <div className="mt-3 border border-line px-3 py-2 text-sm">Conference keynote — YouTube</div>
        <div className="mt-3 flex items-center gap-2 border-l-2 border-accent px-3 py-2 text-sm">
          <span className="inline-block h-3 w-3 bg-accent" />
          탭 오디오 공유
        </div>
        <p className="mt-2 text-xs text-accent">이 항목을 켜야 소리가 전달됩니다.</p>
      </div>
    </div>
  );
}

function SystemGuide({ platform }: { platform: string }) {
  return (
    <div className="mt-4 space-y-3 text-sm leading-6 text-ink/80">
      <p>
        녹음을 누를 때마다 공유 창이 열립니다. 노트북 스피커·Zoom·Teams·로컬 동영상 재생음을 들으려면
        전체 화면을 고르고 시스템 오디오 공유를 켜세요. 창만 고르면 스피커 소리가 안 들어옵니다.
        공유를 취소하면 마이크로만 녹음합니다. 영상 트랙은 받은 뒤 바로 끄고 소리만 전사합니다.
      </p>
      <div className="border border-line p-4 text-ink">
        <p className="text-sm font-medium">공유할 항목 선택</p>
        <div className="mt-3 flex gap-2 text-xs">
          <span className="bg-ink px-2 py-1 text-paper">전체 화면</span>
          <span className="border border-line px-2 py-1">창</span>
          <span className="border border-line px-2 py-1">Chrome 탭</span>
        </div>
        <div className="mt-3 flex items-center gap-2 border-l-2 border-accent px-3 py-2 text-sm">
          <span className="inline-block h-3 w-3 bg-accent" />
          시스템 오디오 공유
        </div>
        <p className="mt-2 text-xs text-accent">Also share system audio / Share system audio 를 켜야 합니다.</p>
      </div>
      {platform === 'windows' && (
        <p>Windows Chrome/Edge에서는 전체 화면 + 시스템 오디오로 Zoom·브라우저 재생음을 받을 수 있습니다. 내 목소리까지 따로 쓰려면 입력에서 마이크+시스템을 고르세요.</p>
      )}
      {platform === 'macos' && (
        <p>
          macOS는 최신 macOS·Chrome/Edge에서 전체 화면 + 시스템 오디오가 되는 경우가 있습니다.
          안 되면 설정 &gt; 개인정보 보호 및 보안 &gt; 화면 기록에서 브라우저를 허용하거나,
          BlackHole 같은 가상 오디오 장치를 설치한 뒤 입력 소스를 마이크로 바꾸고 그 장치를 고르세요.
        </p>
      )}
      {platform !== 'windows' && platform !== 'macos' && (
        <p>운영체제별 지원이 다릅니다. 소리가 없으면 가상 오디오 장치를 마이크로 선택하는 방법을 사용하세요.</p>
      )}
    </div>
  );
}
