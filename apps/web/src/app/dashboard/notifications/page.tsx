'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowLeft, Bell, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { inAppNotificationAvailability, parseInAppNotificationCode, parseInAppNotificationError, parseInAppNotificationFeed, parseInAppNotificationMessage, type InAppNotification } from '@/lib/in-app-notification-contract';
import { parseRepositoryListResponse, type RepositoryListRecord } from '@/lib/repository-contract';
import { NotificationPolicyPanel } from './notification-policy-panel';

type FeedState = 'loading' | 'ready' | 'unavailable' | 'error';
type Preview = { id: string; repositoryId: string; eventType: string; subjectId: string; createdAt: string; decisions: Array<{ channel: string; enabled: boolean; delivery: string }> };
type PreviewForm = { repositoryId: string; eventType: 'security' | 'findings' | 'scan_failure' | 'migration' | 'provider_change'; subjectId: string; severity: 'low' | 'medium' | 'high' | 'critical' };

export default function NotificationsPage() {
  const [notifications, setNotifications] = useState<InAppNotification[]>([]);
  const [previews, setPreviews] = useState<Preview[]>([]);
  const [repositories, setRepositories] = useState<RepositoryListRecord[]>([]);
  const [previewForm, setPreviewForm] = useState<PreviewForm>({ repositoryId: '', eventType: 'findings', subjectId: '', severity: 'medium' });
  const [previewing, setPreviewing] = useState(false);
  const [previewMessage, setPreviewMessage] = useState<string | null>(null);
  const [readStateUnavailable, setReadStateUnavailable] = useState(false);
  const [state, setState] = useState<FeedState>('loading');
  const [message, setMessage] = useState('');
  const [retrying, setRetrying] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);

  const loadFeed = useCallback(async (isRetry = false) => {
    setState('loading');
    setMessage('');
    if (isRetry) setRetrying(true);
    try {
      const response = await fetch('/api/account/notifications/feed', { cache: 'no-store' });
      const payload: unknown = await response.json();
      const feed = parseInAppNotificationFeed(payload);
      if (!feed) throw new Error(parseInAppNotificationError(payload, 'Unable to load notifications.'));
      setNotifications(feed.notifications);
      try {
        const repositoriesResponse = await fetch('/api/repositories', { cache: 'no-store' });
        const repositoryPayload: unknown = await repositoriesResponse.json();
        const parsedRepositories = parseRepositoryListResponse(repositoryPayload);
        setRepositories(parsedRepositories ?? []);
        const firstRepository = parsedRepositories?.[0];
        if (firstRepository) setPreviewForm((current) => current.repositoryId ? current : { ...current, repositoryId: firstRepository.id });
      } catch { setRepositories([]); }
      try {
        const previewResponse = await fetch('/api/workspace/notifications/preview', { cache: 'no-store' });
        const previewPayload: unknown = await previewResponse.json();
        const previewRows = previewPayload && typeof previewPayload === 'object' && Array.isArray((previewPayload as { previews?: unknown }).previews)
          ? (previewPayload as { previews: unknown[] }).previews
          : [];
        setPreviews(previewRows.filter((item): item is Preview => {
          if (!item || typeof item !== 'object') return false;
          const candidate = item as Partial<Preview>;
          return typeof candidate.id === 'string' && typeof candidate.repositoryId === 'string' && typeof candidate.eventType === 'string' && typeof candidate.subjectId === 'string' && typeof candidate.createdAt === 'string' && Array.isArray(candidate.decisions);
        }));
      } catch {
        setPreviews([]);
      }
      setReadStateUnavailable(feed.readState !== 'available');
      if (parseInAppNotificationCode(payload) === inAppNotificationAvailability.code || feed.status === inAppNotificationAvailability.status) {
        setState('unavailable');
        setMessage(parseInAppNotificationMessage(payload, inAppNotificationAvailability.message));
      } else if (!response.ok) {
        throw new Error(parseInAppNotificationError(payload, 'Unable to load notifications.'));
      } else {
        setState('ready');
      }
    } catch (error) {
      setState('error');
      setMessage(error instanceof Error ? error.message : 'Unable to load notifications.');
    } finally {
      setRetrying(false);
    }
  }, []);

  async function createPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!previewForm.repositoryId || !previewForm.subjectId.trim()) { setPreviewMessage('Choose a repository and provide a subject identifier.'); return; }
    setPreviewing(true); setPreviewMessage(null);
    try {
      const response = await fetch('/api/workspace/notifications/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(previewForm) });
      const payload: unknown = await response.json();
      if (!response.ok || !payload || typeof payload !== 'object') throw new Error('Notification preview could not be created.');
      const candidate = payload as Partial<Preview>;
      if (typeof candidate.id !== 'string' || typeof candidate.repositoryId !== 'string' || typeof candidate.eventType !== 'string' || typeof candidate.subjectId !== 'string' || typeof candidate.createdAt !== 'string' || !Array.isArray(candidate.decisions)) throw new Error('Notification preview returned an invalid response.');
      setPreviews((current) => [{ id: candidate.id!, repositoryId: candidate.repositoryId!, eventType: candidate.eventType!, subjectId: candidate.subjectId!, createdAt: candidate.createdAt!, decisions: candidate.decisions as Preview['decisions'] }, ...current].slice(0, 50));
      setPreviewMessage('Preview recorded. No notification was delivered.');
    } catch (error) { setPreviewMessage(error instanceof Error ? error.message : 'Notification preview could not be created.'); }
    finally { setPreviewing(false); }
  }

  useEffect(() => { void loadFeed(); }, [loadFeed]);
  useEffect(() => { if (state === 'error') errorRef.current?.focus(); }, [state]);

  return <div className="w-full max-w-4xl min-w-0 space-y-6 outline-none"><NotificationPolicyPanel repositories={repositories} />
    <div className="min-w-0 border-b border-[#E8E8E5] pb-6">
      <Link href="/dashboard" className="mb-3 inline-flex min-h-11 items-center gap-2 text-xs font-medium text-[#686868] hover:text-[#111111]"><ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" /> Dashboard</Link>
      <h1 className="flex min-w-0 flex-wrap items-center gap-2 break-words text-3xl font-medium tracking-tight text-[#111111]"><Bell className="h-6 w-6 shrink-0 text-purple-700" aria-hidden="true" /> Notifications</h1>
      <p className="mt-2 break-words text-xs text-[#686868]">Review security, account, scan and workspace activity when the approved event feed is available.</p>
    </div>
    {state === 'loading' && <div role="status" aria-live="polite" aria-busy="true" className="flex items-center gap-2 text-xs text-[#686868]"><Loader2 aria-hidden="true" className="h-4 w-4" /> Loading notifications…</div>}
    {state === 'error' && <div ref={errorRef} role="alert" tabIndex={-1} className="flex min-w-0 flex-wrap items-center gap-3 break-words rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 outline-none focus-visible:ring-2 focus-visible:ring-rose-900 focus-visible:ring-offset-2">{message}<Button type="button" onClick={() => void loadFeed(true)} disabled={retrying} aria-busy={retrying ? 'true' : undefined} className="min-h-11 px-3 py-1 text-xs">{retrying ? 'Retrying…' : 'Try again'}</Button></div>}
    {state === 'unavailable' && <div role="status" aria-live="polite" aria-atomic="true" className="space-y-3 rounded-2xl border border-dashed border-[#D8D8D4] bg-[#FAFAF8] p-6"><h2 className="text-sm font-semibold text-[#333333]">Notifications are not available yet</h2><p className="break-words text-xs text-[#686868]">{message}</p><Link href="/dashboard/settings/notifications" className="inline-flex min-h-11 items-center text-xs font-medium text-[#004EE8] underline underline-offset-2">Review notification preferences</Link></div>}
    {state === 'ready' && <><section aria-labelledby="notifications-heading" className="min-w-0 rounded-2xl border border-[#E8E8E5] bg-white p-6 shadow-xs"><h2 id="notifications-heading" className="text-sm font-semibold text-[#333333]">Recent notifications</h2>{readStateUnavailable && <p role="status" className="mt-3 rounded-xl border border-dashed border-[#D8D8D4] bg-[#FAFAF8] p-3 text-xs text-[#686868]">These activity items are read-only until notification read-state storage is enabled.</p>}{notifications.length === 0 ? <p className="mt-3 text-xs text-[#686868]">You have no notifications.</p> : <ul className="mt-4 space-y-3">{notifications.map((notification) => <li key={notification.id} className="min-w-0 rounded-xl border border-[#E8E8E5] p-4"><div className="min-w-0">{notification.href ? <Link href={notification.href} className="break-words text-sm font-medium text-[#111111] underline-offset-2 hover:underline focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0050F8]">{notification.title}<span className="sr-only">, open related item</span></Link> : <p className="break-words text-sm font-medium text-[#111111]">{notification.title}</p>}<p className="mt-1 break-words text-xs text-[#686868]">{notification.message}</p><time dateTime={notification.createdAt} className="mt-2 block text-[11px] text-[#686868]">{new Date(notification.createdAt).toLocaleString()}</time></div></li>)}</ul>}</section><section aria-labelledby="notification-previews-heading" className="min-w-0 rounded-2xl border border-dashed border-[#D8D8D4] bg-[#FAFAF8] p-6"><div className="flex flex-wrap items-center justify-between gap-3"><h2 id="notification-previews-heading" className="text-sm font-semibold text-[#333333]">Organization notification previews</h2><span className="rounded-full border border-[#D8D8D4] px-2 py-1 text-[11px] font-medium text-[#686868]">No delivery</span></div><p className="mt-2 text-xs text-[#686868]">Recorded channel decisions are shown for review only. This page never sends notifications.</p><form onSubmit={createPreview} className="mt-4 grid gap-3 rounded-xl border border-[#E8E8E5] bg-white p-4 sm:grid-cols-2"><label className="text-xs text-[#686868]">Repository<select value={previewForm.repositoryId} onChange={(event) => setPreviewForm({ ...previewForm, repositoryId: event.target.value })} disabled={repositories.length === 0 || previewing} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] bg-white px-3 text-base text-[#111111]"><option value="">Select a repository</option>{repositories.map((repository) => <option key={repository.id} value={repository.id}>{repository.full_name}</option>)}</select></label><label className="text-xs text-[#686868]">Event<select value={previewForm.eventType} onChange={(event) => setPreviewForm({ ...previewForm, eventType: event.target.value as PreviewForm['eventType'] })} disabled={previewing} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] bg-white px-3 text-base text-[#111111]"><option value="security">Security</option><option value="findings">Findings</option><option value="scan_failure">Scan failure</option><option value="migration">Migration</option><option value="provider_change">Provider change</option></select></label><label className="text-xs text-[#686868]">Subject identifier<input value={previewForm.subjectId} onChange={(event) => setPreviewForm({ ...previewForm, subjectId: event.target.value })} disabled={previewing} placeholder="finding-or-event-id" className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label><label className="text-xs text-[#686868]">Severity<select value={previewForm.severity} onChange={(event) => setPreviewForm({ ...previewForm, severity: event.target.value as PreviewForm['severity'] })} disabled={previewing} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] bg-white px-3 text-base text-[#111111]"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option></select></label><div className="sm:col-span-2"><Button type="submit" disabled={previewing || repositories.length === 0} aria-busy={previewing ? 'true' : undefined}>{previewing ? 'Recording…' : 'Record preview'}</Button>{previewMessage && <p role="status" className="mt-2 text-[11px] text-[#686868]">{previewMessage}</p>}</div></form>{previews.length === 0 ? <p className="mt-3 text-xs text-[#686868]">No organization notification previews recorded.</p> : <ul className="mt-4 space-y-3">{previews.map((preview) => <li key={preview.id} className="min-w-0 rounded-xl border border-[#E8E8E5] bg-white p-4"><div className="flex min-w-0 flex-wrap items-center justify-between gap-2"><p className="break-words text-sm font-medium text-[#111111]">{preview.eventType}</p><time dateTime={preview.createdAt} className="text-[11px] text-[#686868]">{new Date(preview.createdAt).toLocaleString()}</time></div><p className="mt-1 break-words text-xs text-[#686868]">Repository {preview.repositoryId} · subject {preview.subjectId}</p><div className="mt-3 flex flex-wrap gap-2">{preview.decisions.map((decision) => <span key={`${preview.id}-${decision.channel}`} className="rounded-full border border-[#D8D8D4] px-2 py-1 text-[11px] text-[#686868]">{decision.channel}: {decision.delivery}</span>)}</div></li>)}</ul>}</section></>}
  </div>;
}
