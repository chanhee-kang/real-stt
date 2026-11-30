import { z } from 'zod';
import { recordUsage, withUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { json, readJson } from '@/lib/server/http';

const bodySchema = z.object({
  sourceKind: z.enum(['mic', 'tab', 'system', 'file', 'dual']),
  sourceLang: z.string().max(16).optional(),
  targetLang: z.string().trim().min(2).max(16),
  quality: z.boolean().optional().default(false),
});

export async function GET() {
  return withUser(async (user) => {
    const rows = await query<{
      id: string;
      source_kind: string;
      started_at: Date;
      ended_at: Date | null;
      audio_seconds: number | null;
      preview: string | null;
    }>(
      `SELECT s.id, s.source_kind, s.started_at, s.ended_at, s.audio_seconds,
              left(seg.source_text, 80) AS preview
       FROM sessions s
       LEFT JOIN LATERAL (
         SELECT source_text
         FROM segments
         WHERE session_id = s.id
           AND status <> 'partial'
           AND source_text IS NOT NULL
           AND btrim(source_text) <> ''
         ORDER BY segment_index
         LIMIT 1
       ) seg ON true
       WHERE s.user_id = $1
       ORDER BY s.started_at DESC
       LIMIT 40`,
      [user.id],
    );
    return json({
      notes: rows.map((row) => ({
        id: row.id,
        sourceKind: row.source_kind,
        startedAt: new Date(row.started_at).toISOString(),
        endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
        audioSeconds: row.audio_seconds,
        preview: row.preview,
      })),
    });
  });
}

export async function POST(request: Request) {
  return withUser(async (user) => {
    const body = await readJson(request, bodySchema);
    const sourceLang = !body.sourceLang || body.sourceLang === 'auto' ? null : body.sourceLang;
    const rows = await query<{ id: string }>(
      `INSERT INTO sessions (user_id, source_kind, source_lang, target_lang, quality)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [user.id, body.sourceKind, sourceLang, body.targetLang, body.quality],
    );
    const sessionId = rows[0]?.id;
    if (!sessionId) throw new Error('session insert failed');
    await recordUsage({ userId: user.id, sessionId, kind: 'session' });
    return json({ sessionId });
  });
}
