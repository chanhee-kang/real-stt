const FREE_URL = 'https://api-free.deepl.com/v2/translate';
const PRO_URL = 'https://api.deepl.com/v2/translate';

const TARGET_LANG: Record<string, string> = {
  en: 'EN',
  ko: 'KO',
  ja: 'JA',
  zh: 'ZH',
  es: 'ES',
  fr: 'FR',
  de: 'DE',
};

const SOURCE_LANG: Record<string, string> = {
  en: 'EN',
  ko: 'KO',
  ja: 'JA',
  zh: 'ZH',
  es: 'ES',
  fr: 'FR',
  de: 'DE',
};

export class DeepLError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'DeepLError';
    this.status = status;
  }
}

function deeplEndpoints(apiKey: string): string[] {
  // Free keys end with :fx — try free first. Pro keys try pro then free.
  if (apiKey.endsWith(':fx')) return [FREE_URL, PRO_URL];
  return [PRO_URL, FREE_URL];
}

export function mapDeepLTargetLang(code: string): string | null {
  return TARGET_LANG[code.toLowerCase()] ?? null;
}

export function mapDeepLSourceLang(code: string | undefined): string | undefined {
  if (!code || code === 'auto') return undefined;
  return SOURCE_LANG[code.toLowerCase()];
}

type DeepLTranslateInput = {
  apiKey: string;
  text: string;
  sourceLang?: string;
  targetLang: string;
  context?: string;
  signal?: AbortSignal;
};

type DeepLResponse = {
  translations?: { text?: string; detected_source_language?: string }[];
  message?: string;
};

export async function translateWithDeepL(input: DeepLTranslateInput): Promise<string> {
  const target = mapDeepLTargetLang(input.targetLang);
  if (!target) throw new DeepLError(`DeepL이 지원하지 않는 번역 언어입니다: ${input.targetLang}`);
  const source = mapDeepLSourceLang(input.sourceLang);
  const payload: Record<string, unknown> = {
    text: [input.text],
    target_lang: target,
  };
  if (source) payload.source_lang = source;
  if (input.context?.trim()) payload.context = input.context.trim().slice(0, 2000);

  let lastError: DeepLError | null = null;
  for (const url of deeplEndpoints(input.apiKey)) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `DeepL-Auth-Key ${input.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: input.signal,
      });
      const body = await response.json().catch(() => ({})) as DeepLResponse;
      if (!response.ok) {
        const detail = typeof body.message === 'string' ? body.message.slice(0, 160) : '';
        lastError = new DeepLError(
          detail || `DeepL 번역 실패 (${response.status})`,
          response.status,
        );
        // Wrong host for key type — try the other endpoint.
        if (response.status === 403 || response.status === 404) continue;
        throw lastError;
      }
      const text = body.translations?.[0]?.text?.trim();
      if (!text) throw new DeepLError('DeepL 번역 결과가 비어 있습니다.');
      return text;
    } catch (error) {
      if (error instanceof DeepLError) {
        lastError = error;
        if (error.status === 403 || error.status === 404) continue;
        throw error;
      }
      if (input.signal?.aborted) throw error;
      lastError = new DeepLError(error instanceof Error ? error.message : 'DeepL 요청 실패');
    }
  }
  throw lastError ?? new DeepLError('DeepL 번역에 실패했습니다.');
}

export function deeplFailureNotice(error: unknown): string {
  if (error instanceof DeepLError) {
    if (error.status === 403 || error.status === 401) {
      return 'DeepL 키가 거절되어 Haiku만으로 번역합니다. DEEPL_API_KEY를 확인하세요.';
    }
    if (error.status === 456) {
      return 'DeepL 할당량이 소진되어 Haiku만으로 번역합니다.';
    }
    if (error.status === 429) {
      return 'DeepL이 바빠서 Haiku만으로 번역합니다.';
    }
    return `DeepL 실패(${error.message.slice(0, 80)}) — Haiku만으로 번역합니다.`;
  }
  const message = error instanceof Error ? error.message.slice(0, 80) : 'DeepL 오류';
  return `DeepL 실패(${message}) — Haiku만으로 번역합니다.`;
}
