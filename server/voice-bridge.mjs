import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { WebSocket } from 'ws';

const SESSION_COOKIE = 'lt_session';
const ACCESS_EMAIL = 'test';
const ACCESS_USER_ID = '00000000-0000-4000-8000-000000000001';
const ACCESS_TOKEN_PREFIX = 'lt1';
const DEFAULT_VOICE_ID = '21m00Tcm4TlvDq8ikWAM';
const LANGUAGE = /^[a-z]{2,3}$/;

const ENTERPRISE_LIMIT = '실시간 음성 번역은 ElevenLabs Enterprise 워크스페이스에서만 열립니다. 단일 사용 토큰은 없고, API 키는 서버에만 둡니다.';
const MISSING_KEY = 'ELEVENLABS_API_KEY가 없습니다. Vercel 환경 변수에 이 이름을 넣고 다시 배포하세요.';

function sameSecret(input, expected) {
  const left = createHash('sha256').update(input).digest();
  const right = createHash('sha256').update(expected).digest();
  return timingSafeEqual(left, right);
}

function accessSession(token) {
  const [prefix, payload, signature, extra] = token.split('.');
  if (prefix !== ACCESS_TOKEN_PREFIX || !payload || !signature || extra !== undefined) return null;
  const expected = createHmac('sha256', createHash('sha256').update('lt-access-session-v1').digest()).update(payload).digest('base64url');
  if (!sameSecret(signature, expected)) return null;
  try {
    const body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (body.email !== ACCESS_EMAIL || body.uid !== ACCESS_USER_ID || typeof body.exp !== 'number') return null;
    if (body.exp <= Math.floor(Date.now() / 1000)) return null;
    return true;
  } catch {
    return null;
  }
}

function readCookie(header, name) {
  if (!header) return '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

function sendJson(socket, payload) {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify(payload));
}

function closeBoth(client, upstream, code = 1000) {
  if (client && client.readyState === WebSocket.OPEN) client.close(code);
  if (upstream && upstream.readyState === WebSocket.OPEN) upstream.close(code);
}

function upstreamUrl(targetLanguage, sourceLanguage, voiceId) {
  const params = new URLSearchParams();
  params.set('target_language', targetLanguage);
  if (sourceLanguage) params.set('source_language', sourceLanguage);
  params.set('voice_id', voiceId);
  params.set('input_format', 'pcm_16000');
  params.set('output_format', 'pcm_16000');
  params.set('tts_model_id', 'eleven_flash_v2_5');
  params.set('eagerness', 'high');
  params.set('apply_text_normalization', 'off');
  return `wss://api.elevenlabs.io/v1/translation/realtime?${params.toString()}`;
}

export function handleVoiceConnection(client, request) {
  const url = new URL(request.url ?? '', 'http://localhost');
  const targetLanguage = url.searchParams.get('target_language') ?? '';
  const sourceLanguage = url.searchParams.get('source_language') ?? '';
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim() ?? '';
  const voiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || DEFAULT_VOICE_ID;
  const token = readCookie(request.headers.cookie, SESSION_COOKIE);

  const fail = (message) => {
    sendJson(client, { message_type: 'error', error: message });
    client.close(1008, 'rejected');
  };

  if (!accessSession(token)) {
    fail('로그인이 필요합니다.');
    return;
  }
  if (!LANGUAGE.test(targetLanguage) || (sourceLanguage && !LANGUAGE.test(sourceLanguage))) {
    fail('번역 언어가 올바르지 않습니다.');
    return;
  }
  if (!apiKey) {
    fail(MISSING_KEY);
    return;
  }

  let upstream = null;
  const pending = [];
  let upstreamOpen = false;

  const openUpstream = () => {
    upstream = new WebSocket(upstreamUrl(targetLanguage, sourceLanguage, voiceId), {
      headers: { 'xi-api-key': apiKey },
    });
    upstream.on('unexpected-response', (_request, response) => {
      response.resume();
      const status = response.statusCode ?? 0;
      const message = status === 401 || status === 403
        ? ENTERPRISE_LIMIT
        : status === 429
          ? 'ElevenLabs 사용 한도에 도달했습니다.'
          : `실시간 음성 번역 연결에 실패했습니다. (HTTP ${status})`;
      console.error('voice-bridge.upstream', status);
      fail(message);
      upstream?.terminate();
    });
    upstream.on('open', () => {
      upstreamOpen = true;
      for (const message of pending) upstream.send(message);
      pending.length = 0;
    });
    upstream.on('message', (data, isBinary) => {
      if (isBinary || client.readyState !== WebSocket.OPEN) return;
      client.send(data.toString());
    });
    upstream.on('close', () => {
      if (client.readyState === WebSocket.OPEN) client.close(1000);
    });
    upstream.on('error', () => {
      console.error('voice-bridge.upstream-error');
      if (client.readyState === WebSocket.OPEN) fail('실시간 음성 번역 서버에 연결하지 못했습니다.');
    });
  };

  client.on('message', (data, isBinary) => {
    if (isBinary) return;
    let payload;
    try {
      payload = JSON.parse(data.toString());
    } catch {
      return;
    }
    const messageType = payload?.message_type;
    let forwarded = null;
    if (messageType === 'input_audio_chunk' && typeof payload.audio_base_64 === 'string' && payload.audio_base_64.length <= 200_000) {
      forwarded = JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: payload.audio_base_64 });
    } else if (messageType === 'end_of_stream') {
      forwarded = JSON.stringify({ message_type: 'end_of_stream' });
    }
    if (!forwarded) return;
    if (!upstream) openUpstream();
    if (upstreamOpen && upstream?.readyState === WebSocket.OPEN) upstream.send(forwarded);
    else pending.push(forwarded);
  });

  client.on('close', () => closeBoth(client, upstream));
  client.on('error', () => closeBoth(client, upstream, 1011));
}
