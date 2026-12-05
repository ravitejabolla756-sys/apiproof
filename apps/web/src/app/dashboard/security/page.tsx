'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

type SecurityData = { evidence: { pageSize: number }; actionCounts: Record<string, number>; events: Array<{ id: string; action: string; targetType: string; createdAt: string }> };

export default function SecurityCenterPage() {
  const [data, setData] = useState<SecurityData | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  useEffect(() => { void fetch('/api/workspace/security', { cache: 'no-store' }).then(async (response) => { if (!response.ok) throw new Error(); setData(await response.json() as SecurityData); setState('ready'); }).catch(() => setState('unavailable')); }, []);
  return <div className="w-full max-w-5xl space-y-6"><div className="border-b border-[#E8E8E5] pb-6"><Link href="/dashboard" className="text-xs text-[#686868] hover:underline">← Dashboard</Link><h1 className="mt-3 text-3xl font-medium">Security center</h1><p className="mt-2 text-xs text-[#686868]">Redacted workspace audit evidence and recent security-relevant actions.</p></div>{state === 'loading' && <p role="status" className="text-xs text-[#686868]">Loading security evidence…</p>}{state === 'unavailable' && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Security evidence is unavailable until the authorized audit store is readable.</p>}{state === 'ready' && data && <><p className="text-[11px] text-[#686868]">{data.evidence.pageSize} recent redacted events loaded.</p><section className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><h2 className="text-sm font-semibold">Action counts</h2><div className="mt-4 grid gap-2 sm:grid-cols-2">{Object.entries(data.actionCounts).map(([action, count]) => <div key={action} className="flex justify-between rounded-lg bg-[#F6F6F4] px-3 py-2 text-xs"><span>{action}</span><strong>{count}</strong></div>)}</div></section><section className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><h2 className="text-sm font-semibold">Recent events</h2><ul className="mt-4 space-y-2">{data.events.map((event) => <li key={event.id} className="flex justify-between gap-3 rounded-lg border border-[#E8E8E5] px-3 py-2 text-xs"><span>{event.action} · {event.targetType}</span><time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time></li>)}</ul></section></>}</div>;
}
