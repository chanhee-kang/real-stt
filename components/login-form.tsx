'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    setPending(false);
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { message?: string };
      setError(body.message || '로그인하지 못했습니다.');
      return;
    }
    const next = params.get('next') || '/';
    const destination = next.startsWith('/') && !next.startsWith('//') ? next : '/';
    window.dispatchEvent(new Event('auth-changed'));
    router.push(destination);
  };

  return (
    <main className="mx-auto flex w-full max-w-[1120px] flex-col px-5 pt-10 pb-[max(2.5rem,env(safe-area-inset-bottom))] md:px-8 md:py-16">
      <div className="w-full max-w-md">
      <p className="text-xs text-muted">실시간 번역</p>
      <h1 className="mt-2 text-[1.75rem] font-medium leading-tight md:text-[2rem]">로그인</h1>
      <p className="mt-4 text-sm leading-6 text-muted">
        이메일로 이 브라우저의 세션을 엽니다. 접속 계정은 비밀번호가 필요하며, 세션은 이 기기에만 남습니다.
      </p>
      <form noValidate onSubmit={(event) => void submit(event)} className="mt-8 flex flex-col gap-4">
        <label className="field">
          이메일
          <input
            type="text"
            name="username"
            inputMode="text"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="underline-control w-full min-h-11 text-base"
          />
        </label>
        <label className="field">
          비밀번호
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            className="underline-control w-full min-h-11 text-base"
          />
        </label>
        {error && <p className="note is-error">{error}</p>}
        <button type="submit" disabled={pending} className="solid min-h-11 w-full touch-manipulation sm:w-fit">
          {pending ? '확인 중…' : '세션 시작'}
        </button>
      </form>
      <p className="mt-8 max-w-sm text-[0.6875rem] leading-5 text-muted">
        회사 SSO가 연결되면 이 입구는 그 로그인으로 바뀝니다.
      </p>
      </div>
    </main>
  );
}
