import { toSrt } from '@/lib/export/srt';
import { toTxt } from '@/lib/export/txt';
import { withUser } from '@/lib/server/auth';
import { storeTranscriptsEnabled } from '@/lib/server/config';
import { query } from '@/lib/server/db';
import { assertUuid, HttpError, json } from '@/lib/server/http';
import type { Segment, SourceKind } from '@/lib/types';

type SessionRow = {
  id: string;
  source_kind: SourceKind;
  started_at: Date;
};

type SegmentRow = {
  segment_index: number;
  source_id: SourceKind;
  status: Segment['status'];
  source_text: string | null;
  translated_text: string | null;
  lang: string | null;
  started_at: Date | null;
  committed_at: Date | null;
  first_token_at: Date | null;
  media_time: number | null;
  speaker: string | null;
  speaker_id: string | null;
};

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return withUser(async (user) => {
    if (!storeTranscriptsEnabled()) {
      throw new HttpError(409, '대본 저장이 꺼져 있습니다. 이 세션의 화면에서 내보내세요.', 'transcripts_disabled');
    }
    const sessionId = assertUuid(id, 'sessionId');
    const sessions = await query<SessionRow>(
      `SELECT id, source_kind, started_at FROM sessions WHERE id = $1 AND user_id = $2`,
      [sessionId, user.id],
    );
    const session = sessions[0];
    if (!session) throw new HttpError(404, '세션을 찾지 못했습니다.', 'not_found');
    const format = new URL(request.url).searchParams.get('format');
    if (format !== 'srt' && format !== 'txt') {
      return json({ error: 'bad_request', message: 'format은 srt 또는 txt입니다.' }, 400);
    }
    const rows = await query<SegmentRow>(
      `SELECT segment_index, source_id, status, source_text, translated_text, lang,
              started_at, committed_at, first_token_at, media_time, speaker, speaker_id
       FROM segments
       WHERE session_id = $1
       ORDER BY segment_index ASC`,
      [sessionId],
    );
    const segments: Segment[] = rows.map((row) => ({
      id: row.segment_index,
      sourceId: row.source_id,
      status: row.status,
      sourceText: row.source_text ?? '',
      translatedText: row.translated_text ?? '',
      lang: row.lang ?? undefined,
      startedAt: row.started_at?.getTime() ?? session.started_at.getTime(),
      committedAt: row.committed_at?.getTime(),
      firstTokenAt: row.first_token_at?.getTime(),
      mediaTime: row.media_time ?? undefined,
      speaker: row.speaker ?? undefined,
      speakerId: row.speaker_id ?? undefined,
    }));
    const started = session.started_at.getTime();
    const body = format === 'srt'
      ? toSrt(segments, { fileMode: session.source_kind === 'file', sessionStartedAt: started })
      : toTxt(segments, 'bilingual');
    const filename = format === 'srt' ? 'transcript.srt' : 'transcript.txt';
    return new Response(`\uFEFF${body}`, {
      headers: {
        'content-type': format === 'srt' ? 'application/x-subrip; charset=utf-8' : 'text/plain; charset=utf-8',
        'content-disposition': `attachment; filename="${filename}"`,
        'cache-control': 'no-store',
      },
    });
  });
}
