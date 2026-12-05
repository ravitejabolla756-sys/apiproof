"use client";

import { use, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { StatusPill } from "@/components/ui/status-pill";
import { getPullRequestStateLabel } from "@/lib/compatibility-map-labels";
import { parseMemberCollection, type MemberProjection } from "@/lib/organization-collection-contract";
import { parseWorkspaceSettings } from "@/lib/organization-settings-contract";
import { isVerificationJobActive, startVerificationJobPolling } from "@/lib/verification-job-polling";
import { Button } from "@/components/ui/button";
import {
  migrationActionErrorMessage,
  parseFindingDetailResponse,
  parseMigrationJobResponse,
  parseMigrationPlanResponse,
  parseMigrationProposalResponse,
  type FindingDetail,
  type MigrationDetail,
} from "@/lib/finding-detail-contract";
import {
  ArrowLeft,
  CheckCircle2,
  GitPullRequest,
  ExternalLink,
  ShieldCheck,
  FileCode,
  ArrowRight,
  Loader2,
  Sparkles,
  AlertTriangle,
} from "lucide-react";

type WorkflowHistoryEvent = { id: string; revision: number; action: string; reason: string; createdAt: string };
type WorkflowView = { version: string; lifecycleState: string; assignment: { userId: string | null; status: string }; suppression: { kind: string | null; status: string; effective: boolean } | null; history: WorkflowHistoryEvent[] };
type WorkflowViewState = "loading" | "ready" | "unavailable";

function parseWorkflowView(payload: unknown): WorkflowView | null {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as { state?: unknown; history?: unknown };
  if (!value.state || typeof value.state !== "object" || !Array.isArray(value.history)) return null;
  const state = value.state as { version?: unknown; lifecycleState?: unknown; assignment?: unknown; suppression?: unknown };
  if (typeof state.version !== "string" || !/^[a-f0-9]{64}$/.test(state.version) || typeof state.lifecycleState !== "string" || !state.assignment || typeof state.assignment !== "object") return null;
  const assignment = state.assignment as { userId?: unknown; status?: unknown };
  if ((assignment.userId !== null && typeof assignment.userId !== "string") || typeof assignment.status !== "string") return null;
  let suppression: WorkflowView["suppression"] = null;
  if (state.suppression !== null) {
    if (!state.suppression || typeof state.suppression !== "object") return null;
    const item = state.suppression as { kind?: unknown; status?: unknown; effective?: unknown };
    if ((item.kind !== null && typeof item.kind !== "string") || typeof item.status !== "string" || typeof item.effective !== "boolean") return null;
    suppression = { kind: item.kind, status: item.status, effective: item.effective };
  }
  const history: WorkflowHistoryEvent[] = [];
  for (const entry of value.history) {
    if (!entry || typeof entry !== "object") return null;
    const item = entry as Partial<WorkflowHistoryEvent>;
    if (typeof item.id !== "string" || typeof item.revision !== "number" || typeof item.action !== "string" || typeof item.reason !== "string" || typeof item.createdAt !== "string") return null;
    history.push({ id: item.id, revision: item.revision, action: item.action, reason: item.reason, createdAt: item.createdAt });
  }
  return { version: state.version, lifecycleState: state.lifecycleState, assignment: { userId: assignment.userId, status: assignment.status }, suppression, history };
}

export default function FindingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const [finding, setFinding] = useState<FindingDetail | null>(null);
  const [migration, setMigration] = useState<MigrationDetail | null>(null);
  const [workflow, setWorkflow] = useState<WorkflowView | null>(null);
  const [workflowState, setWorkflowState] = useState<WorkflowViewState>("loading");
  const [workflowMembers, setWorkflowMembers] = useState<MemberProjection[]>([]);
  const [canEditWorkflow, setCanEditWorkflow] = useState(false);
  const [workflowAction, setWorkflowAction] = useState<string | null>(null);
  const [workflowReason, setWorkflowReason] = useState("");
  const [workflowAssignee, setWorkflowAssignee] = useState("");
  const [workflowTransition, setWorkflowTransition] = useState<'acknowledged' | 'remediating' | 'reopened'>('acknowledged');
  const [workflowSuppression, setWorkflowSuppression] = useState<'false_positive' | 'risk_accepted' | 'snoozed'>('false_positive');
  const [workflowExpiry, setWorkflowExpiry] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<'plan' | 'propose' | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const loadErrorRef = useRef<HTMLDivElement>(null);

  async function loadFinding() {
    setLoadError(null);
    try {
      const res = await fetch(`/api/findings/${id}`);
      if (res.status === 404) {
        setFinding(null);
        setMigration(null);
        return;
      }
      if (!res.ok) throw new Error("Finding details are temporarily unavailable.");
      const parsed = parseFindingDetailResponse(await res.json());
      if (!parsed) throw new Error("Finding details returned an invalid response.");
      setFinding(parsed.finding);
      setMigration(parsed.migration);
      setWorkflowState("loading");
      try {
        const workflowResponse = await fetch(`/api/findings/${id}/workflow`, { cache: "no-store" });
        const workflowPayload: unknown = await workflowResponse.json();
        const parsedWorkflow = parseWorkflowView(workflowPayload);
        if (!workflowResponse.ok || !parsedWorkflow) throw new Error("Finding workflow is unavailable.");
        setWorkflow(parsedWorkflow);
        setWorkflowState("ready");
      } catch {
        setWorkflow(null);
        setWorkflowState("unavailable");
      }
      try {
        const [settingsResponse, membersResponse] = await Promise.all([
          fetch('/api/workspace/settings', { cache: 'no-store' }),
          fetch('/api/workspace/members', { cache: 'no-store' }),
        ]);
        const settings = parseWorkspaceSettings(await settingsResponse.json());
        const parsedMembers = parseMemberCollection(await membersResponse.json());
        setCanEditWorkflow(settings?.role === 'owner' || settings?.role === 'admin');
        setWorkflowMembers(parsedMembers ?? []);
      } catch {
        setCanEditWorkflow(false);
        setWorkflowMembers([]);
      }
    } catch (loadErrorValue) {
      setLoadError(loadErrorValue instanceof Error ? loadErrorValue.message : "Finding details are temporarily unavailable.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadFinding();
  }, [id]);

  useEffect(() => {
    if (loadError) loadErrorRef.current?.focus();
  }, [loadError]);

  useEffect(() => {
    if (!migration?.id || !isVerificationJobActive(migration.verification_job_status)) return;
    const migrationId = migration.id;
    return startVerificationJobPolling({
      intervalMs: 3000,
      fetchStatus: async () => {
        const response = await fetch(`/api/migrations/propose?migrationId=${encodeURIComponent(migrationId)}`, { cache: 'no-store' });
        if (!response.ok) return null;
        const payload = parseMigrationJobResponse(await response.json());
        return payload?.job ?? null;
      },
      onStatus: (job) => {
        setMigration((current) => current?.id === migrationId ? { ...current, verification_job_status: job.status } : current);
      },
      onTerminal: async (job) => {
        if (job.status === 'completed' && job.proposal) {
          setMessage({ text: `${getPullRequestStateLabel(job.proposal.state)} #${job.proposal.number} on branch ${job.proposal.branchName}.` });
          await loadFinding();
        } else if (job.status === 'execution_unavailable') {
          setMessage({ text: 'Secure verification execution is unavailable. No Draft PR was created; try again when the verification worker is online.', error: true });
          await loadFinding();
        } else if (job.status === 'failed') {
          setMessage({ text: 'Verification did not complete successfully. No Draft PR was created. Review the verification result before retrying.', error: true });
          await loadFinding();
        }
      },
    });
  }, [migration?.id, migration?.verification_job_status]);

  async function planMigration() {
    if (!finding?.capability?.migrationAvailable || !finding.capability.verificationAvailable) return;
    setActionLoading('plan');
    setMessage(null);
    try {
      const response = await fetch('/api/migrations/plan', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ findingId: finding.id }),
      });
      const payload = await response.json();
      const parsed = parseMigrationPlanResponse(payload);
      if (!response.ok || !parsed) throw new Error(migrationActionErrorMessage(payload, 'Migration planning failed.'));
      setMigration(parsed.migration);
      setMessage({ text: 'Migration plan created. Review it before requesting a verified Draft PR.' });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Migration planning failed.', error: true });
    } finally {
      setActionLoading(null);
    }
  }

  async function proposeMigration() {
    if (!migration?.id) return;
    setActionLoading('propose');
    setMessage(null);
    try {
      const response = await fetch('/api/migrations/propose', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ migrationId: migration.id }),
      });
      const payload = await response.json();
      const parsed = parseMigrationProposalResponse(payload);
      if (!response.ok || !parsed) throw new Error(migrationActionErrorMessage(payload, 'Draft PR creation failed.'));
      if (parsed.proposal) {
        setMessage({ text: `${getPullRequestStateLabel(parsed.proposal.state)} #${parsed.proposal.number} on branch ${parsed.proposal.branchName}.` });
        await loadFinding();
      } else if (parsed.job) {
        setMigration((current) => current ? {
          ...current,
          verification_job_id: parsed.job?.jobId ?? current.verification_job_id,
          verification_job_status: parsed.job?.status ?? 'verification_in_progress',
          lifecycle_state: 'Verification Pending',
        } : current);
        setMessage({ text: 'Secure verification started. No repository change will be created until verification passes.' });
      }
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Draft PR creation failed.', error: true });
    } finally {
      setActionLoading(null);
    }
  }

  async function updateWorkflow(change: Record<string, unknown>, label: string) {
    if (!workflow || !canEditWorkflow || !workflowReason.trim()) return;
    setWorkflowAction(label);
    setMessage(null);
    try {
      const response = await fetch(`/api/findings/${id}/workflow`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...change, expectedVersion: workflow.version, reason: workflowReason }),
      });
      const payload: unknown = await response.json();
      if (!response.ok || !payload || typeof payload !== 'object') throw new Error('Finding workflow update failed.');
      setWorkflowReason('');
      setMessage({ text: `Finding workflow ${label} recorded.` });
      await loadFinding();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Finding workflow update failed.', error: true });
    } finally { setWorkflowAction(null); }
  }

  if (loading) {
    return (
      <div className="py-20 text-center text-xs text-[#686868] font-sans">
        <Loader2 aria-hidden="true" className="w-6 h-6 animate-spin mx-auto mb-2 text-purple-700" />
        <span>Loading AST finding workbench...</span>
      </div>
    );
  }

  if (!finding) {
    return (
      <div className="space-y-4 font-sans text-xs">
        <Link href="/dashboard/findings" className="text-zinc-500 hover:text-black flex items-center gap-1">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Findings
        </Link>
        {loadError ? (
          <div ref={loadErrorRef} role="alert" aria-live="assertive" tabIndex={-1} className="p-8 text-center bg-rose-50 border border-rose-200 rounded-[24px] outline-none focus-visible:ring-2 focus-visible:ring-rose-900 focus-visible:ring-offset-2">
            <p className="text-rose-900">{loadError}</p>
            <Button type="button" size="sm" variant="outline" onClick={loadFinding} className="mt-4 border-rose-300 bg-white text-rose-900">Retry</Button>
          </div>
        ) : (
          <div className="p-8 text-center bg-white border border-[#E8E8E5] rounded-[24px]">
            Finding not found or access denied.
          </div>
        )}
      </div>
    );
  }

  const currentStep = migration?.pr_number ? 3 : migration ? 2 : 1;

  return (
    <div className="space-y-6 max-w-[1440px] font-sans text-xs">
      {/* BACK NAVIGATION */}
      <div>
        <Link
          href="/dashboard/findings"
          className="inline-flex items-center gap-1.5 text-xs text-[#686868] hover:text-[#111111] font-medium transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Findings
        </Link>
      </div>

      {/* LIGHT CANVAS HEADER BAND */}
      <div className="rounded-[28px] bg-white border border-[#E8E8E5] p-6 sm:p-8 space-y-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <span className="px-3 py-1 rounded-full bg-purple-50 text-purple-900 border border-purple-200 text-xs font-semibold uppercase">
                {finding.provider}
              </span>
              <h1 className="text-2xl font-bold tracking-tight text-[#111111]">
                {finding.title}
              </h1>
            </div>
            <p className="text-xs text-[#686868] max-w-2xl leading-relaxed">
              {finding.description}
            </p>
          </div>

          <div className="flex items-center gap-3">
            <StatusPill status="affected" label={finding.severity.toUpperCase()} />
            {migration && (
              <StatusPill
                status={migration.lifecycle_state === "Verification Passed" || migration.lifecycle_state === "Pull Request Merged" ? "verified" : migration.lifecycle_state === "Verification Failed" || migration.lifecycle_state === "Verification Unavailable" || migration.lifecycle_state === "Pull Request Closed" ? "warning" : migration.lifecycle_state === "Draft PR Created" || migration.lifecycle_state === "Pull Request Open" ? "pr_created" : migration.lifecycle_state === "Pull Request State Unavailable" ? "neutral" : "detected"}
                label={migration.pr_number ? (migration.lifecycle_state || "Historical Change") : "Evidence Ready"}
              />
            )}
          </div>
        </div>

        {/* FEEDBACK BANNER */}
        {message && (
          <div
            className={`p-3 rounded-xl text-xs flex items-center gap-2 ${
              message.error
                ? "bg-rose-50 text-rose-800 border border-rose-200"
                : "bg-emerald-50 text-emerald-900 border border-emerald-200"
            }`}
          >
            {message.error ? (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
        )}

        <div className={`p-4 rounded-2xl border ${finding.capability?.migrationAvailable ? 'bg-emerald-50 border-emerald-200' : 'bg-[#F6F6F4] border-[#E8E8E5]'}`}>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#686868]">Migration capability</div>
              <div className="mt-1 font-semibold text-[#111111]">
                {finding.capability?.migrationAvailable ? 'Deterministic migration template available' : 'Review-only remediation'}
              </div>
            </div>
            <span className={`text-[10px] uppercase font-mono px-2 py-1 rounded border ${finding.capability?.migrationAvailable ? 'bg-white text-emerald-800 border-emerald-300' : 'bg-white text-amber-800 border-amber-300'}`}>
              {finding.capability?.recommendedNextAction ?? 'MANUAL_REVIEW'}
            </span>
          </div>
          <p className="mt-2 text-[11px] text-[#686868] leading-relaxed">
            {finding.capability?.migrationAvailable
              ? 'The exact scan call site matches a digest-bound template. Human review and verification are still required; the beta will not change your repository automatically.'
              : 'MY OWL found the affected call site, but no safe digest-bound template is registered for this exact change. Review the official evidence and update the code manually.'}
          </p>
        </div>

        {/* FINDING LIFECYCLE STEPPER */}
        <div className="p-4 rounded-2xl bg-[#F6F6F4] border border-[#E8E8E5] space-y-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#686868]">
            Lifecycle Progression
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            {/* Step 1: Detected */}
            <div className={`p-3.5 rounded-xl border transition-all ${
              currentStep >= 1
                ? 'bg-white border-[#D1EBE0] shadow-2xs'
                : 'bg-white/60 border-[#E8E8E5] opacity-60'
            }`}>
              <div className="flex items-center justify-between pb-1">
                <span className="font-semibold text-emerald-950 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  1. Detected
                </span>
                <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium">
                  AST Match
                </span>
              </div>
              <p className="text-[11px] text-[#686868] leading-relaxed">
                MY OWL detected breaking parameter usage at line {finding.line_number}.
              </p>
            </div>

            {/* Step 2: Evidence Ready */}
            <div className={`p-3.5 rounded-xl border transition-all ${
              currentStep >= 2
                ? 'bg-white border-[#D1EBE0] shadow-2xs'
                : currentStep === 1
                ? 'bg-white border-purple-300 shadow-2xs'
                : 'bg-white/60 border-[#E8E8E5] opacity-60'
            }`}>
              <div className="flex items-center justify-between pb-1">
                <span className={`font-semibold flex items-center gap-1.5 ${currentStep >= 2 ? 'text-emerald-950' : 'text-purple-950'}`}>
                  {currentStep >= 2 ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <div className="w-4 h-4 rounded-full border-2 border-purple-600 flex items-center justify-center text-[10px] font-bold text-purple-700">2</div>
                  )}
                  2. Evidence Ready
                </span>
                <span className={`text-[10px] uppercase font-mono px-1.5 py-0.5 rounded font-medium border ${
                  currentStep >= 2
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-purple-50 text-purple-800 border-purple-200'
                }`}>
                  {currentStep >= 2 ? 'Evidence Available' : 'Next Action'}
                </span>
              </div>
              <p className={`text-[11px] leading-relaxed ${currentStep >= 2 ? 'text-[#686868]' : 'text-purple-900'}`}>
                {currentStep >= 2
                  ? 'The affected call site, reviewed rule, and official evidence are ready for human review.'
                  : 'Review the affected call site and official evidence below.'}
              </p>
            </div>

            {/* Step 3: Human Review */}
            <div className={`p-3.5 rounded-xl border transition-all ${
              currentStep >= 3
                ? 'bg-white border-[#D1EBE0] shadow-2xs'
                : currentStep === 2
                ? 'bg-white border-purple-300 shadow-2xs'
                : 'bg-white/60 border-[#E8E8E5] opacity-60'
            }`}>
              <div className="flex items-center justify-between pb-1">
                <span className={`font-semibold flex items-center gap-1.5 ${currentStep >= 3 ? 'text-emerald-950' : 'text-zinc-700'}`}>
                  {currentStep >= 3 ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <div className="w-4 h-4 rounded-full border-2 border-zinc-400 flex items-center justify-center text-[10px] font-bold text-zinc-600">3</div>
                  )}
                  3. Human Review
                </span>
                <span className={`text-[10px] uppercase font-mono px-1.5 py-0.5 rounded font-medium border ${
                  currentStep >= 3
                    ? 'bg-blue-50 text-blue-800 border-blue-200'
                    : currentStep === 2
                    ? 'bg-purple-50 text-purple-800 border-purple-200'
                    : 'bg-zinc-100 text-zinc-600 border-zinc-200'
                }`}>
                  {currentStep >= 3 ? 'Review Required' : 'Pending Review'}
                </span>
              </div>
              <p className={`text-[11px] leading-relaxed ${currentStep >= 3 ? 'text-[#686868]' : 'text-zinc-600'}`}>
                {currentStep >= 3
                  ? 'Use the evidence and source location to decide the remediation in your existing workflow.'
                  : 'Review the evidence first. Eligible findings can proceed through verified migration planning and an isolated Draft PR; default-branch writes remain blocked.'}
              </p>
            </div>
          </div>
        </div>

        {/* IMPACT VISUALIZATION FLOW */}
        <div className="p-5 rounded-2xl bg-[#F6F6F4] border border-[#E8E8E5] space-y-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#686868]">
            AST Change Traversal Path
          </div>
          <div className="flex flex-col md:flex-row items-center justify-between gap-3 text-xs">
            <div className="w-full md:w-auto p-3 rounded-xl bg-white border border-[#E8E8E5] space-y-0.5">
              <div className="text-[10px] text-[#686868] font-semibold">1. Vendor API Change ID</div>
              <div className="font-mono text-purple-700 font-semibold">{finding.change_id}</div>
            </div>

            <ArrowRight className="w-4 h-4 text-zinc-400 hidden md:block shrink-0" />

            <div className="w-full md:w-auto p-3 rounded-xl bg-white border border-[#E8E8E5] space-y-0.5">
              <div className="text-[10px] text-[#686868] font-semibold">2. Target Symbol</div>
              <div className="font-mono text-blue-700 font-semibold">{finding.symbol}</div>
            </div>

            <ArrowRight className="w-4 h-4 text-zinc-400 hidden md:block shrink-0" />

            <div className="w-full md:w-auto p-3 rounded-xl bg-white border border-[#E8E8E5] space-y-0.5">
              <div className="text-[10px] text-[#686868] font-semibold">3. Repository Call Site</div>
              <div className="font-mono text-[#111111] font-semibold">
                {finding.file_path}:{finding.line_number}
              </div>
            </div>

            <ArrowRight className="w-4 h-4 text-zinc-400 hidden md:block shrink-0" />

            <div className="w-full md:w-auto p-3 rounded-xl bg-[#EEF7F2] border border-[#D1EBE0] space-y-0.5">
              <div className="text-[10px] text-emerald-800 font-semibold">4. Detector Confidence</div>
              <div
                className="font-mono text-emerald-900 font-semibold flex items-center gap-1.5"
                title="Confidence reflects the detector's match strength for this known API-change rule."
              >
                <span>
                  {typeof finding.confidence === 'number' || !isNaN(Number(finding.confidence))
                    ? `${Math.round(Number(finding.confidence) * 100)}% — AST match`
                    : finding.confidence}
                </span>
                <span className="text-[10px] font-normal text-emerald-700 font-mono">
                  (score: {finding.confidence})
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* WORKBENCH SPLIT: LEFT CODE DIFF (65%) / RIGHT EVIDENCE & ACTIONS (35%) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* LEFT 65%: CODE VIEW / DIFF PANEL */}
        <div className="lg:col-span-8 space-y-6">
          <div className="rounded-[28px] bg-white border border-[#E8E8E5] p-6 space-y-4 shadow-xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#E8E8E5]">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#111111]">
                <FileCode className="w-4 h-4 text-purple-700" />
                <span>
                  `Repository Source Evidence — ${finding.file_path}`
                </span>
              </div>
              <span className="text-[11px] font-mono text-[#686868]">{finding.repo_name}</span>
            </div>

            {migration?.patch_diff ? (
              <div className="space-y-3">
                <div className="text-xs text-[#686868]">
                  This patch record is retained for audit context. New patches are generated only for reviewed, digest-bound templates after exact-baseline verification.
                </div>
                <pre className="rounded-2xl bg-zinc-950 p-5 font-mono text-xs text-zinc-100 overflow-x-auto whitespace-pre leading-relaxed border border-zinc-800">
                  {migration.patch_diff}
                </pre>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="text-xs text-[#686868]">
                  Call site captured during static AST traversal at line {finding.line_number}:
                </div>
                <pre className="rounded-2xl bg-zinc-950 p-5 font-mono text-xs text-zinc-100 overflow-x-auto whitespace-pre leading-relaxed border border-zinc-800">
                  {finding.source_snippet || `// Call site location: ${finding.file_path}:${finding.line_number}\n${finding.symbol}`}
                </pre>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT 35%: ACTIONS, EVIDENCE & PR */}
        <div className="lg:col-span-4 space-y-6">
          {/* ACTION PANEL */}
          <div className="rounded-[24px] bg-white border border-[#E8E8E5] p-6 space-y-4 shadow-xs">
            <h3 className="text-base font-semibold text-[#111111] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-purple-700" />
              Review Actions
            </h3>

            {!migration ? (
              <div className="space-y-3">
                <p className="text-xs text-[#686868] leading-relaxed">
                  {finding.capability?.migrationAvailable && finding.capability.verificationAvailable
                    ? 'This exact finding matches a reviewed, digest-bound migration template. Create a plan first, then request an isolated verification before any Draft PR is written.'
                    : 'Review the affected call site, matched rule, and official evidence. No safe migration template is available for this finding.'}
                </p>
                {finding.capability?.migrationAvailable && finding.capability.verificationAvailable ? (
                  <Button size="md" variant="primary" onClick={() => void planMigration()} disabled={actionLoading !== null} className="w-full gap-2 font-medium">
                    {actionLoading === 'plan' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                    <span>{actionLoading === 'plan' ? 'Creating plan…' : 'Create migration plan'}</span>
                  </Button>
                ) : (
                  <div className="w-full rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-center text-xs font-medium text-amber-900">
                    Human review required · no executable template
                  </div>
                )}
              </div>
            ) : !migration.pr_number ? (
              <div className="space-y-4">
                <p className="text-xs text-[#686868] leading-relaxed">
                  {migration.lifecycle_state === 'Verification Unavailable'
                    ? 'Historical verification is unavailable. No new repository change was created.'
                    : migration.lifecycle_state === 'Verification Failed'
                    ? 'Historical verification failed. No new repository change was created.'
                    : isVerificationJobActive(migration.verification_job_status)
                    ? 'Verification is still processing. No repository change will be created until the exact baseline and source evidence pass.'
                    : 'The plan is ready. Request verification to generate a Draft PR only after the exact baseline and source digests are confirmed.'}
                </p>

                {/* Pre-proposal branch & safety information */}
                <div className="p-3.5 rounded-xl bg-[#F6F6F4] border border-[#E8E8E5] space-y-2.5 text-xs">
                  <div className="space-y-1">
                    <div className="text-[10px] uppercase font-semibold text-[#686868]">Target Branch</div>
                    <div className="font-mono text-[11px] text-purple-900 bg-white px-2.5 py-1.5 rounded-lg border border-[#E8E8E5] break-all font-semibold">
                      {migration.target_branch || migration.branch_name || 'Pending assignment'}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="text-[10px] uppercase font-semibold text-[#686868]">Base Branch</div>
                    <div className="font-mono text-[11px] text-[#111111] bg-white px-2.5 py-1.5 rounded-lg border border-[#E8E8E5]">
                      {finding.default_branch || 'main'}
                    </div>
                  </div>

                  <div className="pt-1 text-[11px] text-emerald-800 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>Verified Draft PR only • default branch protected</span>
                  </div>
                </div>

                <Button
                  size="md"
                  variant="primary"
                  onClick={() => void proposeMigration()}
                  disabled={actionLoading !== null || isVerificationJobActive(migration.verification_job_status)}
                  className="w-full gap-2 font-medium"
                >
                  {actionLoading === 'propose' || isVerificationJobActive(migration.verification_job_status) ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                  <span>{isVerificationJobActive(migration.verification_job_status) ? 'Verification in progress…' : actionLoading === 'propose' ? 'Starting verification…' : 'Verify and create Draft PR'}</span>
                </Button>
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-[#EBF3FC] border border-[#C6E1FA] space-y-2">
                <div className="flex items-center gap-2 text-blue-900 font-semibold text-xs">
                  <GitPullRequest className="w-4 h-4 text-blue-600" />
                  <span>{getPullRequestStateLabel(migration.pr_state)} · #{migration.pr_number}</span>
                </div>
                <p className="text-[11px] text-blue-800">
                  Target Branch: <code className="font-mono bg-white px-1 rounded border border-[#C6E1FA]">{migration.branch_name || migration.target_branch}</code>
                </p>
                <div className="pt-2">
                  <a href={migration.pr_url} target="_blank" rel="noreferrer" className="block">
                    <Button size="sm" variant="primary" className="w-full gap-1.5 text-xs">
                      <span>View on GitHub</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </Button>
                  </a>
                </div>
              </div>
            )}
          </div>

          {/* FINDING WORKFLOW */}
          <section aria-labelledby="finding-workflow-heading" className="rounded-[24px] bg-white border border-[#E8E8E5] p-6 space-y-4 shadow-xs">
            <div>
              <h3 id="finding-workflow-heading" className="text-base font-semibold text-[#111111]">Finding workflow</h3>
              <p className="mt-1 text-xs text-[#686868]">Tenant-scoped assignment, lifecycle and suppression evidence. This panel is read-only.</p>
            </div>
            {workflowState === "loading" ? <p role="status" className="text-xs text-[#686868]">Loading workflow evidence…</p> : workflowState === "unavailable" ? <p role="status" className="rounded-xl border border-dashed border-[#D8D8D4] bg-[#FAFAF8] p-3 text-xs text-[#686868]">Workflow evidence is unavailable until its authorized store is ready.</p> : workflow ? <><div className="grid gap-2 text-[11px] sm:grid-cols-3"><div className="rounded-xl border border-[#E8E8E5] bg-[#F6F6F4] p-3"><span className="block uppercase text-[#686868]">Lifecycle</span><span className="mt-1 block font-medium text-[#111111]">{workflow.lifecycleState}</span></div><div className="rounded-xl border border-[#E8E8E5] bg-[#F6F6F4] p-3"><span className="block uppercase text-[#686868]">Assignment</span><span className="mt-1 block font-medium text-[#111111]">{workflow.assignment.status}</span></div><div className="rounded-xl border border-[#E8E8E5] bg-[#F6F6F4] p-3"><span className="block uppercase text-[#686868]">Suppression</span><span className="mt-1 block font-medium text-[#111111]">{workflow.suppression?.effective ? workflow.suppression.kind ?? "active" : "none"}</span></div></div>{workflow.history.length === 0 ? <p className="text-xs text-[#686868]">No workflow events recorded.</p> : <ol aria-label="Finding workflow history" className="space-y-3">{workflow.history.map((event) => <li key={event.id} className="rounded-xl border border-[#E8E8E5] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium capitalize text-[#111111]">{event.action.replaceAll("_", " ")} · revision {event.revision}</span><time dateTime={event.createdAt} className="text-[11px] text-[#686868]">{new Date(event.createdAt).toLocaleString()}</time></div><p className="mt-1 break-words text-[11px] text-[#686868]">{event.reason}</p></li>)}</ol>}</> : null}
          </section>

          {workflow && canEditWorkflow && <section aria-labelledby="finding-workflow-controls-heading" className="rounded-[24px] border border-purple-200 bg-purple-50/40 p-6 space-y-4 shadow-xs">
            <div><h3 id="finding-workflow-controls-heading" className="text-base font-semibold text-[#111111]">Update workflow</h3><p className="mt-1 text-xs text-[#686868]">Owner/admin review capability is required. Every change is evidence-bound and uses the current optimistic version.</p></div>
            <label className="block text-xs text-[#686868]">Reason<textarea value={workflowReason} onChange={(event) => setWorkflowReason(event.target.value)} rows={3} maxLength={1000} placeholder="Explain the review decision…" className="mt-1 w-full rounded-lg border border-[#D8D8D4] bg-white p-3 text-base text-[#111111]" /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2 rounded-xl border border-[#E8E8E5] bg-white p-3"><label className="block text-xs text-[#686868]">Assignee<select value={workflowAssignee} onChange={(event) => setWorkflowAssignee(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]"><option value="">Unassigned</option>{workflowMembers.map((member) => <option key={member.userId} value={member.userId}>{member.name} · {member.email}</option>)}</select></label><Button type="button" size="sm" onClick={() => void updateWorkflow({ action: 'assign', assigneeUserId: workflowAssignee || null }, 'assignment')} disabled={workflowAction !== null || !workflowReason.trim()}>{workflowAction === 'assignment' ? 'Saving…' : 'Assign'}</Button></div>
              <div className="space-y-2 rounded-xl border border-[#E8E8E5] bg-white p-3"><label className="block text-xs text-[#686868]">Lifecycle<select value={workflowTransition} onChange={(event) => setWorkflowTransition(event.target.value as typeof workflowTransition)} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]"><option value="acknowledged">Acknowledged</option><option value="remediating">Remediating</option><option value="reopened">Reopened</option></select></label><Button type="button" size="sm" onClick={() => void updateWorkflow({ action: 'transition', toState: workflowTransition }, 'transition')} disabled={workflowAction !== null || !workflowReason.trim()}>{workflowAction === 'transition' ? 'Saving…' : 'Record transition'}</Button></div>
              <div className="space-y-2 rounded-xl border border-[#E8E8E5] bg-white p-3 sm:col-span-2"><label className="block text-xs text-[#686868]">Suppression<select value={workflowSuppression} onChange={(event) => setWorkflowSuppression(event.target.value as typeof workflowSuppression)} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]"><option value="false_positive">False positive</option><option value="risk_accepted">Risk accepted</option><option value="snoozed">Snoozed</option></select></label>{workflowSuppression === 'snoozed' && <label className="block text-xs text-[#686868]">Expires<input type="datetime-local" value={workflowExpiry} onChange={(event) => setWorkflowExpiry(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[#D8D8D4] px-3 text-base text-[#111111]" /></label>}<div className="flex flex-wrap gap-2"><Button type="button" size="sm" onClick={() => void updateWorkflow({ action: 'suppress', kind: workflowSuppression, expiresAt: workflowSuppression === 'snoozed' && workflowExpiry ? new Date(workflowExpiry).toISOString() : null }, 'suppression')} disabled={workflowAction !== null || !workflowReason.trim() || (workflowSuppression === 'snoozed' && !workflowExpiry)}>{workflowAction === 'suppression' ? 'Saving…' : 'Apply suppression'}</Button>{workflow.suppression?.effective && <Button type="button" size="sm" variant="outline" onClick={() => void updateWorkflow({ action: 'clear_suppression' }, 'suppression clear')} disabled={workflowAction !== null || !workflowReason.trim()}>{workflowAction === 'suppression clear' ? 'Saving…' : 'Clear suppression'}</Button>}</div></div>
            </div>
          </section>}

          {finding.capability?.remediation && (
            <div className="rounded-[24px] border border-amber-200 bg-amber-50/70 p-6 space-y-4 shadow-xs">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-base font-semibold text-amber-950 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700" />
                  {finding.capability.remediation.mode === 'manual-guidance' ? 'Migration playbook' : 'Review-only migration proposal'}
                </h3>
                <span className="rounded-full border border-amber-200 bg-white px-2 py-1 font-mono text-[10px] text-amber-900">
                  {finding.capability.remediation.templateId}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-amber-950">{finding.capability.remediation.summary}</p>
              <p className="text-[11px] leading-relaxed text-amber-900">{finding.capability.remediation.limitation}</p>
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-900">Recommended steps</p>
                  <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-[11px] leading-relaxed text-amber-950">
                    {finding.capability.remediation.steps.map((step) => <li key={step}>{step}</li>)}
                  </ol>
                </div>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-900">Validation before change</p>
                  <ul className="mt-2 list-disc space-y-1.5 pl-4 text-[11px] leading-relaxed text-amber-950">
                    {finding.capability.remediation.validation.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {/* VERIFICATION CONTRACT CARD */}
          <div className="rounded-[24px] bg-white border border-[#E8E8E5] p-6 space-y-4 shadow-xs">
            <h3 className="text-base font-semibold text-[#111111] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              Safety & Verification Invariants
            </h3>

            <div className="space-y-2 text-xs">
              <div className="p-3 rounded-xl bg-[#EEF7F2] border border-[#D1EBE0] space-y-0.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-emerald-950">Draft-Only Policy</span>
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                </div>
                <div className="text-[11px] text-emerald-800">Direct merges & auto-merges are strictly blocked.</div>
              </div>

              <div className="p-3 rounded-xl bg-[#EEF7F2] border border-[#D1EBE0] space-y-0.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-emerald-950">Isolated Branch Target</span>
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                </div>
                <div className="text-[11px] text-emerald-800">Default branch protected from automatic writes.</div>
              </div>

              <div className="p-3 rounded-xl bg-[#EEF7F2] border border-[#D1EBE0] space-y-0.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-emerald-950">Patch Scope Enforcement</span>
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                </div>
                <div className="text-[11px] text-emerald-800">Critical files (.env, workflows, package configs) protected.</div>
              </div>

              <div className="p-3 rounded-xl bg-[#EEF7F2] border border-[#D1EBE0] space-y-0.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-emerald-950">Canonical Digest Verification</span>
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                </div>
                <div className="text-[11px] text-emerald-800 font-mono truncate">
                  {migration?.patch_digest ? `SHA256: ${migration.patch_digest.slice(0, 16)}...` : 'Computed prior to write.'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
