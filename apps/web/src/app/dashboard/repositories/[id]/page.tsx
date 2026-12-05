"use client";

import { use, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { StatusPill } from "@/components/ui/status-pill";
import { Button } from "@/components/ui/button";
import { parseRepositoryDetailResponse, parseScanActionResponse, type FindingRecord, type RepositoryDetail, type ScanRecord } from "@/lib/repository-contract";
import { parseMemberCollection, type MemberProjection } from "@/lib/organization-collection-contract";
import { parseWorkspaceSettings, type WorkspaceSettingsProjection } from "@/lib/organization-settings-contract";
import {
  GitBranch,
  AlertTriangle,
  CheckCircle2,
  ArrowLeft,
  ExternalLink,
  Play,
  Loader2,
  RefreshCw,
  FileCode,
} from "lucide-react";

type RepositoryOwner = { userId: string; name: string; email: string; source: "manual" | "codeowners"; updatedAt: string };
type OwnerState = "loading" | "ready" | "unavailable";

function parseRepositoryOwners(payload: unknown): RepositoryOwner[] | null {
  if (!payload || typeof payload !== "object" || !Array.isArray((payload as { owners?: unknown }).owners)) return null;
  const owners: RepositoryOwner[] = [];
  for (const value of (payload as { owners: unknown[] }).owners) {
    if (!value || typeof value !== "object") return null;
    const item = value as Partial<RepositoryOwner>;
    if (typeof item.userId !== "string" || typeof item.name !== "string" || typeof item.email !== "string" || (item.source !== "manual" && item.source !== "codeowners") || typeof item.updatedAt !== "string") return null;
    owners.push({ userId: item.userId, name: item.name, email: item.email, source: item.source, updatedAt: item.updatedAt });
  }
  return owners;
}

export default function RepositoryDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const [repo, setRepo] = useState<RepositoryDetail | null>(null);
  const [scans, setScans] = useState<ScanRecord[]>([]);
  const [findings, setFindings] = useState<FindingRecord[]>([]);
  const [owners, setOwners] = useState<RepositoryOwner[]>([]);
  const [ownerState, setOwnerState] = useState<OwnerState>("loading");
  const [workspaceSettings, setWorkspaceSettings] = useState<WorkspaceSettingsProjection | null>(null);
  const [members, setMembers] = useState<MemberProjection[]>([]);
  const [selectedOwnerIds, setSelectedOwnerIds] = useState<string[]>([]);
  const [ownerSaving, setOwnerSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const loadErrorRef = useRef<HTMLDivElement>(null);

  async function loadData() {
    setLoadError(null);
    try {
      const res = await fetch(`/api/repositories/${id}`);
      if (res.status === 404) {
        setRepo(null);
        setScans([]);
        setFindings([]);
        return;
      }
      if (!res.ok) throw new Error("Repository details are temporarily unavailable.");
      const parsed = parseRepositoryDetailResponse(await res.json());
      if (!parsed) {
        throw new Error("Repository details returned an invalid response.");
      }
      setRepo(parsed.repository);
      setScans(parsed.scans);
      setFindings(parsed.findings);
      setOwnerState("loading");
      try {
        const ownerResponse = await fetch(`/api/workspace/repositories/${parsed.repository.id}/owners`, { cache: "no-store" });
        const ownerPayload: unknown = await ownerResponse.json();
        const parsedOwners = parseRepositoryOwners(ownerPayload);
        if (!ownerResponse.ok || !parsedOwners) throw new Error("Repository ownership is unavailable.");
        setOwners(parsedOwners);
        setSelectedOwnerIds(parsedOwners.map((owner) => owner.userId));
        setOwnerState("ready");
      } catch {
        setOwners([]);
        setOwnerState("unavailable");
      }
      try {
        const [settingsResponse, membersResponse] = await Promise.all([
          fetch("/api/workspace/settings", { cache: "no-store" }),
          fetch("/api/workspace/members", { cache: "no-store" }),
        ]);
        const settings = parseWorkspaceSettings(await settingsResponse.json());
        const memberCollection = parseMemberCollection(await membersResponse.json());
        setWorkspaceSettings(settings);
        setMembers(memberCollection ?? []);
      } catch {
        setWorkspaceSettings(null);
        setMembers([]);
      }
    } catch (loadErrorValue) {
      setLoadError(loadErrorValue instanceof Error ? loadErrorValue.message : "Repository details are temporarily unavailable.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, [id]);
  useEffect(() => {
    if (loadError) loadErrorRef.current?.focus();
  }, [loadError]);

  async function handleTriggerScan() {
    if (!repo) return;
    setScanning(true);
    setMessage({ text: "Triggering AST compatibility scan against repository..." });

    try {
      const res = await fetch(`/api/repositories/${repo.id}/scan`, {
        method: "POST",
      });
      const findingsCount = parseScanActionResponse(await res.json());

      if (!res.ok) {
        throw new Error("Scan execution failed.");
      }
      if (findingsCount === undefined) throw new Error("Scan returned an invalid response.");

      setMessage({
        text: `Scan complete: ${findingsCount} findings recorded.`,
      });
      await loadData();
    } catch (err: unknown) {
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally {
      setScanning(false);
    }
  }

  async function saveOwners(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!repo || !workspaceSettings || (workspaceSettings.role !== "owner" && workspaceSettings.role !== "admin")) return;
    setOwnerSaving(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/workspace/repositories/${repo.id}/owners`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ownerUserIds: selectedOwnerIds }),
      });
      const payload: unknown = await response.json();
      const parsedOwners = parseRepositoryOwners(payload);
      if (!response.ok || !parsedOwners) throw new Error("Repository ownership could not be updated.");
      setOwners(parsedOwners);
      setSelectedOwnerIds(parsedOwners.map((owner) => owner.userId));
      setMessage({ text: "Repository ownership updated." });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Repository ownership could not be updated.", error: true });
    } finally {
      setOwnerSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="py-20 text-center text-xs text-[#686868] font-sans">
        <Loader2 aria-hidden="true" className="w-6 h-6 animate-spin mx-auto mb-2 text-purple-700" />
        <span>Loading repository details...</span>
      </div>
    );
  }

  if (!repo) {
    return (
      <div className="space-y-4 font-sans text-xs">
        <Link href="/dashboard/repositories" className="text-zinc-500 hover:text-black flex items-center gap-1">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Repositories
        </Link>
        {loadError ? (
          <div ref={loadErrorRef} role="alert" aria-live="assertive" tabIndex={-1} className="p-8 text-center bg-rose-50 border border-rose-200 rounded-[24px] outline-none focus-visible:ring-2 focus-visible:ring-rose-900 focus-visible:ring-offset-2">
            <p className="text-rose-900">{loadError}</p>
            <Button type="button" size="sm" variant="outline" onClick={loadData} className="mt-4 border-rose-300 bg-white text-rose-900">Retry</Button>
          </div>
        ) : (
          <div className="p-8 text-center bg-white border border-[#E8E8E5] rounded-[24px]">
            Repository not found or access denied.
          </div>
        )}
      </div>
    );
  }

  const latestScan = scans[0];
  const latestScanIsActive = scanning || latestScan?.status === "pending" || latestScan?.status === "running";

  return (
    <div className="space-y-6 max-w-[1440px] font-sans text-xs">
      {/* BACK BUTTON */}
      <div>
        <Link
          href="/dashboard/repositories"
          className="inline-flex items-center gap-1.5 text-xs text-[#686868] hover:text-[#111111] font-medium transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Repositories
        </Link>
      </div>

      {/* HERO BAND */}
      <div className="rounded-[28px] bg-white border border-[#E8E8E5] p-6 sm:p-8 space-y-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold font-mono text-[#111111]">
                {repo.name}
              </h1>
              <StatusPill
                status={findings.length > 0 ? "affected" : "healthy"}
                label={findings.length > 0 ? `${findings.length} Breaking Findings` : "All Gates Healthy"}
              />
            </div>
            <div className="flex items-center gap-4 text-xs text-[#686868] font-mono">
              <span>{repo.full_name}</span>
              <span>·</span>
              <span className="flex items-center gap-1">
                <GitBranch className="w-3.5 h-3.5 text-purple-700" /> {repo.default_branch}
              </span>
              <span>·</span>
              <span>GitHub ID: {repo.github_repository_id}</span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={loadData}
              aria-busy={loading ? "true" : undefined}
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              className="text-xs font-medium"
            >
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={scanning}
              onClick={handleTriggerScan}
              className="gap-1.5 text-xs font-medium"
            >
              {scanning ? (
                <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play aria-hidden="true" className="w-3.5 h-3.5" />
              )}
              <span>{scanning ? "Analyzing AST..." : "Run AST Scan"}</span>
            </Button>
          </div>
        </div>

        {/* HONEST SCAN STATE BANNER */}
        <div className="p-4 rounded-2xl bg-[#F6F6F4] border border-[#E8E8E5] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-3">
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 border ${
              scanning
                ? "bg-purple-50 text-purple-700 border-purple-200"
                : scans.length === 0
                ? "bg-zinc-100 text-zinc-600 border-zinc-200"
                : scans[0]?.status === "failed"
                ? "bg-rose-50 text-rose-700 border-rose-200"
                : "bg-emerald-50 text-emerald-700 border-emerald-200"
            }`}>
              {scanning ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : scans.length === 0 ? (
                <FileCode className="w-4 h-4" />
              ) : scans[0]?.status === "failed" ? (
                <AlertTriangle className="w-4 h-4" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
            </div>

            <div className="space-y-0.5">
              <div className="font-semibold text-[#111111] flex items-center gap-2">
                <span>Scan Status:</span>
                <span className="font-mono uppercase text-[11px] text-purple-800">
                  {scanning
                    ? "Scan in progress"
                    : scans.length === 0
                    ? "Not Scanned"
                    : scans[0]?.status === "failed"
                    ? "Scan Failed"
                    : "Scan Completed"}
                </span>
              </div>
              <p className="text-[11px] text-[#686868]">
                {scanning
                  ? "Running deterministic in-memory AST analysis against latest commit tree..."
                  : scans.length === 0
                  ? "No compatibility scans recorded yet. Trigger an AST scan to detect vendor breaking changes."
                  : scans[0]?.status === "failed"
                  ? "Previous scan encountered an issue fetching repository contents. Retry scan anytime."
                  : `Analyzed commit ${scans[0]?.sha ? scans[0].sha.slice(0, 8) : 'latest'} · ${findings.length} breaking change${findings.length === 1 ? '' : 's'} recorded.`}
              </p>
            </div>
          </div>

          <div className="shrink-0">
            <Button
              size="sm"
              variant={scans[0]?.status === "failed" || scans.length === 0 ? "primary" : "outline"}
              disabled={scanning}
              onClick={handleTriggerScan}
              className="gap-1.5 text-xs font-medium"
            >
              {scanning ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>{scanning ? "Analyzing AST..." : scans[0]?.status === "failed" ? "Retry Scan" : "Run AST Scan"}</span>
            </Button>
          </div>
        </div>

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
      </div>

      {/* REPOSITORY OWNERSHIP */}
      <section aria-labelledby="repository-owners-heading" className="rounded-[28px] bg-white border border-[#E8E8E5] p-6 space-y-4 shadow-xs">
        <div>
          <h2 id="repository-owners-heading" className="text-base font-semibold text-[#111111]">Repository ownership</h2>
          <p className="mt-1 text-xs text-[#686868]">Workspace-scoped ownership evidence used for review routing. This view is read-only.</p>
        </div>
        {ownerState === "loading" ? <p role="status" className="text-xs text-[#686868]">Loading ownership evidence…</p> : ownerState === "unavailable" ? <p role="status" className="rounded-xl border border-dashed border-[#D8D8D4] bg-[#FAFAF8] p-3 text-xs text-[#686868]">Ownership evidence is unavailable until the authorized ownership store is ready.</p> : owners.length === 0 ? <p role="status" className="text-xs text-[#686868]">No owners are assigned to this repository.</p> : <ul aria-label="Repository owners" className="divide-y divide-[#E8E8E5]">{owners.map((owner) => <li key={owner.userId} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><p className="truncate text-sm font-medium text-[#111111]">{owner.name}</p><p className="truncate text-xs text-[#686868]">{owner.email}</p></div><span className="shrink-0 rounded-full border border-[#D8D8D4] px-2.5 py-1 text-[11px] capitalize text-[#686868]">{owner.source}</span></li>)}</ul>}
        {workspaceSettings && (workspaceSettings.role === "owner" || workspaceSettings.role === "admin") && <form onSubmit={saveOwners} className="space-y-3 border-t border-[#E8E8E5] pt-4"><label htmlFor="repository-owner-users" className="block text-xs font-medium text-[#333333]">Assign workspace owners</label><select id="repository-owner-users" multiple value={selectedOwnerIds} onChange={(event) => setSelectedOwnerIds(Array.from(event.target.selectedOptions, (option) => option.value))} disabled={ownerSaving} className="min-h-28 w-full rounded-lg border border-[#D8D8D4] bg-white p-2 text-base text-[#111111]">{members.map((member) => <option key={member.userId} value={member.userId}>{member.name} · {member.email}</option>)}</select><p className="text-[11px] text-[#686868]">Hold Ctrl/Cmd to select multiple members. Saving replaces only this repository’s owner assignments.</p><Button type="submit" size="sm" disabled={ownerSaving} aria-busy={ownerSaving ? "true" : undefined}>{ownerSaving ? "Saving…" : "Save owners"}</Button></form>}
      </section>

      {/* REPOSITORY FINDINGS */}
      <div className="space-y-4">
        <h2 className="text-base font-semibold text-[#111111] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-purple-700" />
          Compatibility Findings ({findings.length})
        </h2>

        {findings.length === 0 ? (
          <div className="p-8 text-center bg-white border border-[#E8E8E5] rounded-[24px] space-y-2">
            {latestScanIsActive ? (
              <>
                <Loader2 className="w-6 h-6 text-purple-700 animate-spin mx-auto" />
                <p className="font-semibold text-sm text-[#111111]">Scan in progress</p>
                <p className="text-xs text-[#686868]">MY OWL is analyzing the latest repository snapshot. Findings will appear when the scan completes.</p>
              </>
            ) : latestScan?.status === "failed" ? (
              <>
                <AlertTriangle className="w-6 h-6 text-rose-600 mx-auto" />
                <p className="font-semibold text-sm text-[#111111]">Scan failed</p>
                <p className="text-xs text-[#686868]">The latest scan did not complete. Review the status above and retry when the repository connection is available.</p>
              </>
            ) : latestScan ? (
              <>
                <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto" />
                <p className="font-semibold text-sm text-[#111111]">No breaking changes detected</p>
                <p className="text-xs text-[#686868]">The latest completed scan found no affected call sites in the reviewed provider rules.</p>
              </>
            ) : (
              <>
                <FileCode className="w-6 h-6 text-zinc-500 mx-auto" />
                <p className="font-semibold text-sm text-[#111111]">No scan completed yet</p>
                <p className="text-xs text-[#686868]">Run an AST scan to inspect the repository with the reviewed provider rules.</p>
              </>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {findings.map((finding) => (
              <div
                key={finding.id}
                className="rounded-[24px] bg-white border border-[#E8E8E5] p-6 space-y-4 shadow-xs hover:border-[#111111]/30 transition-all"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full bg-purple-50 text-purple-800 border border-purple-200 text-[10px] font-semibold uppercase">
                        {finding.provider}
                      </span>
                      <h3 className="text-sm font-semibold text-[#111111]">
                        {finding.title}
                      </h3>
                    </div>
                    <p className="text-xs text-[#686868] leading-relaxed">
                      {finding.description}
                    </p>
                  </div>
                  <StatusPill status="affected" label={finding.severity.toUpperCase()} />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-[#F6F6F4] border border-[#E8E8E5]">
                    <div className="text-[10px] text-[#686868] uppercase font-semibold">Location</div>
                    <div className="font-mono text-[#111111] font-semibold">
                      {finding.file_path}:{finding.line_number}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#F6F6F4] border border-[#E8E8E5]">
                    <div className="text-[10px] text-[#686868] uppercase font-semibold">Matched AST Symbol</div>
                    <div className="font-mono text-purple-700 font-semibold">{finding.symbol}</div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#F6F6F4] border border-[#E8E8E5]">
                    <div className="text-[10px] text-[#686868] uppercase font-semibold">Detector Confidence</div>
                    <div
                      className="font-mono text-[#111111] font-semibold"
                      title="Confidence reflects the detector's match strength for this known API-change rule."
                    >
                      {typeof finding.confidence === 'number' || !isNaN(Number(finding.confidence))
                        ? `${Math.round(Number(finding.confidence) * 100)}% — AST match`
                        : finding.confidence}
                    </div>
                  </div>
                </div>

                <div className="pt-2 flex items-center justify-between border-t border-[#E8E8E5]">
                  <span className="text-xs text-[#686868]">
                    Rule: <code className="font-mono text-[11px] text-[#111111]">{finding.change_id}</code>
                  </span>
                  <Link href={`/dashboard/findings/${finding.id}`}>
                    <Button size="sm" variant="primary" className="gap-1 text-xs font-medium">
                      <span>Inspect Evidence</span>
                      <ExternalLink className="w-3 h-3" />
                    </Button>
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* SCAN HISTORY TABLE */}
      <div className="rounded-[28px] bg-white border border-[#E8E8E5] p-6 space-y-4 shadow-xs">
        <h2 className="text-base font-semibold text-[#111111] flex items-center gap-2">
          <FileCode className="w-4 h-4 text-purple-700" />
          Scan History ({scans.length})
        </h2>

        {scans.length === 0 ? (
          <p className="text-xs text-[#686868] py-4 text-center">No scans recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#F6F6F4] border-b border-[#E8E8E5] text-[#686868] text-[10px] font-semibold uppercase tracking-wider">
                  <th className="py-2.5 px-3">Commit SHA</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Files Analyzed</th>
                  <th className="py-2.5 px-3">Findings</th>
                  <th className="py-2.5 px-3">Completed At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8E8E5]">
                {scans.map((s) => (
                  <tr key={s.id} className="hover:bg-[#F6F6F4]/50">
                    <td className="py-2.5 px-3 font-mono text-[#111111]">
                      {s.sha.slice(0, 10)}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={`px-2 py-0.5 rounded-full border text-[10px] font-medium ${s.status === 'failed' ? 'bg-rose-50 text-rose-800 border-rose-200' : s.status === 'pending' || s.status === 'running' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-emerald-50 text-emerald-800 border-emerald-200'}`}>
                        {s.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono">
                      {s.files_analyzed}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-semibold">
                      {s.findings_count}
                    </td>
                    <td className="py-2.5 px-3 text-[#686868]">
                      {s.completed_at ? new Date(s.completed_at).toLocaleString() : 'In progress'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
