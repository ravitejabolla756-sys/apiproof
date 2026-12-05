'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Loader2, Megaphone } from 'lucide-react';
import { useParams } from 'next/navigation';

type Finding = { id: string; verificationStatus: string; migrationId: string | null; verifiedSha: string | null };
type Repository = { repositoryId: string; fullName: string; baselineSha: string; status: string; verificationStatus: string; migrationEligible: boolean; findings: Finding[] };
type CampaignAction = 'start' | 'refresh' | 'retry' | 'complete' | 'cancel';
type Campaign = { id: string; title: string; providerId: string; changeId: string; sourceUrl: string; reviewStatus: string; status: string; severity: string; ownerUserId: string | null; deadline: string | null; version: number; repositories: Repository[]; progress: { repositoryCount: number; unavailableRepositoryCount: number; verifiedRepositoryCount: number; plannedRepositoryCount: number } };

export default function CampaignDetailPage() {
  const params = useParams<{ id: string }>();
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [action, setAction] = useState<CampaignAction | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  async function loadCampaign() {
    setState('loading');
    try {
      const response = await fetch(`/api/workspace/campaigns?id=${encodeURIComponent(params.id)}`, { cache: 'no-store' });
      if (!response.ok) throw new Error();
      setCampaign(await response.json() as Campaign);
      setState('ready');
    } catch { setState('unavailable'); }
  }
  useEffect(() => {
    void loadCampaign();
  }, [params.id]);
  async function transition(nextAction: CampaignAction) {
    if (!campaign) return;
    setAction(nextAction);
    setMessage(null);
    try {
      const response = await fetch(`/api/workspace/campaigns?id=${encodeURIComponent(campaign.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'idempotency-key': `dashboard-${nextAction}-${crypto.randomUUID()}` },
        body: JSON.stringify({ action: nextAction, expectedVersion: campaign.version }),
      });
      const payload: unknown = await response.json();
      if (!response.ok || !payload || typeof payload !== 'object' || typeof (payload as { status?: unknown }).status !== 'string') throw new Error('Campaign action could not be completed.');
      setCampaign(payload as Campaign);
      setMessage({ text: `Campaign ${nextAction.replace('_', ' ')} completed.` });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Campaign action could not be completed.', error: true });
    } finally { setAction(null); }
  }
  const availableActions: CampaignAction[] = campaign?.status === 'DRAFT' ? ['start', 'cancel'] : campaign?.status === 'ACTIVE' ? ['start', 'refresh', 'cancel'] : campaign?.status === 'IN_PROGRESS' ? ['refresh', 'complete', 'cancel'] : campaign?.status === 'PARTIALLY_RESOLVED' ? ['refresh', 'complete', 'cancel'] : campaign?.status === 'BLOCKED' ? ['retry', 'refresh', 'cancel'] : [];
  return <div className="w-full max-w-5xl space-y-6">
    <div className="border-b border-[#E8E8E5] pb-6"><Link href="/dashboard/campaigns" className="inline-flex min-h-10 items-center gap-2 text-xs text-[#686868] hover:underline"><ArrowLeft className="h-3.5 w-3.5" /> Campaigns</Link>{state === 'ready' && campaign ? <><h1 className="mt-3 flex items-center gap-2 text-3xl font-medium"><Megaphone className="h-6 w-6 text-purple-700" />{campaign.title}</h1><p className="mt-2 text-xs text-[#686868]">{campaign.providerId} · {campaign.changeId} · {campaign.reviewStatus} evidence</p></> : <h1 className="mt-3 text-3xl font-medium">Campaign detail</h1>}</div>
    {state === 'loading' && <p role="status" className="flex items-center gap-2 text-xs text-[#686868]"><Loader2 className="h-4 w-4 animate-spin" />Loading authorized campaign evidence…</p>}
    {state === 'unavailable' && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Campaign detail is unavailable until the approved workspace campaign storage is readable.</p>}
    {state === 'ready' && campaign && <><section className="grid gap-4 sm:grid-cols-4">{[['Status', campaign.status], ['Severity', campaign.severity], ['Repositories', campaign.progress.repositoryCount], ['Verified', campaign.progress.verifiedRepositoryCount]].map(([label, value]) => <div key={String(label)} className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><p className="text-xs text-[#686868]">{label}</p><p className="mt-2 text-xl font-semibold">{value}</p></div>)}</section>{message && <p role={message.error ? 'alert' : 'status'} className={`rounded-xl border p-3 text-xs ${message.error ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900'}`}>{message.text}</p>}<section aria-labelledby="campaign-actions-heading" className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><h2 id="campaign-actions-heading" className="text-sm font-semibold">Campaign lifecycle</h2><p className="mt-1 text-[11px] text-[#686868]">These controls update coordination state only. They do not execute scans, write to GitHub, create pull requests, or deliver notifications.</p><div className="mt-4 flex flex-wrap gap-2">{availableActions.map((availableAction) => <button key={availableAction} type="button" onClick={() => void transition(availableAction)} disabled={action !== null} className="min-h-11 rounded-lg border border-[#D9D9D4] px-3 text-xs font-medium capitalize hover:bg-[#F6F6F4] disabled:opacity-50">{action === availableAction ? 'Saving…' : availableAction.replace('_', ' ')}</button>)}</div>{availableActions.length === 0 && <p className="mt-3 text-xs text-[#686868]">No lifecycle actions are available in the current state.</p>}</section><section className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><h2 className="text-sm font-semibold">Repository evidence</h2><p className="mt-1 text-[11px] text-[#686868]">Exact baseline commits and verification states are read-only. External execution remains gated.</p><div className="mt-4 space-y-3">{campaign.repositories.map((repository) => <article key={repository.repositoryId} className="rounded-xl border border-[#E8E8E5] p-4"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold">{repository.fullName}</p><span className="rounded-full border border-[#D9D9D4] px-2 py-1 text-[10px] font-semibold">{repository.status}</span></div><p className="mt-2 break-all font-mono text-[10px] text-[#686868]">Baseline: {repository.baselineSha}</p><p className="mt-1 text-[11px] text-[#686868]">Verification: {repository.verificationStatus} · {repository.findings.length} finding(s) · migration {repository.migrationEligible ? 'eligible' : 'not eligible'}</p>{repository.findings.length > 0 && <div className="mt-3 flex flex-wrap gap-2" aria-label={`Findings for ${repository.fullName}`}>{repository.findings.map((finding) => <Link key={finding.id} href={`/dashboard/findings/${encodeURIComponent(finding.id)}`} className="inline-flex min-h-9 items-center rounded-lg border border-purple-200 bg-purple-50 px-2.5 text-[11px] font-medium text-purple-900 hover:bg-purple-100">Review finding · {finding.verificationStatus}</Link>)}</div>}</article>)}</div></section></>}
  </div>;
}
