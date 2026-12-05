'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Megaphone, RefreshCw } from 'lucide-react';

type Campaign = { id: string; title: string; providerId: string; changeId: string; severity: string; status: string; updatedAt: string };

export default function CampaignsPage() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');

  async function loadCampaigns() {
    setState('loading');
    try {
      const response = await fetch('/api/workspace/campaigns', { cache: 'no-store' });
      const payload = await response.json() as { campaigns?: unknown };
      if (!response.ok || !Array.isArray(payload.campaigns)) throw new Error();
      setCampaigns(payload.campaigns.filter((campaign): campaign is Campaign => (
        typeof campaign === 'object' && campaign !== null
        && typeof (campaign as Campaign).id === 'string'
        && typeof (campaign as Campaign).title === 'string'
        && typeof (campaign as Campaign).status === 'string'
      )));
      setState('ready');
    } catch {
      setState('unavailable');
    }
  }

  useEffect(() => { void loadCampaigns(); }, []);

  return <div className="w-full max-w-5xl space-y-6">
    <div className="flex flex-col gap-4 border-b border-[#E8E8E5] pb-6 sm:flex-row sm:items-center sm:justify-between">
      <div><Link href="/dashboard" className="text-xs text-[#686868] hover:underline">← Dashboard</Link><h1 className="mt-3 flex items-center gap-2 text-3xl font-medium"><Megaphone className="h-6 w-6 text-purple-700" />Compatibility campaigns</h1><p className="mt-2 text-xs text-[#686868]">Review-only organization coordination records. Execution and external actions remain gated.</p></div>
      <button type="button" onClick={() => void loadCampaigns()} disabled={state === 'loading'} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-[#D9D9D4] px-3 text-xs font-medium hover:bg-[#F6F6F4] disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
    </div>
    {state === 'loading' && <p role="status" className="text-xs text-[#686868]">Loading campaign records…</p>}
    {state === 'unavailable' && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Campaign records are unavailable until the approved workspace campaign storage is readable.</p>}
    {state === 'ready' && campaigns.length === 0 && <div className="rounded-2xl border border-dashed border-[#D8D8D4] bg-[#FAFAF8] p-8 text-center text-xs text-[#686868]">No compatibility campaigns have been recorded.</div>}
    {state === 'ready' && campaigns.length > 0 && <div className="overflow-hidden rounded-2xl border border-[#E8E8E5] bg-white"><div className="overflow-x-auto"><table className="min-w-full text-left text-xs"><thead className="bg-[#F6F6F4] text-[#686868]"><tr><th className="px-4 py-3 font-medium">Campaign</th><th className="px-4 py-3 font-medium">Provider change</th><th className="px-4 py-3 font-medium">Status</th><th className="px-4 py-3 font-medium">Updated</th></tr></thead><tbody>{campaigns.map((campaign) => <tr key={campaign.id} className="border-t border-[#E8E8E5]"><td className="px-4 py-4"><Link href={`/dashboard/campaigns/${campaign.id}`} className="font-medium text-[#111111] underline-offset-2 hover:underline">{campaign.title}</Link><p className="mt-1 font-mono text-[10px] text-[#686868]">{campaign.id}</p></td><td className="px-4 py-4"><p>{campaign.providerId}</p><p className="mt-1 text-[10px] text-[#686868]">{campaign.changeId} · {campaign.severity}</p></td><td className="px-4 py-4"><span className="rounded-full border border-[#D9D9D4] px-2 py-1 text-[10px] font-semibold">{campaign.status}</span></td><td className="px-4 py-4 text-[#686868]">{new Date(campaign.updatedAt).toLocaleString()}</td></tr>)}</tbody></table></div></div>}
  </div>;
}
