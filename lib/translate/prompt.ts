import { CONTEXT_PAIRS, languageName, type ContextPair } from '@/lib/types';

const SYSTEM_PROMPT = `동시통역 자막. {target}만 출력. 설명·따옴표·접두어 금지.
- <context>는 참고만; 다시 번역하지 않음. <current>만 번역. 미완성 문장은 있는 만큼만.
- 숫자·날짜·통화·%·bp 유지. 용어집 역어 우선. 추임새(um/uh) 삭제.
- 원문이 이미 {target}이면 그대로.`;

const POLISH_PROMPT = `동시통역 자막 다듬기. {target}만 출력. 설명·따옴표·접두어 금지.
- <draft>는 DeepL 초안. <current>는 원문. <context>·용어집은 참고만.
- 초안을 맥락·용어·문체에 맞게 짧게 다듬어 교체본만 출력. 원문 재번역을 길게 쓰지 말 것.
- 숫자·날짜·통화·%·bp 유지. 추임새 삭제.`;

export function renderSystemPrompt(targetLang: string, style: 'da' | 'yo'): string {
  const body = SYSTEM_PROMPT.replaceAll('{target}', languageName(targetLang));
  if (targetLang === 'en') return `${body}\n문체: 짧은 영어 자막.`;
  const ending = style === 'yo' ? '~요' : '~다';
  return `${body}\n문체: 짧은 자막, 종결 ${ending}.`;
}

export function renderPolishSystemPrompt(targetLang: string, style: 'da' | 'yo'): string {
  const body = POLISH_PROMPT.replaceAll('{target}', languageName(targetLang));
  if (targetLang === 'en') return `${body}\n문체: 짧은 영어 자막.`;
  const ending = style === 'yo' ? '~요' : '~다';
  return `${body}\n문체: 짧은 자막, 종결 ${ending}.`;
}

export function renderGlossary(items: { src: string; tgt: string }[]): string {
  if (items.length === 0) return '';
  const lines = items.map((item) => {
    const src = item.src.replace(/\s+/g, ' ').trim();
    const tgt = item.tgt.replace(/\s+/g, ' ').trim();
    return `${src} → ${tgt}`;
  });
  return `<glossary>\n${lines.join('\n')}\n</glossary>`;
}

function renderContextBlock(context: ContextPair[]): string[] {
  const pairs = context.slice(-CONTEXT_PAIRS);
  if (pairs.length === 0) return [];
  const lines: string[] = [];
  pairs.forEach((pair, index) => {
    const number = index + 1;
    lines.push(`S${number}: ${pair.source}`);
    if (pair.translation) lines.push(`T${number}: ${pair.translation}`);
  });
  return ['<context>', lines.join('\n'), '</context>'];
}

export function renderUserTurn(input: {
  text: string;
  sourceLang: string;
  targetLang: string;
  context: ContextPair[];
  draft?: string;
}): string {
  const parts = [
    `<source_lang>${input.sourceLang || 'auto'}</source_lang>`,
    `<target_lang>${input.targetLang}</target_lang>`,
  ];
  parts.push(...renderContextBlock(input.context));
  if (input.draft?.trim()) parts.push(`<draft>${input.draft.trim()}</draft>`);
  parts.push(`<current>${input.text}</current>`);
  return parts.join('\n');
}
