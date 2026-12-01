import { ElevenLabs, ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { recordUsage, withUser } from '@/lib/server/auth';
import { sttModel } from '@/lib/server/config';
import { describeTokenFailure, missingElevenLabsKey } from '@/lib/server/elevenlabsToken';
import { HttpError, json, sanitizeDatabaseDetail } from '@/lib/server/http';
import { enforceRateLimit } from '@/lib/server/rateLimit';
import { STT_TOKEN_RATE_LIMIT } from '@/lib/types';

const RATE_LIMIT_BUDGET_MS = 150;
const UPSTREAM_BUDGET_MS = 8_000;

async function softRateLimit(userId: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      enforceRateLimit(userId, 'stt-token', STT_TOKEN_RATE_LIMIT),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RATE_LIMIT_BUDGET_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function createRealtimeToken(apiKey: string): Promise<string> {
  const client = new ElevenLabsClient({ apiKey });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const created = await Promise.race([
      client.tokens.singleUse.create(ElevenLabs.SingleUseTokenType.RealtimeScribe),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(Object.assign(new Error('ElevenLabs token timeout'), { code: 'ETIMEDOUT' }));
        }, UPSTREAM_BUDGET_MS);
      }),
    ]);
    return created.token ?? '';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function POST() {
  return withUser(async (user) => {
    const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
    if (!apiKey) {
      const missing = missingElevenLabsKey();
      throw new HttpError(missing.status, missing.message, missing.code);
    }
    await softRateLimit(user.id);
    let token = '';
    try {
      token = await createRealtimeToken(apiKey);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      const failure = describeTokenFailure(error);
      const upstreamStatus = typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number'
        ? error.statusCode
        : '';
      console.error('stt-token.failed', failure.code, upstreamStatus);
      throw new HttpError(failure.status, failure.message, failure.code);
    }
    if (!token) {
      throw new HttpError(502, 'ElevenLabs 토큰 발급에 실패했습니다. 응답에 토큰이 없습니다.', 'upstream');
    }
    try {
      await recordUsage({ userId: user.id, kind: 'stt_token' });
    } catch (error) {
      const detail = sanitizeDatabaseDetail(error instanceof Error ? error.message : 'usage error');
      console.error('stt-token.usage', detail);
    }
    return json({ token, modelId: sttModel() });
  });
}
