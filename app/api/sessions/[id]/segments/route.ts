import { z } from 'zod';
import { recordUsage, withUser } from '@/lib/server/auth';
import { storeTranscriptsEnabled } from '@/lib/server/config';
import { query, withTransaction } from '@/lib/server/db';
import { assertUuid, HttpError, json, readJson } from '@/lib/server/http';

const segmentSchema = z.object({
  id: z.number().int().nonnegative(),
  sourceId: z.enum(['mic', 'tab', 'system', 'file']),
  status: z.enum(['partial', 'committed', 'translating', 'done', 'failed']),
  sourceText: z.string().max(20_000).optional().default(''),
  translatedText: z.string().max(20_000).optional().default(''),
  lang: z.string().max(16).optional(),
  startedAt: z.number().optional(),
  committedAt: z.number().optional(),
  firstTokenAt: z.number().optional(),
  mediaTime: z.number().optional(),
  speaker: z.string().max(40).optional(),
  speakerId: z.string().max(64).optional(),
});

const bodySchema = z.array(segmentSchema).max(2000);

function fromEpoch(value: number | undefined): Date | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return new Date(value);
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return withUser(async (user) => {
    const sessionId = assertUuid(id, 'sessionId');
    const owned = await query<{ id: string }>(
      `SELECT id FROM sessions WHERE id = $1 AND user_id = $2`,
      [sessionId, user.id],
    );
    if (!owned[0]) throw new HttpError(404, '세션을 찾지 못했습니다.', 'not_found');
    const rows = await query<{
      segment_index: number;
      source_id: string;
      status: string;
      source_text: string | null;
      translated_text: string | null;
      lang: string | null;
      started_ms: string | null;
      committed_ms: string | null;
      first_token_ms: string | null;
      media_time: number | null;
      speaker: string | null;
      speaker_id: string | null;
    }>(
      `SELECT segment_index, source_id, status, source_text, translated_text, lang,
              (EXTRACT(EPOCH FROM started_at) * 1000)::bigint AS started_ms,
              (EXTRACT(EPOCH FROM committed_at) * 1000)::bigint AS committed_ms,
              (EXTRACT(EPOCH FROM first_token_at) * 1000)::bigint AS first_token_ms,
              media_time, speaker, speaker_id
       FROM segments
       WHERE session_id = $1
       ORDER BY segment_index`,
      [sessionId],
    );
    const segments = rows.map((row) => ({
      id: row.segment_index,
      sourceId: row.source_id,
      status: row.status,
      sourceText: row.source_text ?? '',
      translatedText: row.translated_text ?? '',
      lang: row.lang ?? undefined,
      startedAt: row.started_ms == null ? Date.now() : Number(row.started_ms),
      committedAt: row.committed_ms == null ? undefined : Number(row.committed_ms),
      firstTokenAt: row.first_token_ms == null ? undefined : Number(row.first_token_ms),
      mediaTime: row.media_time ?? undefined,
      speaker: row.speaker ?? undefined,
      speakerId: row.speaker_id ?? undefined,
    }));
    return json({ segments });
  });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return withUser(async (user) => {
    const sessionId = assertUuid(id, 'sessionId');
    const owned = await query<{ id: string }>(
      `SELECT id FROM sessions WHERE id = $1 AND user_id = $2`,
      [sessionId, user.id],
    );
    if (!owned[0]) throw new HttpError(404, '세션을 찾지 못했습니다.', 'not_found');
    const segments = (await readJson(request, bodySchema)).filter((segment) => segment.status !== 'partial');
    if (!storeTranscriptsEnabled()) {
      await recordUsage({ userId: user.id, sessionId, kind: 'segments_checkpoint', amount: segments.length });
      return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    }
    await withTransaction(async (client) => {
      for (const segment of segments) {
        await client.query(
          `INSERT INTO segments (
             session_id, segment_index, source_id, status, source_text, translated_text,
             lang, started_at, committed_at, first_token_at, media_time,
             speaker, speaker_id
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON CONFLICT (session_id, segment_index) DO UPDATE SET
             status = EXCLUDED.status,
             source_text = EXCLUDED.source_text,
             translated_text = EXCLUDED.translated_text,
             lang = EXCLUDED.lang,
             committed_at = EXCLUDED.committed_at,
             first_token_at = EXCLUDED.first_token_at,
             media_time = EXCLUDED.media_time,
             speaker = EXCLUDED.speaker,
             speaker_id = EXCLUDED.speaker_id`,
          [
            sessionId,
            segment.id,
            segment.sourceId,
            segment.status,
            segment.sourceText,
            segment.translatedText,
            segment.lang ?? null,
            fromEpoch(segment.startedAt),
            fromEpoch(segment.committedAt),
            fromEpoch(segment.firstTokenAt),
            segment.mediaTime ?? null,
            segment.speaker ?? null,
            segment.speakerId ?? null,
          ],
        );
      }
    });
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  });
}
