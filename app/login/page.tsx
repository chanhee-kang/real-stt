import { Suspense } from "react";
import type { Metadata } from "next";
import { LoginForm } from "@/components/login-form";

export const metadata: Metadata = { title: "로그인 · 실시간 번역" };

export default function LoginPage() {
  return (
    <Suspense fallback={<p className="px-5 py-16 text-sm text-muted">로그인 화면을 불러오는 중…</p>}>
      <LoginForm />
    </Suspense>
  );
}
