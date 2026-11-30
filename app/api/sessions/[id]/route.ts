import { z } from 'zod';
import { recordUsage, withUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { assertUuid, HttpError, json, readJson } from '@/lib/server/http';

const bodySchema = z.object({
  endedAt: z.string().datetime().optional(),
  audioSeconds: z.number().min(0).max(86_400).optional(),
});

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return withUser(async (user) => {
    const sessionId = assertUuid(id, 'sessionId');
    const rows = await query<{
      id: string;
      source_kind: string;
      source_lang: string | null;
      target_lang: string;
      quality: boolean;
      started_at: Date;
      ended_at: Date | null;
      audio_seconds: number | null;
    }>(
      `SELECT id, source_kind, source_lang, target_lang, quality, started_at, ended_at, audio_seconds
       FROM sessions
       WHERE id = $1 AND user_id = $2`,
      [sessionId, user.id],
    );
    const row = rows[0];
    if (!row) throw new HttpError(404, '세션을 찾지 못했습니다.', 'not_found');
    return json({
      id: row.id,
      sourceKind: row.source_kind,
      sourceLang: row.source_lang,
      targetLang: row.target_lang,
      quality: row.quality,
      startedAt: new Date(row.started_at).toISOString(),
      endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
      audioSeconds: row.audio_seconds,
    });
  });
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return withUser(async (user) => {
    const sessionId = assertUuid(id, 'sessionId');
    const body = await readJson(request, bodySchema);
    const rows = await query<{ id: string }>(
      `UPDATE sessions
       SET ended_at = COALESCE($3::timestamptz, now()),
           audio_seconds = $4
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [sessionId, user.id, body.endedAt ?? null, body.audioSeconds ?? null],
    );
    if (!rows[0]) throw new HttpError(404, '세션을 찾지 못했습니다.', 'not_found');
    await recordUsage({
      userId: user.id,
      sessionId,
      kind: 'audio_seconds',
      amount: body.audioSeconds ?? 0,
    });
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  });
}
