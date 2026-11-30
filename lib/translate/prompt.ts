import type { ContextPair } from '@/lib/types';
import { languageName } from '@/lib/types';

const SYSTEM_PROMPT = `당신은 금융·투자 분야 동시통역사다. 음성 인식으로 들어온 원문 한 조각을 {target} 자막으로 번역한다.
규칙:
1. 번역문만 출력한다. 설명, 따옴표, 원문 반복, "번역:" 같은 머리말을 붙이지 않는다.
2. <context>는 직전 문장들이다. 문맥 파악에만 쓰고 다시 번역하지 않는다.
3. <current>가 문장 중간에서 끊긴 조각이면, 있는 만큼만 자연스럽게 번역한다. 뒷부분을 지어내지 않는다.
4. 음성 인식 오류로 보이는 단어는 문맥상 가장 그럴듯한 뜻으로 번역한다.
5. 숫자, 날짜, 통화, 비율(bp, %)은 절대 바꾸지 않는다.
6. <glossary>에 있는 용어는 반드시 지정된 역어를 쓴다. 고유명사는 지정이 없으면 원어를 괄호에 병기한다.
7. "um", "uh" 같은 추임새는 버리고, 문체는 간결한 자막체(~다/~요 중 설정값)로 한다.
8. 원문이 이미 {target}이면 그대로 출력한다.`;

export function renderSystemPrompt(targetLang: string, style: 'da' | 'yo'): string {
  const target = languageName(targetLang);
  if (targetLang !== 'en') {
    const ending = style === 'yo' ? '~요' : '~다';
    return `${SYSTEM_PROMPT.replaceAll('{target}', target)}\n문체 설정: 간결한 자막체, 종결은 ${ending}.`;
  }
  const prompt = SYSTEM_PROMPT
    .replace('문체는 간결한 자막체(~다/~요 중 설정값)로 한다.', '문체는 간결한 영어 자막으로 한다.')
    .replaceAll('{target}', target);
  return `${prompt}\n문체 설정: 간결한 영어 자막. 한국어 종결어미를 붙이지 않는다.`;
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
  input.context.slice(-5).forEach((pair, index) => {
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
