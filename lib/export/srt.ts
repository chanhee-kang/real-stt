import type { Segment } from '@/lib/types';

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

export function formatSrtTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const totalMs = Math.round(clamped * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const millis = totalMs % 1000;
  return `${pad(hours)}:${pad(minutes)}:${pad(secs)},${pad(millis, 3)}`;
}

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  return `${minutes}:${pad(secs)}`;
}

function cueStart(segment: Segment, sessionStartedAt: number, fileMode: boolean): number {
  if (fileMode && typeof segment.mediaTime === 'number') return Math.max(0, segment.mediaTime);
  if (segment.committedAt) return Math.max(0, (segment.committedAt - sessionStartedAt) / 1000);
  return Math.max(0, (segment.startedAt - sessionStartedAt) / 1000);
}

export function toSrt(segments: Segment[], input: { fileMode: boolean; sessionStartedAt: number }): string {
  const rows = segments.filter((segment) => segment.status !== 'partial' && segment.sourceText.trim().length > 2);
  const blocks = rows.map((segment, index) => {
    const start = cueStart(segment, input.sessionStartedAt, input.fileMode);
    const next = rows[index + 1];
    const nextStart = next ? cueStart(next, input.sessionStartedAt, input.fileMode) : undefined;
    const end = nextStart != null && nextStart > start + 0.3 ? nextStart : start + 3;
    const translation = segment.translatedText.trim();
    const source = segment.sourceText.trim();
    const speaker = segment.speaker ? `${segment.speaker}\n` : '';
    const body = translation ? `${speaker}${translation}\n${source}` : `${speaker}${source}`;
    return `${index + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${body}`;
  });
  return `${blocks.join('\n\n')}\n`;
}
