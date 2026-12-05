'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

type SecurityEvent = { id: string; action: string; targetType: string; createdAt: string };
type SecurityData = { evidence: { pageSize: number; complete: boolean }; actionCounts: Record<string, number>; targetTypeCounts: Record<string, number>; events: SecurityEvent[]; nextCursor: string | null };
type SecurityFilters = { action: string; targetType: string; search: string; from: string; before: string };

function parseSecurityData(payload: unknown): SecurityData | null {
  if (!payload || typeof payload !== 'object') return null;
  const value = payload as { evidence?: unknown; actionCounts?: unknown; targetTypeCounts?: unknown; events?: unknown; nextCursor?: unknown };
  if (!value.evidence || typeof value.evidence !== 'object' || !value.actionCounts || typeof value.actionCounts !== 'object' || !value.targetTypeCounts || typeof value.targetTypeCounts !== 'object' || !Array.isArray(value.events) || (value.nextCursor !== null && typeof value.nextCursor !== 'string')) return null;
  const evidence = value.evidence as { pageSize?: unknown; complete?: unknown };
  if (typeof evidence.pageSize !== 'number' || typeof evidence.complete !== 'boolean') return null;
  const events: SecurityEvent[] = [];
  for (const entry of value.events) {
    if (!entry || typeof entry !== 'object') return null;
    const event = entry as Partial<SecurityEvent>;
    if (typeof event.id !== 'string' || typeof event.action !== 'string' || typeof event.targetType !== 'string' || typeof event.createdAt !== 'string') return null;
    events.push({ id: event.id, action: event.action, targetType: event.targetType, createdAt: event.createdAt });
  }
  const actionCounts: Record<string, number> = {};
  for (const [key, count] of Object.entries(value.actionCounts as Record<string, unknown>)) if (typeof count === 'number') actionCounts[key] = count;
  const targetTypeCounts: Record<string, number> = {};
  for (const [key, count] of Object.entries(value.targetTypeCounts as Record<string, unknown>)) if (typeof count === 'number') targetTypeCounts[key] = count;
  return { evidence: { pageSize: evidence.pageSize, complete: evidence.complete }, actionCounts, targetTypeCounts, events, nextCursor: value.nextCursor as string | null };
}

export default function SecurityCenterPage() {
  const [data, setData] = useState<SecurityData | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [filters, setFilters] = useState<SecurityFilters>({ action: '', targetType: '', search: '', from: '', before: '' });
  const [activeFilters, setActiveFilters] = useState<SecurityFilters>({ action: '', targetType: '', search: '', from: '', before: '' });
  const [loadingMore, setLoadingMore] = useState(false);

  const loadSecurity = useCallback(async (nextCursor?: string, append = false) => {
    if (append) setLoadingMore(true); else setState('loading');
    try {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(activeFilters)) if (value) query.set(key, value);
      if (nextCursor) query.set('cursor', nextCursor);
      const response = await fetch(`/api/workspace/security?${query.toString()}`, { cache: 'no-store' });
      const parsed = parseSecurityData(await response.json());
      if (!response.ok || !parsed) throw new Error();
      setData((current) => append && current ? { ...parsed, events: [...current.events, ...parsed.events] } : parsed);
      setState('ready');
    } catch { if (!append) setState('unavailable'); }
    finally { setLoadingMore(false); }
  }, [activeFilters]);

  useEffect(() => { void loadSecurity(); }, [loadSecurity]);
  function applyFilters(event: FormEvent<HTMLFormElement>) { event.preventDefault(); setActiveFilters(filters); }
  return <div className="w-full max-w-5xl space-y-6"><div className="border-b border-[#E8E8E5] pb-6"><Link href="/dashboard" className="text-xs text-[#686868] hover:underline">← Dashboard</Link><h1 className="mt-3 text-3xl font-medium">Security center</h1><p className="mt-2 text-xs text-[#686868]">Redacted workspace audit evidence and recent security-relevant actions.</p></div><form onSubmit={applyFilters} className="grid gap-3 rounded-2xl border border-[#E8E8E5] bg-white p-5 sm:grid-cols-2 lg:grid-cols-5" aria-label="Security evidence filters"><label className="text-xs text-[#686868]">Action<input value={filters.action} onChange={(event) => setFilters({ ...filters, action: event.target.value })} placeholder="finding_workflow" className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label><label className="text-xs text-[#686868]">Target type<input value={filters.targetType} onChange={(event) => setFilters({ ...filters, targetType: event.target.value })} placeholder="finding" className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label><label className="text-xs text-[#686868]">Search action/type<input value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value })} placeholder="notification" className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label><label className="text-xs text-[#686868]">From<input type="datetime-local" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label><label className="text-xs text-[#686868]">Before<input type="datetime-local" value={filters.before} onChange={(event) => setFilters({ ...filters, before: event.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label><Button type="submit" className="min-h-11 sm:col-span-2 lg:col-span-5">Apply filters</Button></form>{state === 'loading' && <p role="status" className="text-xs text-[#686868]">Loading security evidence…</p>}{state === 'unavailable' && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Security evidence is unavailable until the authorized audit store is readable.</p>}{state === 'ready' && data && <><p className="text-[11px] text-[#686868]">{data.evidence.pageSize} recent redacted events loaded · {data.evidence.complete ? 'complete' : 'more pages available'}.</p><div className="grid gap-4 lg:grid-cols-2"><section className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><h2 className="text-sm font-semibold">Action counts</h2><div className="mt-4 grid gap-2 sm:grid-cols-2">{Object.entries(data.actionCounts).map(([action, count]) => <div key={action} className="flex justify-between rounded-lg bg-[#F6F6F4] px-3 py-2 text-xs"><span>{action}</span><strong>{count}</strong></div>)}</div></section><section className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><h2 className="text-sm font-semibold">Target types</h2><div className="mt-4 grid gap-2 sm:grid-cols-2">{Object.entries(data.targetTypeCounts).map(([targetType, count]) => <div key={targetType} className="flex justify-between rounded-lg bg-[#F6F6F4] px-3 py-2 text-xs"><span>{targetType}</span><strong>{count}</strong></div>)}</div></section></div><section className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><h2 className="text-sm font-semibold">Recent events</h2>{data.events.length === 0 ? <p className="mt-4 text-xs text-[#686868]">No matching security events.</p> : <ul className="mt-4 space-y-2">{data.events.map((event) => <li key={event.id} className="flex justify-between gap-3 rounded-lg border border-[#E8E8E5] px-3 py-2 text-xs"><span>{event.action} · {event.targetType}</span><time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time></li>)}</ul>}{data.nextCursor && <Button type="button" variant="outline" onClick={() => void loadSecurity(data.nextCursor!, true)} disabled={loadingMore} className="mt-4 min-h-11">{loadingMore ? 'Loading…' : 'Load older events'}</Button>}</section></>}</div>;
}
