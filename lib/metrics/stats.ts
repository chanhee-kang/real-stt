export type LatencySample = {
  segmentId: number;
  sessionId?: string;
  chunkMs?: number;
  partialMs?: number;
  commitLagMs?: number;
  translateTtftMs?: number;
  totalMs?: number;
  committedAt?: number;
  firstTokenAt?: number;
};

export const LATENCY_INTERVALS = [
  { key: 'chunkMs', label: '오디오 청크 버퍼', target: '0.1초' },
  { key: 'partialMs', label: 'STT partial', target: '0.2–0.4초' },
  { key: 'commitLagMs', label: '발화 끝 → commit', target: '0.5–1.0초' },
  { key: 'translateTtftMs', label: 'commit → 번역 첫 토큰', target: '0.5초 이내' },
  { key: 'totalMs', label: '합계 (발화 끝 → 번역)', target: '약 1.5초' },
] as const;

export type LatencyKey = (typeof LATENCY_INTERVALS)[number]['key'];

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  const index = Math.min(sorted.length - 1, Math.max(0, rank));
  return sorted[index] ?? null;
}

export function collect(samples: LatencySample[], key: LatencyKey): number[] {
  return samples.flatMap((sample) => {
    const value = sample[key];
    return typeof value === 'number' && Number.isFinite(value) ? [value] : [];
  });
}
