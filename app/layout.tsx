import type { Metadata, Viewport } from "next";
import { SiteHeader } from "@/components/site-header";
import { ThemeSync } from "@/components/theme-sync";
import "@fontsource/pretendard/400.css";
import "@fontsource/pretendard/500.css";
import "@fontsource/pretendard/600.css";
import "./globals.css";

const themeBoot = `try{var t=localStorage.getItem('lt.theme');document.documentElement.dataset.theme=t==='dark'?'dark':'light'}catch(e){document.documentElement.dataset.theme='light'}`;

export const metadata: Metadata = {
  title: "실시간 번역",
  description: "해외 회의·뉴스용 실시간 전사와 번역. 마이크, 시스템 오디오, 로컬 파일을 지원합니다.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f6f8" },
    { media: "(prefers-color-scheme: dark)", color: "#121417" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" data-theme="light" className="h-full antialiased">
      <body className="flex min-h-dvh flex-col bg-paper text-ink">
        <script dangerouslySetInnerHTML={{ __html: themeBoot }} />
        <ThemeSync />
        <SiteHeader />
        {children}
      </body>
    </html>
  );
}
