export function cleanTranslation(raw: string, source: string): string {
  let text = raw.trim();
  text = text.replace(/^번역\s*[:：]\s*/i, '');
  text = text.replace(/^["“”']+/, '').replace(/["“”']+$/, '').trim();
  if (!text || text === source.trim()) return source.trim();
  return text;
}
