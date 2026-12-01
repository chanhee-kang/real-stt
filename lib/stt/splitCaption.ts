import { MAX_CAPTION_CHARS } from '@/lib/types';

const SENTENCE_BREAK = /[.!?。！？…]+["'”’)\]」』]*|\n+/g;
const CLAUSE_BREAK = /[,;:、，；：—–-]+\s*|\s+[–—-]\s+/g;
const SPACE_BREAK = /\s+/g;

/**
 * Split a long committed/partial line into caption-sized pieces without dropping characters.
 * Joining the returned pieces with '' reconstructs `text.trim()`.
 */
export function splitCaptionText(text: string, maxChars = MAX_CAPTION_CHARS): string[] {
  const source = text.trim();
  if (!source) return [];
  const limit = Math.max(24, Math.floor(maxChars));
  if (source.length <= limit) return [source];

  const pieces: string[] = [];
  let start = 0;
  while (start < source.length) {
    const remaining = source.length - start;
    if (remaining <= limit) {
      pieces.push(source.slice(start));
      break;
    }
    const window = source.slice(start, start + limit);
    let cut = lastBreakEnd(window, SENTENCE_BREAK);
    if (cut < minUsefulCut(limit)) cut = lastBreakEnd(window, CLAUSE_BREAK);
    if (cut < minUsefulCut(limit)) cut = lastBreakEnd(window, SPACE_BREAK);
    if (cut < 1) cut = limit;
    pieces.push(source.slice(start, start + cut));
    start += cut;
  }
  return pieces.filter((piece) => piece.length > 0);
}

function minUsefulCut(limit: number): number {
  return Math.min(32, Math.max(12, Math.floor(limit * 0.28)));
}

function lastBreakEnd(window: string, pattern: RegExp): number {
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  let best = -1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(window)) != null) {
    const end = match.index + match[0].length;
    if (end > 0 && end < window.length) best = end;
  }
  return best;
}
