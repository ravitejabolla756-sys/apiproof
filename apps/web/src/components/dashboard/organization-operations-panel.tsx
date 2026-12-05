'use client';

import { useEffect, useState } from 'react';

type Operations = {
  evidence: { status: string };
  risk: { status: string; activeRepositories: number; completedRepositories: number; openFindings: number; criticalFindings: number };
  campaigns: { status: string; total: number; byStatus: Record<string, number> };
  notifications: { status: string; previewRecords: number; delivery: string };
  audit: { status: string; recentEvents: number; redacted: boolean };
  usage: { status: string; planId: string | null; subscriptionStatus: string | null; metrics: Record<string, { current: number; limit: number | null; allowed: boolean }> };
};

function isUsageMetrics(value: unknown): value is Operations['usage']['metrics'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every((metric) => (
    !!metric && typeof metric === 'object'
    && typeof (metric as { current?: unknown }).current === 'number'
    && Number.isFinite((metric as { current: number }).current)
    && (metric as { current: number }).current >= 0
    && ((metric as { limit?: unknown }).limit === null
      || (typeof (metric as { limit?: unknown }).limit === 'number'
        && Number.isFinite((metric as { limit: number }).limit)
        && (metric as { limit: number }).limit >= 0))
    && typeof (metric as { allowed?: unknown }).allowed === 'boolean'
  ));
}

function isOperations(value: unknown): value is Operations {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<Operations>;
  const risk = candidate.risk;
  const campaigns = candidate.campaigns;
  const notifications = candidate.notifications;
  const audit = candidate.audit;
  const usage = candidate.usage;
  return typeof candidate.evidence?.status === 'string'
    && typeof risk?.status === 'string' && [risk.activeRepositories, risk.completedRepositories, risk.openFindings, risk.criticalFindings].every((item) => typeof item === 'number' && Number.isFinite(item) && item >= 0)
    && typeof campaigns?.status === 'string' && typeof campaigns.total === 'number' && Number.isFinite(campaigns.total) && campaigns.total >= 0
    && typeof notifications?.status === 'string' && typeof notifications.previewRecords === 'number' && Number.isFinite(notifications.previewRecords) && notifications.previewRecords >= 0 && notifications.delivery === 'disabled'
    && typeof audit?.status === 'string' && typeof audit.recentEvents === 'number' && Number.isFinite(audit.recentEvents) && audit.recentEvents >= 0 && audit.redacted === true
    && typeof usage?.status === 'string' && (usage.planId === null || typeof usage.planId === 'string') && (usage.subscriptionStatus === null || typeof usage.subscriptionStatus === 'string') && isUsageMetrics(usage.metrics);
}

export function OrganizationOperationsPanel() {
  const [data, setData] = useState<Operations | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  useEffect(() => {
    let active = true;
    void fetch('/api/workspace/operations', { cache: 'no-store' }).then(async (response) => {
      const payload: unknown = await response.json();
      if (!response.ok || !isOperations(payload) || !active) throw new Error();
      setData(payload); setState('ready');
    }).catch(() => { if (active) setState('unavailable'); });
    return () => { active = false; };
  }, []);
  if (state === 'loading') return <p role="status" className="text-xs text-[#686868]">Loading measured operations evidence…</p>;
  if (state === 'unavailable' || !data) return <p role="status" className="text-xs text-[#686868]">Operations evidence is unavailable until the authorized workspace stores are readable.</p>;
  const cards = [
    ['Repositories', `${data.risk.completedRepositories}/${data.risk.activeRepositories} scanned`, data.risk.status],
    ['Open findings', `${data.risk.openFindings} (${data.risk.criticalFindings} critical)`, data.risk.status],
    ['Campaigns', String(data.campaigns.total), data.campaigns.status],
    ['Previews', `${data.notifications.previewRecords} · no delivery`, data.notifications.status],
    ['Audit events', String(data.audit.recentEvents), data.audit.status],
    ['Usage', data.usage.planId ? `${data.usage.planId} · ${data.usage.subscriptionStatus}` : 'Unavailable', data.usage.status],
  ];
  return <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">{cards.map(([label, value, status]) => <div key={label} className="rounded-2xl border border-[#E8E8E5] bg-[#F6F6F4] p-4"><p className="text-[10px] font-semibold uppercase tracking-wide text-[#686868]">{label}</p><p className="mt-2 text-sm font-semibold text-[#111111]">{value}</p><p className="mt-1 text-[10px] text-[#686868]">Evidence: {status}</p></div>)}</div>;
}
