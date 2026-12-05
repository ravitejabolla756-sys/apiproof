import { createHash } from 'node:crypto';
import type { ReviewedCompatibilityChange } from '@apiproof/shared';
import type { DatabaseAdapter } from '../db/types.js';
import { hasExactCompletedScanEvidence, type FindingResolutionClassification } from '../finding-resolution-verification.js';
import { parseBoundedProductizationProjection, PRODUCTIZATION_MAX_JSON_BYTES } from '../productization-persistence.js';
import { loadActiveProductionRegistry } from '../registry-utils.js';
import {
  CAMPAIGN_FINDING_LIMIT, CampaignError, isCampaignSha,
  type CampaignFinding, type CampaignRepositorySelection, type CampaignSummary,
} from './contract.js';

interface CampaignScan {
  id: string;
  repository_id: string;
  sha: string;
  status: string;
  completed_at: string;
  raw_result: string | null;
}

export interface BaselineEvidence {
  completedAt: string;
  migrationEligible: boolean;
  findingIds: string[];
}

export interface CampaignTargetRow {
  repository_id: string;
  scan_id: string;
  baseline_sha: string;
  baseline_completed_at: string;
  migration_eligible: number;
  full_name: string | null;
}

interface VerificationRow {
  finding_id: string;
  migration_id: string;
  classification: FindingResolutionClassification;
  scan_id: string;
  scan_repository_id: string;
  scan_status: string;
  scan_sha: string;
  merge_sha: string;
  completed_at: string;
  conflicting_finding: number;
}

export function campaignDigest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export async function loadCampaignChange(workspaceId: string, providerId: string, changeId: string): Promise<ReviewedCompatibilityChange> {
  const registry = await loadActiveProductionRegistry(workspaceId);
  const change = registry.byChangeId.get(changeId);
  if (!change || change.providerId !== providerId || change.review.provenance !== 'official' ||
      (change.review.status !== 'reviewed' && change.review.status !== 'verified')) {
    throw new CampaignError(404, 'CAMPAIGN_CHANGE_NOT_FOUND', 'Reviewed compatibility change was not found.');
  }
  const source = new URL(change.officialSourceUrl);
  if (source.protocol !== 'https:' || source.username || source.password) {
    throw new CampaignError(409, 'CAMPAIGN_CHANGE_SOURCE_INVALID', 'The reviewed source is unavailable for campaigns.');
  }
  return change;
}

