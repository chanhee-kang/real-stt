import Anthropic, { type AnthropicError } from '@anthropic-ai/sdk';
import { z } from 'zod';
import { renderGlossary, renderSystemPrompt, renderUserTurn } from '@/lib/translate/prompt';
import { recordUsage, withUser } from '@/lib/server/auth';
import {
  FALLBACK_QUALITY_MODEL,
  FALLBACK_REALTIME_MODEL,
  qualityModel,
  realtimeModel,
} from '@/lib/server/config';
import { query } from '@/lib/server/db';
import { assertUuid, HttpError, readJson, sanitizeDatabaseDetail } from '@/lib/server/http';
import { enforceRateLimit } from '@/lib/server/rateLimit';
import { TRANSLATE_RATE_LIMIT } from '@/lib/types';

export const maxDuration = 60;

const bodySchema = z.object({
  sessionId: z.string().uuid(),
  segmentId: z.number().int().nonnegative(),
  text: z.string().trim().min(1).max(8000),
  sourceLang: z.string().max(16).optional(),
  targetLang: z.string().trim().min(2).max(16),
  context: z.array(z.object({
    source: z.string().max(4000),
    translation: z.string().max(4000).optional(),
  })).max(2),
  quality: z.boolean().optional().default(false),
  style: z.enum(['da', 'yo']).optional().default('da'),
});

type TranslateBody = z.infer<typeof bodySchema>;
type MessageStream = ReturnType<Anthropic['messages']['stream']>;

type CaptionPump = {
  chunks: Uint8Array[];
  text: string;
  done: boolean;
  error: string | null;
  notify: (() => void) | null;
};

const MISSING_KEY = 'ANTHROPIC_API_KEY가 없습니다. Vercel 환경 변수에 이 이름을 넣고 다시 배포하세요.';
const LOOKUP_BUDGET_MS = 150;
const RATE_LIMIT_BUDGET_MS = 100;
const encoder = new TextEncoder();

type GlossaryRow = { src: string; tgt: string };
let glossaryCache: { at: number; rows: GlossaryRow[] } | null = null;
const GLOSSARY_CACHE_MS = 30_000;

function headerValue(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== 'object' || !('get' in headers)) return null;
  const get = headers.get;
  if (typeof get !== 'function') return null;
  const value = get.call(headers, name);
  return typeof value === 'string' ? value : null;
}

function usesAdaptiveThinking(model: string): boolean {
  return /claude-(?:haiku|sonnet|opus|fable|mythos)-5(?:-|$)/.test(model);
}

function isModelRejected(error: unknown): boolean {
  if (!(error instanceof Anthropic.APIError)) return false;
  const message = error.message.toLowerCase();
  if (error.status === 404) return true;
  return error.status === 400 && (message.includes('model') || message.includes('not_found'));
}

function invalidModelError(quality: boolean): HttpError {
  if (quality) {
    return new HttpError(502, 'CLAUDE_MODEL_QUALITY 값이 올바르지 않습니다. claude-sonnet-4-5를 사용할 수 있습니다.', 'invalid_model');
  }
  return new HttpError(502, 'CLAUDE_MODEL_REALTIME 값이 올바르지 않습니다. claude-haiku-4-5를 사용할 수 있습니다.', 'invalid_model');
}

function logUpstream(apiKey: string, error: unknown): void {
  const status = error instanceof Anthropic.APIError ? error.status : undefined;
  const raw = error instanceof Error ? error.message : 'translate failed';
  const message = apiKey ? raw.replaceAll(apiKey, '[redacted]') : raw;
  console.error('translate.upstream', status ?? '', message.slice(0, 300));
}

function upstreamError(error: unknown, apiKey: string): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 502;
    logUpstream(apiKey, error);
    if (status === 401 || status === 403) {
      return new HttpError(502, 'Anthropic이 API 키를 거부했습니다. Vercel의 ANTHROPIC_API_KEY를 확인하세요.', 'upstream_auth');
    }
    if (status === 400) return new HttpError(400, '번역 요청이 거절되었습니다.', 'bad_request');
    const retryAfterHeader = headerValue(error.headers, 'retry-after');
    const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : undefined;
    if (status === 429 || status === 529) {
      return new HttpError(status, '번역 서버가 바쁩니다.', 'upstream', Number.isFinite(retryAfter) ? retryAfter : undefined);
    }
    return new HttpError(502, '번역 서버 오류입니다.', 'upstream');
  }
  logUpstream(apiKey, error);
  return new HttpError(502, '번역 서버 오류입니다.', 'upstream');
}

