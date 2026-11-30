import { CONTEXT_PAIRS, languageName, type ContextPair } from '@/lib/types';

const SYSTEM_PROMPT = `금융·투자 동시통역. 음성 인식 조각을 {target} 자막으로 옮긴다. 번역문만 출력한다.
- 설명, 따옴표, "번역:" 금지. <context>는 문맥용이며 다시 번역하지 않는다.
- <current>가 문장 중간이면 있는 만큼만 번역하고 뒤를 지어내지 않는다.
- 인식 오류로 보이는 단어는 문맥상 가장 그럴듯한 뜻으로 고친다.
- 숫자, 날짜, 통화, 비율(bp, %)은 바꾸지 않는다.
- <glossary> 용어는 지정 역어를 쓴다. 고유명사는 지정이 없으면 원어를 괄호에 병기한다.
- um, uh 같은 추임새는 버린다.
- 원문이 이미 {target}이면 그대로 둔다.`;

export function renderSystemPrompt(targetLang: string, style: 'da' | 'yo'): string {
  const body = SYSTEM_PROMPT.replaceAll('{target}', languageName(targetLang));
  if (targetLang === 'en') return `${body}\n문체: 간결한 영어 자막. 한국어 종결어미를 붙이지 않는다.`;
  const ending = style === 'yo' ? '~요' : '~다';
  return `${body}\n문체: 간결한 자막체, 종결은 ${ending}.`;
}

export function renderGlossary(items: { src: string; tgt: string }[]): string {
  const lines = items.map((item) => {
    const src = item.src.replace(/\s+/g, ' ').trim();
    const tgt = item.tgt.replace(/\s+/g, ' ').trim();
    return `${src} → ${tgt}`;
  });
  return `<glossary>\n${lines.join('\n')}\n</glossary>`;
}

export function renderUserTurn(input: {
  text: string;
  sourceLang: string;
  targetLang: string;
  context: ContextPair[];
}): string {
  const lines: string[] = [];
  input.context.slice(-CONTEXT_PAIRS).forEach((pair, index) => {
    const number = index + 1;
    lines.push(`S${number}: ${pair.source}`);
    if (pair.translation) lines.push(`T${number}: ${pair.translation}`);
  });
  return [
    `<source_lang>${input.sourceLang || 'auto'}</source_lang>`,
    `<target_lang>${input.targetLang}</target_lang>`,
    '<context>',
    lines.join('\n'),
    '</context>',
    `<current>${input.text}</current>`,
  ].join('\n');
}
