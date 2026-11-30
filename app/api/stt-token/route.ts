import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { recordUsage, withUser } from '@/lib/server/auth';
import { sttModel } from '@/lib/server/config';
import { HttpError, json } from '@/lib/server/http';
import { enforceRateLimit } from '@/lib/server/rateLimit';
import { STT_TOKEN_RATE_LIMIT } from '@/lib/types';

export async function POST() {
  return withUser(async (user) => {
    const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
    if (!apiKey) {
      throw new HttpError(503, 'ELEVENLABS_API_KEY가 설정되지 않았습니다.', 'not_configured');
    }
    await enforceRateLimit(user.id, 'stt-token', STT_TOKEN_RATE_LIMIT);
    try {
      const client = new ElevenLabsClient({ apiKey });
      const created = await client.tokens.singleUse.create('realtime_scribe');
      await recordUsage({ userId: user.id, kind: 'stt_token' });
      return json({ token: created.token, modelId: sttModel() });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      console.error('stt-token.failed', error instanceof Error ? error.message : error);
      throw new HttpError(502, 'ElevenLabs 토큰 발급에 실패했습니다.', 'upstream');
    }
  });
}
