'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Loader2, Megaphone } from 'lucide-react';
import { useParams } from 'next/navigation';

type Finding = { id: string; verificationStatus: string; migrationId: string | null; verifiedSha: string | null };
type Repository = { repositoryId: string; fullName: string; baselineSha: string; status: string; verificationStatus: string; migrationEligible: boolean; findings: Finding[] };
type Campaign = { id: string; title: string; providerId: string; changeId: string; sourceUrl: string; reviewStatus: string; status: string; severity: string; ownerUserId: string | null; deadline: string | null; repositories: Repository[]; progress: { repositoryCount: number; unavailableRepositoryCount: number; verifiedRepositoryCount: number; plannedRepositoryCount: number } };

export default function CampaignDetailPage() {
  const params = useParams<{ id: string }>();
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  useEffect(() => {
    void fetch(`/api/workspace/campaigns?id=${encodeURIComponent(params.id)}`, { cache: 'no-store' }).then(async (response) => {
      if (!response.ok) throw new Error();
      setCampaign(await response.json() as Campaign);
      setState('ready');
    }).catch(() => setState('unavailable'));
  }, [params.id]);
  return <div className="w-full max-w-5xl space-y-6">
    <div className="border-b border-[#E8E8E5] pb-6"><Link href="/dashboard/campaigns" className="inline-flex min-h-10 items-center gap-2 text-xs text-[#686868] hover:underline"><ArrowLeft className="h-3.5 w-3.5" /> Campaigns</Link>{state === 'ready' && campaign ? <><h1 className="mt-3 flex items-center gap-2 text-3xl font-medium"><Megaphone className="h-6 w-6 text-purple-700" />{campaign.title}</h1><p className="mt-2 text-xs text-[#686868]">{campaign.providerId} · {campaign.changeId} · {campaign.reviewStatus} evidence</p></> : <h1 className="mt-3 text-3xl font-medium">Campaign detail</h1>}</div>
    {state === 'loading' && <p role="status" className="flex items-center gap-2 text-xs text-[#686868]"><Loader2 className="h-4 w-4 animate-spin" />Loading authorized campaign evidence…</p>}
    {state === 'unavailable' && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Campaign detail is unavailable until the approved workspace campaign storage is readable.</p>}
    {state === 'ready' && campaign && <><section className="grid gap-4 sm:grid-cols-4">{[['Status', campaign.status], ['Severity', campaign.severity], ['Repositories', campaign.progress.repositoryCount], ['Verified', campaign.progress.verifiedRepositoryCount]].map(([label, value]) => <div key={String(label)} className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><p className="text-xs text-[#686868]">{label}</p><p className="mt-2 text-xl font-semibold">{value}</p></div>)}</section><section className="rounded-2xl border border-[#E8E8E5] bg-white p-5"><h2 className="text-sm font-semibold">Repository evidence</h2><p className="mt-1 text-[11px] text-[#686868]">Exact baseline commits and verification states are read-only. External execution remains gated.</p><div className="mt-4 space-y-3">{campaign.repositories.map((repository) => <article key={repository.repositoryId} className="rounded-xl border border-[#E8E8E5] p-4"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold">{repository.fullName}</p><span className="rounded-full border border-[#D9D9D4] px-2 py-1 text-[10px] font-semibold">{repository.status}</span></div><p className="mt-2 break-all font-mono text-[10px] text-[#686868]">Baseline: {repository.baselineSha}</p><p className="mt-1 text-[11px] text-[#686868]">Verification: {repository.verificationStatus} · {repository.findings.length} finding(s) · migration {repository.migrationEligible ? 'eligible' : 'not eligible'}</p></article>)}</div></section></>}
  </div>;
}
