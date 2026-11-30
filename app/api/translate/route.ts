import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { cleanTranslation } from '@/lib/translate/clean';
import { renderGlossary, renderSystemPrompt, renderUserTurn } from '@/lib/translate/prompt';
import { recordUsage, withUser } from '@/lib/server/auth';
import { qualityModel, realtimeModel } from '@/lib/server/config';
import { query } from '@/lib/server/db';
import { assertUuid, HttpError, readJson } from '@/lib/server/http';
import { enforceRateLimit } from '@/lib/server/rateLimit';
import { TRANSLATE_RATE_LIMIT } from '@/lib/types';

const bodySchema = z.object({
  sessionId: z.string().uuid(),
  segmentId: z.number().int().nonnegative(),
  text: z.string().trim().min(1).max(8000),
  sourceLang: z.string().max(16).optional(),
  targetLang: z.string().trim().min(2).max(16),
  context: z.array(z.object({
    source: z.string().max(8000),
    translation: z.string().max(8000).optional(),
  })).max(5),
  quality: z.boolean().optional().default(false),
  style: z.enum(['da', 'yo']).optional().default('da'),
});

function headerValue(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== 'object' || !('get' in headers)) return null;
  const get = headers.get;
  if (typeof get !== 'function') return null;
  const value = get.call(headers, name);
  return typeof value === 'string' ? value : null;
}

export async function POST(request: Request) {
  return withUser(async (user) => {
    const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
    if (!apiKey) throw new HttpError(503, 'ANTHROPIC_API_KEY가 설정되지 않았습니다.', 'not_configured');
    const body = await readJson(request, bodySchema);
    if (body.text.length <= 2) throw new HttpError(400, '번역할 문장이 너무 짧습니다.', 'bad_request');
    const sessionId = assertUuid(body.sessionId, 'sessionId');
    const owned = await query<{ id: string }>(
      `SELECT id FROM sessions WHERE id = $1 AND user_id = $2`,
      [sessionId, user.id],
    );
    if (!owned[0]) throw new HttpError(404, '세션을 찾지 못했습니다.', 'not_found');
    await enforceRateLimit(user.id, 'translate', TRANSLATE_RATE_LIMIT);

    const glossary = await query<{ src: string; tgt: string }>(
      `SELECT src, tgt FROM glossary ORDER BY position ASC, id ASC`,
    );
    const anthropic = new Anthropic({ apiKey });
    const model = body.quality ? qualityModel() : realtimeModel();
    let stream: ReturnType<Anthropic['messages']['stream']>;
    try {
      stream = anthropic.messages.stream({
        model,
        max_tokens: 1024,
        system: [
          { type: 'text', text: renderSystemPrompt(body.targetLang, body.style ?? 'da') },
          {
            type: 'text',
            text: renderGlossary(glossary),
            cache_control: { type: 'ephemeral' },
          },
        ],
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
    } catch (error) {
      throw upstreamError(error);
    }

    const abort = () => {
      try {
        stream.abort();
      } catch (error) {
        console.error('translate.abort', error);
      }
    };
    if (request.signal.aborted) {
      abort();
      return new Response(null, { status: 204 });
    }
    request.signal.addEventListener('abort', abort, { once: true });

    try {
      await new Promise<void>((resolve, reject) => {
        const onConnect = () => {
          cleanup();
          resolve();
        };
        const onError = (error: unknown) => {
          cleanup();
          reject(error);
        };
        const cleanup = () => {
          stream.off('connect', onConnect);
          stream.off('error', onError);
        };
        stream.on('connect', onConnect);
        stream.on('error', onError);
      });
    } catch (error) {
      abort();
      throw upstreamError(error);
    }

    await recordUsage({ userId: user.id, sessionId, kind: 'translate' });
    const encoder = new TextEncoder();
    const bodyStream = new ReadableStream({
      async start(controller) {
        try {
          for await (const event of stream) {
            if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: event.delta.text })}\n\n`));
            }
          }
          const finalMessage = await stream.finalMessage();
          const usage = finalMessage.usage;
          console.info('translate.usage', {
            model,
            segmentId: body.segmentId,
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
            cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
          });
          let full = '';
          for (const block of finalMessage.content) {
            if (block.type === 'text') full += block.text;
          }
          if (!cleanTranslation(full, body.text)) {
            console.info('translate.empty_output', { segmentId: body.segmentId });
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        } catch (error) {
          console.error('translate.stream', error instanceof Error ? error.message : error);
          controller.error(error);
        }
      },
      cancel() {
        abort();
      },
    });

    return new Response(bodyStream, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        'x-accel-buffering': 'no',
      },
    });
  });
}

function upstreamError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 502;
    if (status === 400) {
      console.error('translate.bad_request', error.message);
      return new HttpError(400, '번역 요청이 거절되었습니다.', 'bad_request');
    }
    const retryAfterHeader = headerValue(error.headers, 'retry-after');
    const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : undefined;
    if (status === 429 || status === 529) {
      return new HttpError(status, '번역 서버가 바쁩니다.', 'upstream', Number.isFinite(retryAfter) ? retryAfter : undefined);
    }
    console.error('translate.upstream', status, error.message);
    return new HttpError(status >= 400 && status < 600 ? status : 502, '번역 서버 오류입니다.', 'upstream');
  }
  console.error('translate.failed', error instanceof Error ? error.message : error);
  return new HttpError(502, '번역 서버 오류입니다.', 'upstream');
}
