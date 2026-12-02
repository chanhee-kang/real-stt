# 실시간 번역

브라우저에서 마이크, 탭 오디오, 시스템 오디오, 로컬 파일을 받아 ElevenLabs Scribe로 실시간 전사합니다. 문장이 확정되면 DeepL(`DEEPL_API_KEY`)이 먼저 번역해 자막을 띄우고, Claude Haiku가 맥락·용어집으로 다듬어 교체합니다. DeepL이 없거나 실패하면 Haiku만 사용합니다. 브라우저는 ElevenLabs WebSocket에 직접 붙고, 서버는 토큰 발급과 번역 SSE 프록시만 합니다. API 키는 서버 환경변수에만 둡니다.

## 실행

PostgreSQL 16이 로컬에 있어야 합니다.

```bash
sudo pg_ctlcluster 16 main start
cd /agent/live-translator
cp .env.example .env
set -a && source .env && set +a
npm install
npm run db:setup
npm run typecheck
npm run dev
```

개발 서버: http://127.0.0.1:3000

`ELEVENLABS_API_KEY`와 `ANTHROPIC_API_KEY`가 비어 있으면 화면은 열리지만 실시간 전사는 시작되지 않습니다. `DEEPL_API_KEY`는 선택이며 Free(`:fx`)·Pro 모두 됩니다. 키를 지어내지 않습니다.

## 인증

회사 SSO 발급자가 없어 OIDC를 넣지 않았습니다. `/login`에서 이메일을 받으면 httpOnly 쿠키 `lt_session`을 발급하고, 8장 API는 세션이 없으면 401입니다. `AUTH_ISSUER`, `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`는 자리만 있습니다. 실제 배포에서는 `requireUser()` 안을 SSO 세션 확인으로 바꾸면 됩니다.

용어집 편집은 임시로 로그인한 사용자에게 열려 있습니다. SSO가 연결되면 관리자 역할로 제한합니다.

## 나중에

이 저장소의 1차 범위 밖입니다.

- Kubernetes / Vercel 배포
- Electron (macOS 시스템 오디오)
- 화자 분리 UI (`diarize`)
- Picture-in-Picture 자막 창
- 파일 배치 모드
- 세션 종료 후 요약
- 이메일 알림
- 예산 하드 스톱

지연 수용 테스트(발화 후 0.5초, 번역 1.5초)는 실제 API 키와 마이크가 있어야 하며 이 환경에서는 돌리지 않습니다. 개발용 지연 계측 패널은 같은 표본을 `POST /api/metrics`로 보냅니다.