async function optionalRows<T extends Record<string, unknown>>(sql: string, params: unknown[]): Promise<T[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T[]>((resolve) => {
    timer = setTimeout(() => resolve([]), LOOKUP_BUDGET_MS);
  });
  const lookup = query<T>(sql, params).then(
    (rows) => rows,
    (error: unknown) => {
      const detail = error instanceof Error ? error.message : 'database';
      console.error('translate.database', sanitizeDatabaseDetail(detail));
      return [] as T[];
    },
  );
  const rows = await Promise.race([lookup, timeout]);
  if (timer) clearTimeout(timer);
  return rows;
}

async function loadGlossary(): Promise<GlossaryRow[]> {
  const cached = glossaryCache;
  if (cached && Date.now() - cached.at < GLOSSARY_CACHE_MS) return cached.rows;
  const rows = await optionalRows<GlossaryRow>(
    `SELECT src, tgt FROM glossary ORDER BY position ASC, id ASC`,
    [],
  );
  if (rows.length > 0 || !cached) glossaryCache = { at: Date.now(), rows };
  return glossaryCache?.rows ?? rows;
}

function cachedGlossary(): GlossaryRow[] {
  return glossaryCache?.rows ?? [];
}

async function softRateLimit(userId: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      enforceRateLimit(userId, 'translate', TRANSLATE_RATE_LIMIT),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RATE_LIMIT_BUDGET_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function abortStream(stream: MessageStream): void {
  try {
    stream.abort();
  } catch (error) {
    console.error('translate.abort', error instanceof Error ? error.message : 'abort');
  }
}

function sseEvent(payload: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
}

function createPump(): CaptionPump {
  return { chunks: [], text: '', done: false, error: null, notify: null };
}

function wake(pump: CaptionPump): void {
  const notify = pump.notify;
  pump.notify = null;
  notify?.();
}

function attachPump(stream: MessageStream, pump: CaptionPump, apiKey: string): () => void {
  const onText = (delta: string) => {
    pump.text += delta;
    pump.chunks.push(sseEvent({ delta }));
    wake(pump);
  };
  const onError = (error: AnthropicError) => {
    if (!pump.error) pump.error = upstreamError(error, apiKey).message;
    pump.done = true;
    wake(pump);
  };
  const onEnd = () => {
    pump.done = true;
    wake(pump);
  };
  stream.on('text', onText);
  stream.on('error', onError);
  stream.on('end', onEnd);
  return () => {
    stream.off('text', onText);
    stream.off('error', onError);
    stream.off('end', onEnd);
  };
}

function captionStream(
  pump: CaptionPump,
  emptyMessage: string,
  apiKey: string,
  boot: Promise<MessageStream | null>,
): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async start(controller) {
      // Flush immediately so the client leaves fetch() and Vercel starts streaming.
      controller.enqueue(encoder.encode(': connected\n\n'));
      let stream: MessageStream | null = null;
      try {
        stream = await boot;
        if (!stream) {
          controller.close();
          return;
        }
        const waitForChunk = () => new Promise<void>((resolve) => {
          if (pump.done || pump.chunks.length > 0) {
            resolve();
            return;
          }
          pump.notify = resolve;
          if (pump.done || pump.chunks.length > 0) wake(pump);
        });
        while (!pump.done || pump.chunks.length > 0) {
          if (pump.chunks.length === 0) await waitForChunk();
          const next = pump.chunks.shift();
          if (next) controller.enqueue(next);
        }
        if (pump.error) controller.enqueue(sseEvent({ error: pump.error }));
        else if (!pump.text.trim()) controller.enqueue(sseEvent({ error: emptyMessage }));
        else controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      } catch (error) {
        try {
          controller.enqueue(sseEvent({ error: upstreamError(error, apiKey).message }));
          controller.close();
        } catch {
          controller.error(error);
        }
      }
    },
  });
}

