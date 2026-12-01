'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

export function SiteHeader() {
  const router = useRouter();
  const pathname = usePathname();
  const [email, setEmail] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    const load = async () => {
      const id = requestId.current + 1;
      requestId.current = id;
      const response = await fetch('/api/auth/me', { cache: 'no-store' });
      if (id !== requestId.current) return;
      if (!response.ok) {
        setEmail(null);
        return;
      }
      const body = await response.json() as { email?: string };
      setEmail(body.email ?? null);
    };
    const onAuth = () => { void load(); };
    void load();
    window.addEventListener('auth-changed', onAuth);
    return () => window.removeEventListener('auth-changed', onAuth);
  }, []);

  const logout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setEmail(null);
    window.dispatchEvent(new Event('auth-changed'));
    router.push('/');
  };

  if (pathname === '/') return null;

  const mark = (href: string) => {
    const current = href === '/' ? pathname === '/' : pathname.startsWith(href);
    return current
      ? 'text-ink shadow-[inset_0_-1px_0_0_var(--color-ink)]'
      : 'text-muted hover:text-ink';
  };

  return (
    <header className="border-b border-line bg-surface pt-[env(safe-area-inset-top)] shadow-[var(--shadow-1)]">
      <div className="mx-auto flex min-h-12 w-full max-w-[1120px] flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-1.5 md:px-8 md:py-2">
        <Link href="/" className="inline-flex min-h-11 items-center gap-2 text-[0.9375rem] font-semibold tracking-tight">
          <span className="app-brand-mark" aria-hidden="true">실</span>
          실시간 번역
        </Link>
        <nav className="flex flex-wrap items-center justify-end gap-x-1 gap-y-1 text-[0.8125rem]">
          <Link href="/" className={`inline-flex min-h-11 items-center px-2.5 ${mark('/')}`}>번역</Link>
          <Link href="/glossary" className={`inline-flex min-h-11 items-center px-2.5 ${mark('/glossary')}`}>용어집</Link>
          {email ? (
            <>
              <span className="hidden max-w-[14rem] truncate text-xs text-muted lg:inline">{email}</span>
              <button type="button" onClick={() => void logout()} className="inline-flex min-h-11 items-center px-2.5 text-muted hover:text-ink">로그아웃</button>
            </>
          ) : (
            <Link href="/login" className={`inline-flex min-h-11 items-center px-2.5 ${mark('/login')}`}>로그인</Link>
          )}
        </nav>
      </div>
    </header>
  );
}
