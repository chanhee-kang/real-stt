import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { cookies } from 'next/headers';
import { query } from '@/lib/server/db';
import { errorResponse, HttpError, sanitizeDatabaseDetail } from '@/lib/server/http';

export const SESSION_COOKIE = 'lt_session';
const SESSION_DAYS = 14;
const ACCESS_EMAIL = 'test';
const ACCESS_PASSWORD = 'test123';
const ACCESS_USER_ID = '00000000-0000-4000-8000-000000000001';
const ACCESS_TOKEN_PREFIX = 'lt1';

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

function accessKey(): Buffer {
  return createHash('sha256').update('lt-access-session-v1').digest();
}

export function createAccessSessionToken(nowSeconds = Math.floor(Date.now() / 1000)): string {
  const payload = Buffer.from(JSON.stringify({
    email: ACCESS_EMAIL,
    uid: ACCESS_USER_ID,
    exp: nowSeconds + SESSION_DAYS * 24 * 60 * 60,
  })).toString('base64url');
  const signature = createHmac('sha256', accessKey()).update(payload).digest('base64url');
  return `${ACCESS_TOKEN_PREFIX}.${payload}.${signature}`;
}

export function accessSessionFromToken(token: string, nowSeconds = Math.floor(Date.now() / 1000)): AuthUser | null {
  const [prefix, payload, signature, extra] = token.split('.');
  if (prefix !== ACCESS_TOKEN_PREFIX || !payload || !signature || extra !== undefined) return null;
  const expected = createHmac('sha256', accessKey()).update(payload).digest('base64url');
  if (!sameSecret(signature, expected)) return null;
  try {
    const body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      email?: unknown;
      uid?: unknown;
      exp?: unknown;
    };
    if (body.email !== ACCESS_EMAIL || body.uid !== ACCESS_USER_ID || typeof body.exp !== 'number') return null;
    if (body.exp <= nowSeconds) return null;
    return { id: ACCESS_USER_ID, email: ACCESS_EMAIL };
  } catch {
    return null;
  }
}

function sessionCookie(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge,
  };
}

export async function requireUser(): Promise<AuthUser> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) throw new HttpError(401, '로그인이 필요합니다.', 'unauthorized');
  const access = accessSessionFromToken(token);
  if (access) return access;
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

async function persistAccessUser(user: AuthUser): Promise<AuthUser> {
  if (user.id !== ACCESS_USER_ID) return user;
  try {
    const rows = await query<{ id: string }>(
      `INSERT INTO users (id, email) VALUES ($1, $2)
       ON CONFLICT (email) DO UPDATE SET email = users.email
       RETURNING id`,
      [ACCESS_USER_ID, ACCESS_EMAIL],
    );
    const id = rows[0]?.id;
    if (!id) return user;
    return { id, email: ACCESS_EMAIL };
  } catch (error) {
    const detail = sanitizeDatabaseDetail(error instanceof Error ? error.message : 'database error');
    console.error('access-user.persist', detail);
    return user;
  }
}

export async function withUser(handler: (user: AuthUser) => Promise<Response>): Promise<Response> {
  try {
    const user = await persistAccessUser(await requireUser());
    return await handler(user);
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
  jar.set(SESSION_COOKIE, token, sessionCookie(SESSION_DAYS * 24 * 60 * 60));
  return email;
}

export async function openAccessSession(): Promise<string> {
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  const jar = await cookies();
  jar.set(SESSION_COOKIE, createAccessSessionToken(), sessionCookie(maxAge));
  return ACCESS_EMAIL;
}

export async function closeSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token && !accessSessionFromToken(token)) {
    await query(`DELETE FROM auth_sessions WHERE token_hash = $1`, [hashToken(token)]);
  }
  jar.set(SESSION_COOKIE, '', sessionCookie(0));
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