export async function POST(request: Request) {
  return withUser(async (user) => {
    const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
    if (!apiKey) throw new HttpError(503, MISSING_KEY, 'not_configured');
    const body = await readJson(request, bodySchema);
    if (body.text.length <= 2) throw new HttpError(400, '번역할 문장이 너무 짧습니다.', 'bad_request');
    const sessionId = assertUuid(body.sessionId, 'sessionId');

    // Soft side work only — never await DB / rate-limit before Claude + SSE headers.
    void softRateLimit(user.id);
    void loadGlossary().catch(() => undefined);
    const ownership = optionalRows<{ user_id: string }>(`SELECT user_id FROM sessions WHERE id = $1`, [sessionId]);

    const anthropic = new Anthropic({ apiKey });
    const quality = body.quality ?? false;
    const requestBody: TranslateBody = {
      ...body,
      quality,
      style: body.style ?? 'da',
      context: body.context.slice(-1),
    };
    const requested = quality ? qualityModel() : realtimeModel();
    const fallback = quality ? FALLBACK_QUALITY_MODEL : FALLBACK_REALTIME_MODEL;
    const glossary = cachedGlossary();
    const pump = createPump();
    let activeStream: MessageStream | null = null;
    let forbidden = false;

    // Kick Haiku immediately; ownership is checked in parallel and aborts if mismatched.
    const caption = openCaption(anthropic, requested, fallback, quality, requestBody, glossary, apiKey, request.signal, pump);
    void ownership.then((owned) => {
      if (!owned[0] || owned[0].user_id === user.id) return;
      forbidden = true;
      if (activeStream) abortStream(activeStream);
    });

    const boot = caption.then((opened) => {
      if (forbidden) {
        if (opened) abortStream(opened.stream);
        throw new HttpError(404, '세션을 찾지 못했습니다.', 'not_found');
      }
      if (!opened) return null;
      activeStream = opened.stream;
      void recordUsage({ userId: user.id, sessionId, kind: 'translate' }).catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : 'usage';
        console.error('translate.usage_write', sanitizeDatabaseDetail(detail));
      });
      void opened.stream.finalMessage().then((finalMessage: Awaited<ReturnType<MessageStream['finalMessage']>>) => {
        const usage = finalMessage.usage;
        console.info('translate.usage', {
          model: opened.model,
          segmentId: body.segmentId,
          input_tokens: usage.input_tokens,
          output_tokens: usage.output_tokens,
          cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
          cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
        });
      }).catch(() => {});
      return opened.stream;
    });

    request.signal.addEventListener('abort', () => {
      if (activeStream) abortStream(activeStream);
    }, { once: true });

    const emptyMessage = quality
      ? '번역 결과가 비어 있습니다. CLAUDE_MODEL_QUALITY를 확인하세요.'
      : '번역 결과가 비어 있습니다. CLAUDE_MODEL_REALTIME을 확인하세요.';

    return new Response(captionStream(pump, emptyMessage, apiKey, boot), {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      },
    });
  });
}

async function openCaption(
  anthropic: Anthropic,
  requested: string,
  fallback: string,
  quality: boolean,
  body: TranslateBody,
  glossary: { src: string; tgt: string }[],
  apiKey: string,
  signal: AbortSignal,
  pump: CaptionPump,
): Promise<{ stream: MessageStream; model: string } | null> {
  let model = requested;
  let stream = openStream(anthropic, model, body, glossary, quality);
  let detach = attachPump(stream, pump, apiKey);
  try {
    await stream.withResponse();
  } catch (error) {
    detach();
    abortStream(stream);
    if (signal.aborted) return null;
    if (!isModelRejected(error) || model === fallback) {
      if (isModelRejected(error)) throw invalidModelError(quality);
      throw upstreamError(error, apiKey);
    }
    console.error('translate.model_rejected', model);
    model = fallback;
    stream = openStream(anthropic, model, body, glossary, quality);
    detach = attachPump(stream, pump, apiKey);
    try {
      await stream.withResponse();
    } catch (retryError) {
      detach();
      abortStream(stream);
      if (signal.aborted) return null;
      if (isModelRejected(retryError)) throw invalidModelError(quality);
      throw upstreamError(retryError, apiKey);
    }
  }
  if (signal.aborted) {
    detach();
    abortStream(stream);
    return null;
  }
  return { stream, model };
}

function openStream(
  anthropic: Anthropic,
  model: string,
  body: TranslateBody,
  glossary: { src: string; tgt: string }[],
  quality: boolean,
): MessageStream {
  const glossaryText = renderGlossary(glossary);
  const system: Anthropic.TextBlockParam[] = [
    {
      type: 'text',
      text: renderSystemPrompt(body.targetLang, body.style ?? 'da'),
      cache_control: { type: 'ephemeral' },
    },
  ];
  if (glossaryText) {
    system.push({
      type: 'text',
      text: glossaryText,
      cache_control: { type: 'ephemeral' },
    });
  }
  return anthropic.messages.stream({
    model,
    max_tokens: quality ? 768 : 256,
    ...(usesAdaptiveThinking(model) ? { output_config: { effort: 'low' as const } } : {}),
    system,
    messages: [{
      role: 'user',
      content: renderUserTurn({
        text: body.text,
        sourceLang: body.sourceLang || 'auto',
        targetLang: body.targetLang,
        context: body.context,
      }),
    }],
  });
}
