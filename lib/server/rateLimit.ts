import { query } from '@/lib/server/db';
import { HttpError, sanitizeDatabaseDetail } from '@/lib/server/http';

export async function enforceRateLimit(userId: string, route: 'translate' | 'stt-token', limit: number): Promise<void> {
  try {
    await limitWindow(userId, route, limit);
  } catch (error) {
    if (error instanceof HttpError && error.status === 429) throw error;
    const detail = sanitizeDatabaseDetail(error instanceof Error ? error.message : 'database error');
    console.error('rate-limit.skipped', detail);
  }
}

async function limitWindow(userId: string, route: 'translate' | 'stt-token', limit: number): Promise<void> {
  await query(`DELETE FROM rate_limits WHERE window_start < now() - interval '5 minutes'`);
  const rows = await query<{ count: number }>(
    `INSERT INTO rate_limits (user_id, route, window_start, count)
     VALUES ($1, $2, date_trunc('minute', now()), 1)
     ON CONFLICT (user_id, route, window_start)
     DO UPDATE SET count = rate_limits.count + 1
     RETURNING count`,
    [userId, route],
  );
  const count = Number(rows[0]?.count ?? 1);
  if (count > limit) {
    const retryAfter = Math.max(1, Math.ceil((60_000 - (Date.now() % 60_000)) / 1000));
    throw new HttpError(429, '분당 호출 한도를 넘었습니다.', 'rate_limited', retryAfter);
  }
}
