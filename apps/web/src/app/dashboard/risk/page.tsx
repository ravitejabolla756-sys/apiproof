'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, RefreshCw } from 'lucide-react';

type RiskData = { evidence: { status: 'COMPLETE' | 'INCOMPLETE' | 'UNAVAILABLE'; repositoryCount: number; completedRepositoryCount: number; latestCompletedAt: string | null; stale: boolean }; severity: Record<string, { open: number; resolved: number; total: number }> };

export default function RiskPage() {
  const [data, setData] = useState<RiskData | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  async function loadRisk() {
    setState('loading');
    try {
      const response = await fetch('/api/workspace/risk', { cache: 'no-store' });
      if (!response.ok) throw new Error();
      setData(await response.json() as RiskData);
      setState('ready');
    } catch { setState('unavailable'); }
  }
  useEffect(() => { void loadRisk(); }, []);
  return <div className="w-full max-w-5xl space-y-6">
    <div className="flex flex-col gap-4 border-b border-[#E8E8E5] pb-6 sm:flex-row sm:items-center sm:justify-between"><div><Link href="/dashboard" className="text-xs text-[#686868] hover:underline">← Dashboard</Link><h1 className="mt-3 flex items-center gap-2 text-3xl font-medium"><AlertTriangle className="h-6 w-6 text-amber-700" />Organization risk</h1><p className="mt-2 text-xs text-[#686868]">Evidence-backed findings from completed scans. Partial coverage is never presented as a complete posture.</p></div><button type="button" onClick={() => void loadRisk()} disabled={state === 'loading'} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-[#D9D9D4] px-3 text-xs font-medium hover:bg-[#F6F6F4] disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" />Refresh</button></div>
    {state === 'loading' && <p role="status" className="text-xs text-[#686868]">Loading risk evidence…</p>}
    {state === 'unavailable' && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Risk evidence is unavailable until authorized completed-scan records are readable.</p>}
    {state === 'ready' && data && <><section className={`rounded-2xl border p-5 ${data.evidence.status === 'COMPLETE' && !data.evidence.stale ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}><p className="text-[11px] font-semibold uppercase tracking-wide">Evidence status: {data.evidence.status}</p><p className="mt-2 text-xs">{data.evidence.completedRepositoryCount} of {data.evidence.repositoryCount} active repositories have completed scans.{data.evidence.stale ? ' The newest completed scan is stale.' : ''}</p>{data.evidence.latestCompletedAt && <p className="mt-1 text-[11px] text-[#686868]">Latest completed scan: {new Date(data.evidence.latestCompletedAt).toLocaleString()}</p>}</section><section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{Object.entries(data.severity).map(([severity, counts]) => <div key={severity} className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><p className="text-xs capitalize text-[#686868]">{severity}</p><p className="mt-2 text-3xl font-semibold">{counts.open}</p><p className="mt-1 text-[11px] text-[#686868]">open · {counts.resolved} resolved · {counts.total} total</p></div>)}</section></>}
  </div>;
}
