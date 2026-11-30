import type { Metadata } from "next";
import { GlossaryEditor } from "@/components/glossary-editor";

export const metadata: Metadata = { title: "용어집 · 실시간 번역" };

export default function GlossaryPage() {
  return <GlossaryEditor />;
}
