'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

type Analytics = { period: { from: string; to: string }; evidence: { completeness: string }; scans: { total: number }; findings: { total: number; bySeverity: Record<string, number> }; migrations: { proposed: number }; pullRequests: { created: number } };

export default function AnalyticsPage() {
  const [data, setData] = useState<Analytics | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [activePeriod, setActivePeriod] = useState({ from: '', to: '' });
  const loadAnalytics = useCallback(async () => {
    setState('loading');
    try {
      const query = new URLSearchParams();
      if (activePeriod.from) query.set('from', new Date(activePeriod.from).toISOString());
      if (activePeriod.to) query.set('to', new Date(activePeriod.to).toISOString());
      const queryString = query.toString();
      const response = await fetch(`/api/workspace/analytics${queryString ? `?${queryString}` : ''}`, { cache: 'no-store' });
      const payload: unknown = await response.json();
      if (!response.ok || !payload || typeof payload !== 'object') throw new Error();
      setData(payload as Analytics);
      setState('ready');
    } catch { setState('unavailable'); }
  }, [activePeriod]);
  useEffect(() => { void loadAnalytics(); }, [loadAnalytics]);
  function applyPeriod(event: FormEvent<HTMLFormElement>) { event.preventDefault(); setActivePeriod(period); }
  const exportHref = data ? `/api/workspace/analytics?format=csv&from=${encodeURIComponent(data.period.from)}&to=${encodeURIComponent(data.period.to)}` : '/api/workspace/analytics?format=csv';
  return <div className="w-full max-w-5xl space-y-6"><div className="border-b border-[#E8E8E5] pb-6"><Link href="/dashboard" className="text-xs text-[#686868] hover:underline">← Dashboard</Link><h1 className="mt-3 text-3xl font-medium">Organization analytics</h1><p className="mt-2 text-xs text-[#686868]">Measured activity from persisted workspace records. No estimates are shown.</p></div><form onSubmit={applyPeriod} className="grid gap-3 rounded-2xl border border-[#E8E8E5] bg-white p-5 sm:grid-cols-2" aria-label="Analytics period"><label className="text-xs text-[#686868]">From<input type="datetime-local" value={period.from} onChange={(event) => setPeriod({ ...period, from: event.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label><label className="text-xs text-[#686868]">To<input type="datetime-local" value={period.to} onChange={(event) => setPeriod({ ...period, to: event.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label><Button type="submit" className="min-h-11 sm:col-span-2">Apply period</Button></form>{state === 'loading' && <p role="status" className="text-xs text-[#686868]">Loading measured analytics…</p>}{state === 'unavailable' && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Analytics are unavailable until authorized workspace evidence is readable.</p>}{state === 'ready' && data && <><p className="text-[11px] text-[#686868]">{data.period.from} – {data.period.to} · evidence: {data.evidence.completeness}</p><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{[['Scans', data.scans.total], ['Findings', data.findings.total], ['Migrations', data.migrations.proposed], ['Pull requests', data.pullRequests.created]].map(([label, value]) => <div key={String(label)} className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><p className="text-xs text-[#686868]">{label}</p><p className="mt-2 text-3xl font-semibold">{value}</p></div>)}</div><section className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><h2 className="text-sm font-semibold">Severity distribution</h2><div className="mt-4 grid gap-3 sm:grid-cols-2">{Object.entries(data.findings.bySeverity).map(([severity, count]) => <div key={severity} className="flex justify-between rounded-lg bg-[#F6F6F4] px-3 py-2 text-xs"><span className="capitalize">{severity}</span><strong>{count}</strong></div>)}</div></section><a href={exportHref} className="text-xs font-medium text-purple-700 hover:underline">Download measured CSV export →</a></>}</div>;
}
