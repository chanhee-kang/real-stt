import { cleanTranslation } from '@/lib/translate/clean';
import type { ContextPair } from '@/lib/types';
import {
  FIRST_TOKEN_TIMEOUT_MS,
  QUEUE_DOWNGRADE_DEPTH,
  TRANSLATE_CONCURRENCY,
} from '@/lib/types';

export type TranslateJob = {
  segmentId: number;
  text: string;
  sourceLang?: string;
};

type QueueOptions = {
  getSessionId: () => string | null;
  getContext: (segmentId: number) => ContextPair[];
  getTargetLang: () => string;
  getStyle: () => 'da' | 'yo';
  isQuality: () => boolean;
  setQuality: (value: boolean) => void;
  onQualityDowngrade: () => void;
  onDelta: (segmentId: number, delta: string) => void;
  onReplace: (segmentId: number, text: string) => void;
  onNotice?: (message: string) => void;
  onFirstToken: (segmentId: number, at: number) => void;
  onDone: (segmentId: number, text: string) => void;
  onFailed: (segmentId: number, info: { retryable: boolean; message: string }) => void;
};

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function retryAfterMs(header: string | null): number {
  if (!header) return 1000;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.min(30_000, Math.max(250, seconds * 1000));
  const when = Date.parse(header);
  if (Number.isFinite(when)) return Math.min(30_000, Math.max(250, when - Date.now()));
  return 1000;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string };
    if (body.message) return body.message;
  } catch {
    // The upstream body is not always JSON.
  }
  if (response.status === 401) return '로그인이 필요합니다.';
  if (response.status === 429 || response.status === 529) return '번역 서버가 바쁩니다.';
  return '번역에 실패했습니다.';
}

export type TranslateQueue = {
  enqueue: (job: TranslateJob) => void;
  cancelAll: () => void;
  get depth(): number;
};

export function createTranslateQueue(options: QueueOptions): TranslateQueue {
  type Pending = TranslateJob & { generation: number };
  const pending: Pending[] = [];
  const aborters = new Set<() => void>();
  let active = 0;
  let generation = 0;
  let downgraded = false;

  const maybeDowngrade = () => {
    if (downgraded || !options.isQuality()) return;
    if (pending.length + active < QUEUE_DOWNGRADE_DEPTH) return;
    downgraded = true;
    options.setQuality(false);
    options.onQualityDowngrade();
  };

  const fail = (job: Pending, message: string, retryable: boolean) => {
    if (job.generation !== generation) return;
    options.onFailed(job.segmentId, { retryable, message });
  };

  const run = async (job: Pending) => {
    const sessionId = options.getSessionId();
    if (!sessionId) {
      fail(job, '세션이 없습니다.', false);
      return;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    aborters.add(abort);
    let raw = '';
    let rateRetries = 0;
    let timeoutRetries = 0;
    try {
      while (job.generation === generation) {
        const attempt = new AbortController();
        const onParentAbort = () => attempt.abort();
        controller.signal.addEventListener('abort', onParentAbort);
        let timedOut = false;
        let sawToken = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const response = await fetch('/api/translate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal: attempt.signal,
            body: JSON.stringify({
              sessionId,
              segmentId: job.segmentId,
              text: job.text,
              sourceLang: job.sourceLang,
              targetLang: options.getTargetLang(),
              context: options.getContext(job.segmentId),
              quality: options.isQuality(),
              style: options.getStyle(),
            }),
          });
          if (!response.ok) {
            const retryable = response.status === 429 || response.status === 529;
            if (retryable && rateRetries < 2 && job.generation === generation) {
              rateRetries += 1;
              await sleep(retryAfterMs(response.headers.get('retry-after')), controller.signal);
              continue;
            }
            fail(job, await readErrorMessage(response), retryable || response.status >= 500);
            return;
          }
          if (!response.body) {
            fail(job, '번역 스트림이 비어 있습니다.', true);
            return;
          }
          // Count TTFT only after headers — server DB / Claude connect no longer blocks fetch().
          timer = setTimeout(() => {
            if (sawToken) return;
            timedOut = true;
            attempt.abort();
          }, FIRST_TOKEN_TIMEOUT_MS);
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let finished = false;
          while (!finished) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            const parts = buffer.split('\n\n');
            buffer = parts.pop() ?? '';
            for (const part of parts) {
              const line = part.split('\n').find((entry) => entry.startsWith('data: '));
              if (!line) continue;
              const data = line.slice(6).trim();
              if (data === '[DONE]') {
                finished = true;
                break;
              }
              let parsed: { delta?: string; replace?: string; notice?: string; error?: string };
              try {
                parsed = JSON.parse(data) as { delta?: string; replace?: string; notice?: string; error?: string };
              } catch {
                fail(job, '번역 응답을 읽지 못했습니다.', true);
                return;
              }
              if (parsed.error) {
                // Keep a DeepL draft already shown instead of wiping the caption.
                if (raw.trim()) {
                  options.onNotice?.(parsed.error);
                  finished = true;
                  break;
                }
                fail(job, parsed.error, true);
                return;
              }
              if (parsed.notice) {
                options.onNotice?.(parsed.notice);
              }
              if (typeof parsed.replace === 'string') {
                if (!sawToken) {
                  sawToken = true;
                  if (timer) clearTimeout(timer);
                  options.onFirstToken(job.segmentId, Date.now());
                }
                raw = parsed.replace;
                options.onReplace(job.segmentId, parsed.replace);
                continue;
              }
              if (!parsed.delta) continue;
              if (!sawToken) {
                sawToken = true;
                if (timer) clearTimeout(timer);
                options.onFirstToken(job.segmentId, Date.now());
              }
              raw += parsed.delta;
              options.onDelta(job.segmentId, parsed.delta);
            }
          }
          if (job.generation !== generation) return;
          if (!raw.trim()) {
            fail(job, '번역 결과가 비어 있습니다. ANTHROPIC_API_KEY와 CLAUDE_MODEL_REALTIME을 확인하세요.', true);
            return;
          }
          options.onDone(job.segmentId, cleanTranslation(raw, job.text));
          return;
        } catch (error) {
          if (job.generation !== generation || (controller.signal.aborted && !timedOut)) return;
          if (timedOut && timeoutRetries < 1) {
            timeoutRetries += 1;
            raw = '';
            continue;
          }
          if (timedOut) {
            fail(job, '번역이 제시간에 시작되지 않았습니다. 다시 시도하세요.', true);
            return;
          }
          if (isAbortError(error)) return;
          fail(job, '번역에 실패했습니다.', true);
          return;
        } finally {
          if (timer) clearTimeout(timer);
          controller.signal.removeEventListener('abort', onParentAbort);
        }
      }
    } finally {
      aborters.delete(abort);
    }
  };

  const drain = () => {
    while (active < TRANSLATE_CONCURRENCY && pending.length > 0) {
      const job = pending.shift();
      if (!job || job.generation !== generation) continue;
      active += 1;
      void run(job).finally(() => {
        active -= 1;
        drain();
      });
    }
  };

  return {
    get depth() {
      return pending.length + active;
    },
    enqueue(job) {
      pending.push({ ...job, generation });
      maybeDowngrade();
      drain();
    },
    cancelAll() {
      generation += 1;
      pending.length = 0;
      for (const abort of aborters) abort();
      aborters.clear();
      downgraded = false;
    },
  };
}
