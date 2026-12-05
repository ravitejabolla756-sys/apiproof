'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, RefreshCw } from 'lucide-react';

type RiskFinding = { id: string; repositoryId: string; repositoryName: string; provider: string; changeId: string; severity: string; status: string; filePath: string; lineNumber: number; createdAt: string };
type RiskData = { evidence: { status: 'COMPLETE' | 'INCOMPLETE' | 'UNAVAILABLE'; repositoryCount: number; completedRepositoryCount: number; latestCompletedAt: string | null; stale: boolean }; severity: Record<string, { open: number; resolved: number; total: number }>; findings: RiskFinding[] };
const severityOptions = ['', 'critical', 'high', 'medium', 'low'] as const;
const statusOptions = ['', 'open', 'resolved', 'pr_created', 'planned', 'verification_failed'] as const;

export default function RiskPage() {
  const [data, setData] = useState<RiskData | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [severity, setSeverity] = useState('');
  const [status, setStatus] = useState('');
  const [provider, setProvider] = useState('');
  const [repositoryId, setRepositoryId] = useState('');

  async function loadRisk() {
    setState('loading');
    try {
      const params = new URLSearchParams();
      if (severity) params.set('severity', severity);
      if (status) params.set('status', status);
      if (provider.trim()) params.set('provider', provider.trim());
      if (repositoryId.trim()) params.set('repositoryId', repositoryId.trim());
      const response = await fetch(`/api/workspace/risk${params.size ? `?${params}` : ''}`, { cache: 'no-store' });
      if (!response.ok) throw new Error();
      setData(await response.json() as RiskData);
      setState('ready');
    } catch { setState('unavailable'); }
  }

  useEffect(() => { void loadRisk(); }, []);

  return <div className="w-full max-w-5xl space-y-6">
    <div className="flex flex-col gap-4 border-b border-[#E8E8E5] pb-6 sm:flex-row sm:items-center sm:justify-between"><div><Link href="/dashboard" className="text-xs text-[#686868] hover:underline">← Dashboard</Link><h1 className="mt-3 flex items-center gap-2 text-3xl font-medium"><AlertTriangle className="h-6 w-6 text-amber-700" />Organization risk</h1><p className="mt-2 text-xs text-[#686868]">Evidence-backed findings from completed scans. Partial coverage is never presented as a complete posture.</p></div><button type="button" onClick={() => void loadRisk()} disabled={state === 'loading'} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-[#D9D9D4] px-3 text-xs font-medium hover:bg-[#F6F6F4] disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" />Refresh</button></div>
    <form onSubmit={(event) => { event.preventDefault(); void loadRisk(); }} className="grid gap-3 rounded-2xl border border-[#E8E8E5] bg-white p-5 sm:grid-cols-2 lg:grid-cols-4"><label className="text-xs text-[#686868]">Severity<select value={severity} onChange={(event) => setSeverity(event.target.value)} className="mt-1 min-h-10 w-full rounded-lg border border-[#D8D8D4] bg-white px-3 text-base text-[#111111]">{severityOptions.map((value) => <option key={value} value={value}>{value || 'All severities'}</option>)}</select></label><label className="text-xs text-[#686868]">Status<select value={status} onChange={(event) => setStatus(event.target.value)} className="mt-1 min-h-10 w-full rounded-lg border border-[#D8D8D4] bg-white px-3 text-base text-[#111111]">{statusOptions.map((value) => <option key={value} value={value}>{value || 'All statuses'}</option>)}</select></label><label className="text-xs text-[#686868]">Provider<input value={provider} onChange={(event) => setProvider(event.target.value)} placeholder="github" className="mt-1 min-h-10 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label><label className="text-xs text-[#686868]">Repository ID<input value={repositoryId} onChange={(event) => setRepositoryId(event.target.value)} placeholder="Optional repository" className="mt-1 min-h-10 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label><div className="sm:col-span-2 lg:col-span-4"><button type="submit" disabled={state === 'loading'} className="min-h-10 rounded-lg bg-[#111111] px-4 text-xs font-medium text-white disabled:opacity-50">Apply filters</button><span className="ml-3 text-[11px] text-[#686868]">Filters apply only to persisted, completed-scan evidence.</span></div></form>
    {state === 'loading' && <p role="status" className="text-xs text-[#686868]">Loading risk evidence…</p>}
    {state === 'unavailable' && <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Risk evidence is unavailable until authorized completed-scan records are readable.</p>}
    {state === 'ready' && data && <><section className={`rounded-2xl border p-5 ${data.evidence.status === 'COMPLETE' && !data.evidence.stale ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}><p className="text-[11px] font-semibold uppercase tracking-wide">Evidence status: {data.evidence.status}</p><p className="mt-2 text-xs">{data.evidence.completedRepositoryCount} of {data.evidence.repositoryCount} active repositories have completed scans.{data.evidence.stale ? ' The newest completed scan is stale.' : ''}</p>{data.evidence.latestCompletedAt && <p className="mt-1 text-[11px] text-[#686868]">Latest completed scan: {new Date(data.evidence.latestCompletedAt).toLocaleString()}</p>}</section><section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{Object.entries(data.severity).map(([riskSeverity, counts]) => <div key={riskSeverity} className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><p className="text-xs capitalize text-[#686868]">{riskSeverity}</p><p className="mt-2 text-3xl font-semibold">{counts.open}</p><p className="mt-1 text-[11px] text-[#686868]">open · {counts.resolved} resolved · {counts.total} total</p></div>)}</section><section className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-semibold">Affected findings</h2><p className="mt-1 text-[11px] text-[#686868]">Bounded drill-down from selected evidence filters. Results are tenant-scoped and read-only here.</p></div><span className="text-[11px] text-[#686868]">{data.findings.length} shown · max 100</span></div>{data.findings.length === 0 ? <p className="mt-4 text-xs text-[#686868]">No findings match the selected evidence filters.</p> : <div className="mt-4 space-y-3">{data.findings.map((finding) => <article key={finding.id} className="rounded-xl border border-[#E8E8E5] p-4"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold">{finding.repositoryName} · {finding.provider}</p><span className="rounded-full border border-[#D9D9D4] px-2 py-1 text-[10px] font-semibold uppercase">{finding.severity} · {finding.status}</span></div><p className="mt-2 break-words text-[11px] text-[#686868]">{finding.changeId} · {finding.filePath}:{finding.lineNumber}</p><Link href={`/dashboard/findings/${encodeURIComponent(finding.id)}`} className="mt-3 inline-flex min-h-10 items-center rounded-lg border border-purple-200 bg-purple-50 px-3 text-[11px] font-medium text-purple-900 hover:bg-purple-100">Open finding review</Link></article>)}</div>}</section></>}
  </div>;
}
