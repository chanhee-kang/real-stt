import { z } from 'zod';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;

  constructor(status: number, message: string, code = 'error', retryAfter?: number) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function json(data: unknown, status = 200, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  headers.set('cache-control', 'no-store');
  return Response.json(data, { status, headers });
}

const SSL_ERROR_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
]);

const UNREACHABLE_CODES = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  '57P01',
]);

export function sanitizeDatabaseDetail(value: string): string {
  if (/postgres(?:ql)?:\/\//i.test(value) || /\bpassword=/i.test(value)) return 'database error (redacted)';
  return value;
}

function errorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error) || error.code == null) return '';
  return String(error.code);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return '';
}

function safeHostname(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('hostname' in error)) return null;
  const hostname = error.hostname;
  if (typeof hostname !== 'string' || !/^[a-z0-9.-]+$/i.test(hostname)) return null;
  const port = 'port' in error && (typeof error.port === 'number' || typeof error.port === 'string') ? String(error.port) : '';
  if (port && !/^\d+$/.test(port)) return hostname;
  return port ? `${hostname}:${port}` : hostname;
}

function isAuthFailure(code: string, text: string): boolean {
  if (code === '28P01' || code === '28000') return true;
  return /password authentication failed|tenant or user not found|authentication failed|no pg_hba\.conf entry/i.test(text);
}

function isSslFailure(code: string, text: string): boolean {
  if (SSL_ERROR_CODES.has(code) || code.startsWith('ERR_SSL')) return true;
  return /self-signed certificate|unable to verify the first certificate|certificate verify|ssl routines|ssl handshake|tls handshake|ssl3_get_record/i.test(text);
}

export function databaseFailure(error: unknown): { code: string; message: string } | null {
  const code = errorCode(error);
  const text = errorText(error);
  if (isAuthFailure(code, text)) {
    return {
      code: 'database_auth',
      message: '데이터베이스 인증에 실패했습니다. 트랜잭션 풀러 사용자 이름은 postgres.PROJECT_REF 형식이어야 합니다.',
    };
  }
  if (isSslFailure(code, text)) {
    return {
      code: 'database_ssl',
      message: '데이터베이스 SSL 연결에 실패했습니다. Supabase는 암호화된 연결이 필요합니다.',
    };
  }
  if (code === '53300') {
    return {
      code: 'database_capacity',
      message: '데이터베이스 연결 한도에 도달했습니다. Vercel에서는 트랜잭션 풀러 포트 6543을 사용하세요.',
    };
  }
  if (UNREACHABLE_CODES.has(code)) {
    const host = safeHostname(error);
    const where = host ? ` (${host})` : '';
    return {
      code: 'database_unreachable',
      message: `데이터베이스 호스트에 연결할 수 없습니다${where}. Vercel에서는 트랜잭션 풀러 포트 6543 주소를 사용하세요.`,
    };
  }
  return null;
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    const headers = new Headers({ 'cache-control': 'no-store' });
    if (error.retryAfter) headers.set('retry-after', String(error.retryAfter));
    return Response.json({ error: error.code, message: error.message }, { status: error.status, headers });
  }
  const failure = databaseFailure(error);
  if (failure) return json({ error: failure.code, message: failure.message }, 503);
  const code = errorCode(error);
  const detail = sanitizeDatabaseDetail(errorText(error) || 'database error');
  console.error(code ? `database ${code}: ${detail}` : detail);
  return json({ error: 'internal', message: '서버 오류가 발생했습니다.' }, 500);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new HttpError(400, 'JSON 본문이 필요합니다.', 'bad_request');
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, '요청 형식이 올바르지 않습니다.', 'bad_request');
  return parsed.data;
}

export function assertUuid(value: string, label = 'id'): string {
  if (!UUID_PATTERN.test(value)) throw new HttpError(400, `${label} 형식이 올바르지 않습니다.`, 'bad_request');
  return value;
}
