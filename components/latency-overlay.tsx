'use client';

import { collect, LATENCY_INTERVALS, percentile, type LatencySample } from '@/lib/metrics/stats';

function seconds(value: number | null): string {
  if (value == null) return '—';
  return `${(value / 1000).toFixed(2)}초`;
}

export function LatencyOverlay({ samples, onClose }: { samples: LatencySample[]; onClose: () => void }) {
  return (
    <aside className="fixed right-[max(0.75rem,env(safe-area-inset-right))] bottom-[max(5.5rem,calc(env(safe-area-inset-bottom)+5.5rem))] z-20 w-[min(22rem,calc(100vw-1.5rem-env(safe-area-inset-left)-env(safe-area-inset-right)))] max-h-[min(70dvh,28rem)] overflow-auto border border-line bg-paper p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">지연 계측</p>
          <p className="mt-1 text-[11px] leading-4 text-muted">p50 / p95 · POST /api/metrics로 보낸 표본 {samples.length}개</p>
        </div>
        <button type="button" onClick={onClose} className="inline-flex min-h-10 items-center px-2 text-xs text-muted">닫기</button>
      </div>
      <table className="mt-3 w-full text-left text-xs">
        <thead className="text-muted">
          <tr>
            <th className="py-1 font-medium">구간</th>
            <th className="py-1 font-medium">p50</th>
            <th className="py-1 font-medium">p95</th>
            <th className="py-1 font-medium">목표</th>
          </tr>
        </thead>
        <tbody>
          {LATENCY_INTERVALS.map((interval) => {
            const values = collect(samples, interval.key);
            return (
              <tr key={interval.key} className="border-t border-line tabular-nums">
                <td className="py-1.5 pr-2">{interval.label}</td>
                <td className="py-1.5">{seconds(percentile(values, 50))}</td>
                <td className="py-1.5">{seconds(percentile(values, 95))}</td>
                <td className="py-1.5 text-muted">{interval.target}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-3 text-[11px] leading-4 text-muted">
        partial은 입력 레벨이 올라간 시점부터, 발화 끝은 마지막 partial 시점부터 재는 개발용 근사치입니다. 실측 수용 기준은 API 키와 마이크가 있어야 합니다.
      </p>
    </aside>
  );
}
