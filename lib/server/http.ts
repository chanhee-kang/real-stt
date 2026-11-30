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

function databaseUnavailable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  const code = String(error.code);
  return ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', '57P01', '53300'].includes(code);
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    const headers = new Headers({ 'cache-control': 'no-store' });
    if (error.retryAfter) headers.set('retry-after', String(error.retryAfter));
    return Response.json({ error: error.code, message: error.message }, { status: error.status, headers });
  }
  if (databaseUnavailable(error)) {
    return json({ error: 'database', message: '데이터베이스에 연결할 수 없습니다.' }, 503);
  }
  console.error(error);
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
