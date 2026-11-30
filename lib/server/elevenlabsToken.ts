export type TokenFailureCode = 'upstream_auth' | 'upstream_quota' | 'upstream_network' | 'upstream';

export type TokenFailure = {
  status: number;
  code: TokenFailureCode;
  message: string;
};

const NETWORK_CODES = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

const MISSING_KEY_MESSAGE = 'ELEVENLABS_API_KEY가 없습니다. Vercel 환경 변수에 이 이름으로 ElevenLabs API 키를 넣고 다시 배포하세요.';

export function missingElevenLabsKey(): { status: number; code: 'not_configured'; message: string } {
  return { status: 503, code: 'not_configured', message: MISSING_KEY_MESSAGE };
}

function readStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return null;
  return typeof error.statusCode === 'number' ? error.statusCode : null;
}

function readDetailCode(body: unknown, depth = 0): string {
  if (depth > 3 || body == null) return '';
  if (typeof body === 'string') {
    const match = body.match(/\b(quota_exceeded|invalid_api_key|unauthorized|rate_limit_exceeded)\b/);
    return match?.[1] ?? '';
  }
  if (typeof body !== 'object') return '';
  const record = body as Record<string, unknown>;
  for (const key of ['status', 'code', 'type']) {
    const value = record[key];
    if (typeof value === 'string' && /^[a-z0-9_]{1,40}$/.test(value)) return value;
  }
  if ('detail' in record) return readDetailCode(record.detail, depth + 1);
  if ('error' in record) return readDetailCode(record.error, depth + 1);
  return '';
}

function errorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error) || error.code == null) return '';
  return String(error.code);
}

function isNetworkFailure(error: unknown, seen: Set<unknown>): boolean {
  if (error == null || seen.has(error)) return false;
  if (typeof error !== 'object') return false;
  seen.add(error);
  if (error instanceof Error && error.name === 'ElevenLabsTimeoutError') return true;
  if (NETWORK_CODES.has(errorCode(error))) return true;
  const message = error instanceof Error ? error.message : '';
  if (/timeout exceeded|fetch failed|network error|getaddrinfo|econnreset|enotfound/i.test(message)) return true;
  if ('cause' in error) return isNetworkFailure(error.cause, seen);
  return false;
}

export function describeTokenFailure(error: unknown): TokenFailure {
  const upstreamStatus = readStatus(error);
  const detail = typeof error === 'object' && error !== null && 'body' in error ? readDetailCode(error.body) : '';
  if (isNetworkFailure(error, new Set())) {
    return {
      status: 503,
      code: 'upstream_network',
      message: 'ElevenLabs 서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요.',
    };
  }
  if (upstreamStatus === 429 || detail === 'quota_exceeded' || detail === 'rate_limit_exceeded') {
    return {
      status: 429,
      code: 'upstream_quota',
      message: 'ElevenLabs 사용 한도에 도달했습니다. 계정 크레딧과 요금제를 확인하세요.',
    };
  }
  if (upstreamStatus === 401 || upstreamStatus === 403 || detail === 'invalid_api_key' || detail === 'unauthorized') {
    return {
      status: 502,
      code: 'upstream_auth',
      message: 'ElevenLabs가 API 키를 거부했습니다. Vercel의 ELEVENLABS_API_KEY가 올바른 키인지 확인하세요.',
    };
  }
  const statusLabel = upstreamStatus == null ? '' : ` (HTTP ${upstreamStatus})`;
  return {
    status: 502,
    code: 'upstream',
    message: `ElevenLabs 토큰 발급에 실패했습니다${statusLabel}. 키와 요금제를 확인한 뒤 다시 시도하세요.`,
  };
}
