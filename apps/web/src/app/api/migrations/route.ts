import { NextResponse } from 'next/server';
import { formatCanonicalMigrationBranch } from '@apiproof/core';
import { VerificationSnapshotEvidenceSchema } from '@apiproof/shared';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth';
import { getDatabase } from '@/lib/server/db';
import { withPostgresTenantContext } from '@/lib/server/db/postgres-tenant-context.js';
import { getMigrationLifecycleState, hasExecutionVerifiedMigrationEvidence } from '@/lib/server/migration-lifecycle.js';
import { organizationErrorResponse, PRIVATE_NO_STORE_HEADERS, resolveWorkspaceForRequest } from '@/lib/server/organization-route.js';

export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  }

  let workspace;
  try {
    workspace = await resolveWorkspaceForRequest(req, user.id);
  } catch (error) {
    return organizationErrorResponse(error);
  }

  let migrations: unknown[];
  try {
    const db = getDatabase();
    migrations = await withPostgresTenantContext(db, user.id, workspace.id, (tx) => tx.query(`
      SELECT m.id, m.finding_id, m.repository_id, m.plan_id, m.status, m.patch_diff, m.patch_digest, m.verification_report, m.created_at,
             f.title as finding_title, f.symbol, f.file_path, f.line_number, f.change_id,
             r.name as repo_name, r.full_name as repo_full_name,
             pr.number as pr_number, pr.url as pr_url, pr.branch_name, pr.state as pr_state
      FROM migrations m
      JOIN findings f ON f.id = m.finding_id
      JOIN repositories r ON r.id = m.repository_id
      LEFT JOIN pull_requests pr ON pr.migration_id = m.id
      JOIN workspace_members wm ON wm.workspace_id = r.workspace_id
      WHERE wm.user_id = ? AND r.workspace_id = ? AND r.lifecycle = 'active'
      ORDER BY m.created_at DESC
    `, [user.id, workspace.id]), extractSessionId(req));
  } catch {
    return NextResponse.json(
      { error: 'Migration review records are temporarily unavailable.' },
      { status: 503, headers: PRIVATE_NO_STORE_HEADERS },
    );
  }

  const mapped = (migrations as Array<Record<string, unknown>>).map((m) => ({
    ...m,
    execution_verified: hasExecutionVerifiedMigrationEvidence(m.verification_report),
    ...analysisEvidence(m.verification_report),
    lifecycle_state: getMigrationLifecycleState({
      status: typeof m.status === 'string' ? m.status : null,
      verificationReport: typeof m.verification_report === 'string' ? m.verification_report : null,
      hasPullRequest: typeof m.pr_number === 'number' || typeof m.pr_number === 'string',
      pullRequestState: typeof m.pr_state === 'string' ? m.pr_state : null,
    }),
    target_branch: typeof m.branch_name === 'string' && m.branch_name.length > 0
      ? m.branch_name
      : formatCanonicalMigrationBranch(String(m.change_id), String(m.id)),
  }));

  return NextResponse.json({ migrations: mapped }, { headers: PRIVATE_NO_STORE_HEADERS });
}

function analysisEvidence(raw: unknown): { analysis_completeness: 'COMPLETE' | 'INCOMPLETE' | 'FAILED' | null; analysis_limitations: string[] } {
  if (typeof raw !== 'string') return { analysis_completeness: null, analysis_limitations: [] };
  try {
    const wrapper = JSON.parse(raw) as { report?: { status?: unknown }; snapshotEvidence?: unknown; analysisStatus?: unknown };
    const snapshot = VerificationSnapshotEvidenceSchema.safeParse(wrapper.snapshotEvidence);
    const completeness = snapshot.success ? snapshot.data.completeness
      : wrapper.report?.status === 'VERIFICATION_INCOMPLETE' || wrapper.analysisStatus === 'INCOMPLETE' ? 'INCOMPLETE'
        : wrapper.report?.status === 'VERIFICATION_FAILED' ? 'FAILED' : null;
    const limitations = snapshot.success
      ? [...new Set([...snapshot.data.unresolvedLimitations, ...snapshot.data.limitations])].slice(0, 32)
      : [];
    return { analysis_completeness: completeness, analysis_limitations: limitations };
  } catch {
    return { analysis_completeness: null, analysis_limitations: [] };
  }
}
