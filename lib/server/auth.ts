import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { cookies } from 'next/headers';
import { query } from '@/lib/server/db';
import { errorResponse, HttpError } from '@/lib/server/http';

export const SESSION_COOKIE = 'lt_session';
const SESSION_DAYS = 14;
const ACCESS_EMAIL = 'test';
const ACCESS_PASSWORD = 'test123';

export type AuthUser = { id: string; email: string };

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function sameSecret(input: string, expected: string): boolean {
  const left = createHash('sha256').update(input).digest();
  const right = createHash('sha256').update(expected).digest();
  return timingSafeEqual(left, right);
}

export function accessCredentialsMatch(email: string, password: string): boolean {
  return sameSecret(email.trim().toLowerCase(), ACCESS_EMAIL) && sameSecret(password, ACCESS_PASSWORD);
}

export async function requireUser(): Promise<AuthUser> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) throw new HttpError(401, '로그인이 필요합니다.', 'unauthorized');
  const rows = await query<AuthUser>(
    `SELECT u.id, u.email
     FROM auth_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)],
  );
  const user = rows[0];
  if (!user) throw new HttpError(401, '로그인이 필요합니다.', 'unauthorized');
  return user;
}

export async function withUser(handler: (user: AuthUser) => Promise<Response>): Promise<Response> {
  try {
    return await handler(await requireUser());
  } catch (error) {
    return errorResponse(error);
  }
}

export async function openSession(email: string): Promise<string> {
  const rows = await query<{ id: string }>(
    `INSERT INTO users (email) VALUES ($1)
     ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
     RETURNING id`,
    [email],
  );
  const userId = rows[0]?.id;
  if (!userId) throw new HttpError(500, '사용자를 만들지 못했습니다.');
  const token = randomBytes(32).toString('base64url');
  await query(
    `INSERT INTO auth_sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + ($3 || ' days')::interval)`,
    [hashToken(token), userId, String(SESSION_DAYS)],
  );
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
  return email;
}

export async function closeSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    await query(`DELETE FROM auth_sessions WHERE token_hash = $1`, [hashToken(token)]);
  }
  jar.set(SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  });
}

export async function recordUsage(input: {
  userId: string;
  sessionId?: string | null;
  kind: string;
  amount?: number;
}): Promise<void> {
  await query(
    `INSERT INTO usage (user_id, session_id, kind, amount) VALUES ($1, $2, $3, $4)`,
    [input.userId, input.sessionId ?? null, input.kind, input.amount ?? 1],
  );
}
