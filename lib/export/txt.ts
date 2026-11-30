import type { Segment } from '@/lib/types';

export type TxtVariant = 'source' | 'translation' | 'bilingual';

export function toTxt(segments: Segment[], variant: TxtVariant): string {
  const rows = segments.filter((segment) => segment.status !== 'partial' && segment.sourceText.trim());
  if (variant === 'source') {
    return `${rows.map((row) => `${row.speaker ? `${row.speaker}: ` : ''}${row.sourceText.trim()}`).join('\n\n')}\n`;
  }
  if (variant === 'translation') {
    return `${rows.map((row) => (row.translatedText.trim() || row.sourceText.trim())).join('\n\n')}\n`;
  }
  const body = rows.map((row, index) => {
    const speaker = row.speaker ? `${row.speaker}\n` : '';
    return `[${index + 1}]\n${speaker}원문: ${row.sourceText.trim()}\n번역: ${row.translatedText.trim()}`;
  });
  return `${body.join('\n\n')}\n`;
}
