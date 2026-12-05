'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { parseWorkspaceSettings } from '@/lib/organization-settings-contract';

type RepositoryOption = { id: string; full_name: string };
type Channel = 'in_app' | 'email' | 'slack';
type Severity = 'low' | 'medium' | 'high' | 'critical';
type Policy = { channel: Channel; enabled: boolean; minimumSeverity: Severity | null; providerId: string | null; repositoryId: string | null };
const CHANNELS: readonly Channel[] = ['in_app', 'email', 'slack'];
const DEFAULTS: Record<Channel, Policy> = {
  in_app: { channel: 'in_app', enabled: true, minimumSeverity: 'low', providerId: null, repositoryId: null },
  email: { channel: 'email', enabled: false, minimumSeverity: 'medium', providerId: null, repositoryId: null },
  slack: { channel: 'slack', enabled: false, minimumSeverity: 'medium', providerId: null, repositoryId: null },
};

function mergePolicies(value: unknown): Policy[] {
  const incoming = Array.isArray(value) ? value : [];
  const byChannel = new Map(incoming.filter((item): item is Policy => {
    if (!item || typeof item !== 'object') return false;
    const candidate = item as Partial<Policy>;
    return typeof candidate.channel === 'string' && CHANNELS.includes(candidate.channel as Channel) && typeof candidate.enabled === 'boolean';
  }).map((item) => [item.channel, item]));
  return CHANNELS.map((channel) => ({ ...DEFAULTS[channel], ...(byChannel.get(channel) ?? {}) }));
}

export function NotificationPolicyPanel({ repositories }: { repositories: readonly RepositoryOption[] }) {
  const [policies, setPolicies] = useState<Policy[]>(() => CHANNELS.map((channel) => DEFAULTS[channel]));
  const [canManage, setCanManage] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([fetch('/api/workspace/notifications/policies', { cache: 'no-store' }), fetch('/api/workspace/settings', { cache: 'no-store' })]).then(async ([policyResponse, settingsResponse]) => {
      const policyPayload = await policyResponse.json() as { policies?: unknown };
      const settings = parseWorkspaceSettings(await settingsResponse.json());
      if (!active) return;
      setPolicies(mergePolicies(policyPayload.policies));
      setCanManage(settings?.role === 'owner' || settings?.role === 'admin');
      setState(policyResponse.ok ? 'ready' : 'unavailable');
    }).catch(() => { if (active) setState('unavailable'); });
    return () => { active = false; };
  }, []);

  function update(channel: Channel, change: Partial<Policy>) {
    setPolicies((current) => current.map((policy) => policy.channel === channel ? { ...policy, ...change } : policy));
  }

  async function save() {
    setSaving(true); setMessage(null);
    try {
      const response = await fetch('/api/workspace/notifications/policies', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ policies }) });
      const payload = await response.json() as { policies?: unknown; error?: string };
      if (!response.ok) throw new Error(payload.error ?? 'Notification policies could not be saved.');
      setPolicies(mergePolicies(payload.policies));
      setMessage('Preview policy saved. No notification was delivered.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Notification policies could not be saved.'); }
    finally { setSaving(false); }
  }

  return <section aria-labelledby="notification-policy-heading" className="min-w-0 rounded-2xl border border-dashed border-[#D8D8D4] bg-[#FAFAF8] p-6"><div className="flex flex-wrap items-center justify-between gap-3"><h2 id="notification-policy-heading" className="text-sm font-semibold text-[#333333]">Organization preview policy</h2><span className="rounded-full border border-[#D8D8D4] px-2 py-1 text-[11px] font-medium text-[#686868]">Preview only</span></div><p className="mt-2 text-xs text-[#686868]">Set channel and severity rules for recorded previews. External email, Slack, and provider delivery remain disabled.</p>{state === 'loading' && <p role="status" className="mt-4 text-xs text-[#686868]">Loading policy…</p>}{state === 'unavailable' && <p role="status" className="mt-4 text-xs text-[#686868]">Organization policy storage is unavailable; no policy change was attempted.</p>}{state === 'ready' && <><div className="mt-4 space-y-3">{policies.map((policy) => <div key={policy.channel} className="grid gap-3 rounded-xl border border-[#E8E8E5] bg-white p-4 sm:grid-cols-[auto_7rem_1fr_1fr]"><label className="flex items-center gap-2 text-xs font-medium text-[#333333]"><input type="checkbox" checked={policy.enabled} disabled={!canManage || saving} onChange={(event) => update(policy.channel, { enabled: event.target.checked })} />{policy.channel.replace('_', ' ')}</label><label className="text-xs text-[#686868]">Minimum severity<select value={policy.minimumSeverity ?? ''} disabled={!canManage || saving} onChange={(event) => update(policy.channel, { minimumSeverity: (event.target.value || null) as Severity | null })} className="mt-1 min-h-10 w-full rounded-lg border border-[#D8D8D4] bg-white px-2 text-base text-[#111111]"><option value="">Any</option>{(['low', 'medium', 'high', 'critical'] as const).map((severity) => <option key={severity} value={severity}>{severity}</option>)}</select></label><label className="text-xs text-[#686868]">Provider filter<input value={policy.providerId ?? ''} disabled={!canManage || saving} onChange={(event) => update(policy.channel, { providerId: event.target.value || null })} placeholder="Any provider" className="mt-1 min-h-10 w-full rounded-lg border border-[#D8D8D4] px-2 text-base text-[#111111]" /></label><label className="text-xs text-[#686868]">Repository filter<select value={policy.repositoryId ?? ''} disabled={!canManage || saving} onChange={(event) => update(policy.channel, { repositoryId: event.target.value || null })} className="mt-1 min-h-10 w-full rounded-lg border border-[#D8D8D4] bg-white px-2 text-base text-[#111111]"><option value="">All repositories</option>{repositories.map((repository) => <option key={repository.id} value={repository.id}>{repository.full_name}</option>)}</select></label></div>)}</div><div className="mt-4 flex flex-wrap items-center gap-3">{canManage ? <Button type="button" onClick={() => void save()} disabled={saving}>{saving ? 'Saving…' : 'Save preview policy'}</Button> : <p className="text-[11px] text-[#686868]">Owner or admin access is required to change organization policy.</p>}{message && <p role="status" className="text-[11px] text-[#686868]">{message}</p>}</div></>}</section>;
}
