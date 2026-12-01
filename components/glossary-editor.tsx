'use client';

import { useEffect, useState } from 'react';
import type { GlossaryItem } from '@/lib/types';

type Row = GlossaryItem & { key: string };

function toRows(items: GlossaryItem[]): Row[] {
  return items.map((item, index) => ({ ...item, key: `${index}-${item.src}` }));
}

export function GlossaryEditor() {
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState('용어집을 불러오는 중…');
  const [unauthorized, setUnauthorized] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const load = async () => {
      const response = await fetch('/api/glossary');
      if (response.status === 401) {
        setUnauthorized(true);
        setStatus('로그인이 필요합니다.');
        return;
      }
      if (!response.ok) {
        setStatus('용어집을 불러오지 못했습니다.');
        return;
      }
      const body = await response.json() as { items: GlossaryItem[] };
      setRows(toRows(body.items));
      setStatus(`${body.items.length}개 용어`);
    };
    void load();
  }, []);

  const update = (key: string, patch: Partial<GlossaryItem>) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const save = async () => {
    const items = rows
      .map((row) => ({ src: row.src.trim(), tgt: row.tgt.trim(), keyterm: row.keyterm }))
      .filter((row) => row.src || row.tgt);
    if (items.some((row) => !row.src || !row.tgt)) {
      setStatus('원어와 역어를 모두 입력하세요.');
      return;
    }
    setSaving(true);
    const response = await fetch('/api/glossary', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items }),
    });
    setSaving(false);
    if (response.status === 401) {
      setUnauthorized(true);
      setStatus('로그인이 필요합니다.');
      return;
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { message?: string };
      setStatus(body.message || '저장하지 못했습니다.');
      return;
    }
    const body = await response.json() as { items: GlossaryItem[] };
    setRows(toRows(body.items));
    setStatus(`저장했습니다. ${body.items.length}개`);
  };

  if (unauthorized) {
    return (
      <main className="mx-auto w-full max-w-[1120px] px-4 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))] md:px-8 md:py-10">
        <h1 className="text-[1.75rem] font-medium leading-tight md:text-[2rem]">용어집</h1>
        <p className="mt-4 max-w-xl text-sm leading-6 text-muted">로그인한 뒤에 금융 용어를 보고 고칠 수 있습니다.</p>
        <a href="/login?next=/glossary" className="solid mt-6 inline-flex min-h-11 items-center touch-manipulation">로그인</a>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-[1120px] px-4 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))] md:px-8 md:py-8">
      <h1 className="text-[1.75rem] font-medium leading-tight md:text-[2rem]">용어집</h1>
      <p className="mt-3 max-w-2xl text-sm leading-6 text-muted">
        여기서 고친 용어는 다음 연결의 인식 단어와 번역에 함께 쓰입니다. 키텀은 다음 연결부터 반영됩니다.
      </p>
      <p className="mt-4 text-xs text-muted">{status}</p>
      <div className="mt-3 max-w-3xl overflow-x-auto">
        <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
          <thead className="text-xs text-muted">
            <tr className="border-b border-line">
              <th className="py-2 pr-3 font-medium">원어</th>
              <th className="py-2 pr-3 font-medium">역어</th>
              <th className="py-2 pr-3 font-medium">키텀</th>
              <th className="py-2 font-medium" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-line">
                <td className="py-2 pr-3">
                  <input value={row.src} onChange={(event) => update(row.key, { src: event.target.value })} className="w-full bg-transparent outline-none" />
                </td>
                <td className="py-2 pr-3">
                  <input value={row.tgt} onChange={(event) => update(row.key, { tgt: event.target.value })} className="w-full bg-transparent outline-none" />
                </td>
                <td className="py-2 pr-3">
                  <input type="checkbox" checked={row.keyterm} onChange={(event) => update(row.key, { keyterm: event.target.checked })} aria-label={`${row.src} 키텀`} />
                </td>
                <td className="py-2 text-right">
                  <button type="button" onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))} className="text-xs text-accent">삭제</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex gap-4">
        <button
          type="button"
          onClick={() => setRows((current) => [...current, { key: `new-${Date.now()}`, src: '', tgt: '', keyterm: true }])}
          className="quiet-action"
        >
          용어 추가
        </button>
        <button type="button" onClick={() => void save()} disabled={saving} className="solid">
          {saving ? '저장 중…' : '저장'}
        </button>
      </div>
      <p className="mt-8 max-w-xl text-[0.6875rem] leading-5 text-muted">
        회사 SSO가 연결되면 이 화면은 관리자만 고칩니다.
      </p>
    </main>
  );
}
