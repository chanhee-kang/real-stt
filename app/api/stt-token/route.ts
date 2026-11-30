import { ElevenLabs, ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { recordUsage, withUser } from '@/lib/server/auth';
import { sttModel } from '@/lib/server/config';
import { describeTokenFailure, missingElevenLabsKey } from '@/lib/server/elevenlabsToken';
import { HttpError, json, sanitizeDatabaseDetail } from '@/lib/server/http';
import { enforceRateLimit } from '@/lib/server/rateLimit';
import { STT_TOKEN_RATE_LIMIT } from '@/lib/types';

export async function POST() {
  return withUser(async (user) => {
    const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
    if (!apiKey) {
      const missing = missingElevenLabsKey();
      throw new HttpError(missing.status, missing.message, missing.code);
    }
    await enforceRateLimit(user.id, 'stt-token', STT_TOKEN_RATE_LIMIT);
    let token = '';
    try {
      const client = new ElevenLabsClient({ apiKey });
      const created = await client.tokens.singleUse.create(ElevenLabs.SingleUseTokenType.RealtimeScribe);
      token = created.token;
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