function readProjection(scan: CampaignScan): Record<string, unknown> | null {
  if (!scan.raw_result || Buffer.byteLength(scan.raw_result, 'utf8') > PRODUCTIZATION_MAX_JSON_BYTES + 128) return null;
  try {
    return parseBoundedProductizationProjection(JSON.parse(scan.raw_result));
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function readBaselineEvidence(
  tx: DatabaseAdapter, repository: CampaignRepositorySelection, change: ReviewedCompatibilityChange,
): Promise<BaselineEvidence> {
  const scan = await tx.queryOne<CampaignScan>(`
    SELECT id, repository_id, sha, status, completed_at, raw_result
    FROM scans
    WHERE repository_id = ? AND status = 'completed' AND completed_at IS NOT NULL
    ORDER BY completed_at DESC, id DESC LIMIT 1
  `, [repository.repositoryId]);
  const projection = scan && scan.id === repository.scanId && hasExactCompletedScanEvidence({
    scanStatus: scan.status, scanSha: scan.sha, expectedMergeSha: repository.sha,
    scanRepositoryId: scan.repository_id, expectedRepositoryId: repository.repositoryId,
  }) ? readProjection(scan) : null;
  if (!scan || !projection || projection.scanId !== scan.id || projection.baselineSha !== scan.sha ||
      projection.analysisComplete !== true || projection.truncated !== false || !Array.isArray(projection.proofs)) {
    throw new CampaignError(409, 'CAMPAIGN_SCAN_EVIDENCE_REQUIRED', 'Each repository requires its latest completed exact-SHA scan with complete compatibility analysis.');
  }
  const proofLocations = new Map<string, boolean>();
  for (const raw of projection.proofs as unknown[]) {
    if (!raw || typeof raw !== 'object') continue;
    const proof = raw as Record<string, unknown>;
    if (proof.repositoryId !== repository.repositoryId || proof.scanId !== scan.id || proof.baselineSha !== scan.sha ||
        proof.providerId !== change.providerId || proof.changeId !== change.changeId || proof.status !== 'AFFECTED' ||
        proof.reviewStatus !== change.review.status || proof.provenance !== 'official' || proof.evidenceCoverage !== 'complete' ||
        proof.officialSourceUrl !== change.officialSourceUrl || proof.severity !== change.severity ||
        (proof.removalAt ?? undefined) !== change.removalAt || (proof.effectiveAt ?? undefined) !== change.effectiveAt ||
        typeof proof.exactFile !== 'string' || !proof.exactFile || !Number.isSafeInteger(proof.exactLine)) continue;
    const key = JSON.stringify([proof.exactFile, proof.exactLine]);
    proofLocations.set(key, proofLocations.get(key) === true || proof.migrationAvailable === true);
  }
  const findings = await tx.query<{ id: string; file_path: string; line_number: number }>(`
    SELECT id, file_path, line_number FROM findings
    WHERE scan_id = ? AND repository_id = ? AND provider = ? AND change_id = ?
    ORDER BY id LIMIT ?
  `, [scan.id, repository.repositoryId, change.providerId, change.changeId, CAMPAIGN_FINDING_LIMIT + 1]);
  if (findings.length > CAMPAIGN_FINDING_LIMIT) {
    throw new CampaignError(409, 'CAMPAIGN_FINDING_LIMIT', 'A selected repository exceeds the campaign finding limit.');
  }
  const locations = findings.map((finding) => JSON.stringify([finding.file_path, finding.line_number]));
  if (locations.length === 0 || locations.some((key) => !proofLocations.has(key)) ||
      new Set(locations).size !== proofLocations.size) {
    throw new CampaignError(409, 'CAMPAIGN_AFFECTED_EVIDENCE_REQUIRED', 'Each selected repository requires findings backed by reviewed provider evidence.');
  }
  return {
    completedAt: scan.completed_at, findingIds: findings.map((finding) => finding.id),
    migrationEligible: locations.every((key) => proofLocations.get(key) === true),
  };
}

export async function hasCampaignVerificationSchema(tx: DatabaseAdapter): Promise<boolean> {
  const table = await tx.queryOne<{ name: string }>(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'finding_resolution_verifications'",
  );
  if (!table) return false;
  const mergeShaColumn = await tx.queryOne<{ name: string }>("SELECT name FROM pragma_table_info('pull_requests') WHERE name = 'merge_sha'");
  return Boolean(mergeShaColumn);
}

async function readVerifications(
  tx: DatabaseAdapter, campaign: CampaignSummary, target: CampaignTargetRow,
): Promise<Map<string, VerificationRow>> {
  const rows = await tx.query<VerificationRow>(`
    SELECT cf.finding_id, v.migration_id, v.classification, s.id AS scan_id,
           s.repository_id AS scan_repository_id, s.sha AS scan_sha, s.status AS scan_status,
           s.completed_at, v.merge_sha,
           EXISTS (
             SELECT 1 FROM findings current
             JOIN scans current_scan ON current_scan.id = current.scan_id AND current_scan.repository_id = current.repository_id
             WHERE current.repository_id = cf.repository_id AND current.provider = ? AND current.change_id = ?
               AND current_scan.status = 'completed'
               AND (current_scan.completed_at > s.completed_at OR
                    (current_scan.completed_at = s.completed_at AND current_scan.id >= s.id))
           ) AS conflicting_finding
    FROM workspace_campaign_findings cf
    JOIN findings f ON f.id = cf.finding_id AND f.repository_id = cf.repository_id AND f.provider = ? AND f.change_id = ?
    JOIN finding_resolution_verifications v ON v.workspace_id = cf.workspace_id
         AND v.repository_id = cf.repository_id AND v.finding_id = cf.finding_id
    JOIN migrations m ON m.id = v.migration_id AND m.finding_id = cf.finding_id AND m.repository_id = cf.repository_id
    JOIN pull_requests pr ON pr.id = v.pull_request_id AND pr.migration_id = m.id AND pr.repository_id = cf.repository_id
         AND pr.state = 'merged' AND pr.merge_sha = v.merge_sha
    JOIN scans s ON s.id = v.scan_id AND s.repository_id = cf.repository_id AND s.sha = v.merge_sha
    WHERE cf.workspace_id = ? AND cf.campaign_id = ? AND cf.repository_id = ?
      AND m.baseline_sha = ? AND s.status = 'completed' AND s.completed_at >= ? AND s.sha <> ?
      AND NOT EXISTS (
        SELECT 1 FROM finding_resolution_verifications newer
        JOIN scans newer_scan ON newer_scan.id = newer.scan_id AND newer_scan.repository_id = newer.repository_id
          AND newer_scan.status = 'completed' AND newer_scan.sha = newer.merge_sha
        WHERE newer.workspace_id = v.workspace_id AND newer.repository_id = v.repository_id AND newer.finding_id = v.finding_id
          AND newer.classification <> 'resolved'
          AND newer_scan.completed_at >= s.completed_at
          AND (newer_scan.id <> s.id OR newer.id <> v.id)
      )
    ORDER BY s.completed_at DESC, s.id DESC, v.id DESC
    LIMIT ?
  `, [
    campaign.providerId, campaign.changeId, campaign.providerId, campaign.changeId,
    campaign.workspaceId, campaign.id, target.repository_id, target.baseline_sha,
    target.baseline_completed_at, target.baseline_sha, CAMPAIGN_FINDING_LIMIT * 4 + 1,
  ]);
  const verifications = new Map<string, VerificationRow>();
  if (rows.length > CAMPAIGN_FINDING_LIMIT * 4) return verifications;
  for (const row of rows) {
    if (verifications.has(row.finding_id) || !isCampaignSha(row.merge_sha) || !hasExactCompletedScanEvidence({
      scanStatus: row.scan_status, scanSha: row.scan_sha, expectedMergeSha: row.merge_sha,
      scanRepositoryId: row.scan_repository_id, expectedRepositoryId: target.repository_id,
    })) continue;
    verifications.set(row.finding_id, row);
  }
  return verifications;
}

export async function readCampaignFindings(
  tx: DatabaseAdapter, campaign: CampaignSummary, target: CampaignTargetRow, verificationAvailable: boolean,
): Promise<CampaignFinding[]> {
  const findings = await tx.query<{ finding_id: string; migration_id: string | null }>(`
    SELECT cf.finding_id, (
      SELECT m.id FROM migrations m
      WHERE m.finding_id = cf.finding_id AND m.repository_id = cf.repository_id AND m.baseline_sha = ?
      ORDER BY m.created_at DESC, m.id DESC LIMIT 1
    ) AS migration_id
    FROM workspace_campaign_findings cf
    LEFT JOIN findings f ON f.id = cf.finding_id
    WHERE cf.workspace_id = ? AND cf.campaign_id = ? AND cf.repository_id = ?
      AND (f.id IS NULL OR (f.repository_id = cf.repository_id AND f.provider = ? AND f.change_id = ?))
    ORDER BY cf.finding_id
  `, [target.baseline_sha, campaign.workspaceId, campaign.id, target.repository_id, campaign.providerId, campaign.changeId]);
  const verifications = verificationAvailable ? await readVerifications(tx, campaign, target) : new Map<string, VerificationRow>();
  return findings.map((finding) => {
    const verification = verifications.get(finding.finding_id);
    const resolved = verification?.classification === 'resolved' && verification.conflicting_finding === 0;
    return {
      id: finding.finding_id,
      migrationId: verification?.migration_id ?? finding.migration_id,
      verificationStatus: resolved ? 'VERIFIED' : verification ? 'UNRESOLVED' : verificationAvailable ? 'PENDING' : 'UNAVAILABLE',
      verificationScanId: verification?.scan_id ?? null,
      verifiedSha: resolved ? verification.merge_sha : null,
    };
  });
}
