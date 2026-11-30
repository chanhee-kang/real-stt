import { z } from 'zod';
import { withUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { assertUuid, readJson } from '@/lib/server/http';

const bodySchema = z.object({
  sessionId: z.string().uuid().optional(),
  segmentId: z.number().int(),
  committedAt: z.number().optional(),
  firstTokenAt: z.number().optional(),
  chunkMs: z.number().optional(),
  partialMs: z.number().optional(),
  commitLagMs: z.number().optional(),
  translateTtftMs: z.number().optional(),
  totalMs: z.number().optional(),
});

export async function POST(request: Request) {
  return withUser(async (user) => {
    const body = await readJson(request, bodySchema);
    const sessionId = body.sessionId ? assertUuid(body.sessionId, 'sessionId') : null;
    if (sessionId) {
      const owned = await query<{ id: string }>(
        `SELECT id FROM sessions WHERE id = $1 AND user_id = $2`,
        [sessionId, user.id],
      );
      if (!owned[0]) return new Response(null, { status: 404 });
    }
    await query(
      `INSERT INTO metrics (
         user_id, session_id, segment_id, chunk_ms, partial_ms, commit_lag_ms,
         translate_ttft_ms, total_ms, committed_at, first_token_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        user.id,
        sessionId,
        body.segmentId,
        body.chunkMs ?? null,
        body.partialMs ?? null,
        body.commitLagMs ?? null,
        body.translateTtftMs ?? null,
        body.totalMs ?? null,
        body.committedAt ?? null,
        body.firstTokenAt ?? null,
      ],
    );
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  });
}
