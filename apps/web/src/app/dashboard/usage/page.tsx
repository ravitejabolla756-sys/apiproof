'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Gauge, RefreshCw } from 'lucide-react';

type Metric = { current: number; limit: number | null; allowed: boolean };
type Usage = { subscription: { status: string; currentPeriodStart: string; currentPeriodEnd: string }; plan: { name: string }; metrics: Record<string, Metric> };

function isMetric(value: unknown): value is Metric {
  if (!value || typeof value !== 'object') return false;
  const metric = value as Record<string, unknown>;
  return typeof metric.current === 'number' && Number.isSafeInteger(metric.current) && metric.current >= 0
    && (metric.limit === null || (typeof metric.limit === 'number' && Number.isSafeInteger(metric.limit) && metric.limit >= 0))
    && typeof metric.allowed === 'boolean';
}

export default function UsagePage() {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  async function loadUsage() {
    setState('loading');
    try {
      const response = await fetch('/api/billing/subscription', { cache: 'no-store' });
      const payload = await response.json() as Record<string, unknown>;
      const metrics = payload.metrics;
      const subscription = payload.subscription;
      const plan = payload.plan;
      if (!response.ok || !metrics || typeof metrics !== 'object' || !subscription || typeof subscription !== 'object' || !plan || typeof plan !== 'object') throw new Error();
      const metricEntries = Object.entries(metrics).filter(([, value]) => isMetric(value));
      const subscriptionRecord = subscription as Record<string, unknown>;
      const planRecord = plan as Record<string, unknown>;
      if (typeof subscriptionRecord.status !== 'string' || typeof subscriptionRecord.currentPeriodStart !== 'string' || typeof subscriptionRecord.currentPeriodEnd !== 'string' || typeof planRecord.name !== 'string') throw new Error();
      setUsage({ subscription: { status: subscriptionRecord.status, currentPeriodStart: subscriptionRecord.currentPeriodStart, currentPeriodEnd: subscriptionRecord.currentPeriodEnd }, plan: { name: planRecord.name }, metrics: Object.fromEntries(metricEntries) });
      setState('ready');
    } catch { setState('unavailable'); }
  }
  useEffect(() => { void loadUsage(); }, []);
  return <div className="w-full max-w-5xl space-y-6">
    <div className="flex flex-col gap-4 border-b border-[#E8E8E5] pb-6 sm:flex-row sm:items-center sm:justify-between"><div><Link href="/dashboard" className="text-xs text-[#686868] hover:underline">← Dashboard</Link><h1 className="mt-3 flex items-center gap-2 text-3xl font-medium"><Gauge className="h-6 w-6 text-purple-700" />Usage and entitlements</h1><p className="mt-2 text-xs text-[#686868]">Measured workspace usage from the provider-neutral billing contract. This page does not activate billing or change entitlements.</p></div><button type="button" onClick={() => void loadUsage()} disabled={state === 'loading'} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-[#D9D9D4] px-3 text-xs font-medium hover:bg-[#F6F6F4] disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" />Refresh</button></div>
    {state === 'loading' && <p role="status" className="text-xs text-[#686868]">Loading measured usage…</p>}
    {state === 'unavailable' && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Usage is unavailable until the authorized billing summary can be read. No billing action was attempted.</p>}
    {state === 'ready' && usage && <><section className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-xs text-[#686868]">Plan</p><p className="mt-1 text-lg font-semibold">{usage.plan.name}</p></div><span className="rounded-full border border-[#D9D9D4] px-2 py-1 text-[10px] font-semibold uppercase">{usage.subscription.status}</span></div><p className="mt-3 text-[11px] text-[#686868]">Period: {new Date(usage.subscription.currentPeriodStart).toLocaleDateString()} – {new Date(usage.subscription.currentPeriodEnd).toLocaleDateString()}</p></section><section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{Object.entries(usage.metrics).map(([metric, value]) => <div key={metric} className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><p className="break-words text-xs text-[#686868]">{metric}</p><p className="mt-2 text-3xl font-semibold">{value.current}<span className="ml-1 text-sm font-normal text-[#686868]">/ {value.limit ?? 'unlimited'}</span></p><p className={`mt-2 text-[11px] ${value.allowed ? 'text-emerald-700' : 'text-amber-800'}`}>{value.allowed ? 'Within current entitlement' : 'Unavailable or at limit'}</p></div>)}</section></>}
  </div>;
}
