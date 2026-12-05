import { validateSafeId } from '../validation.js';

export const CAMPAIGN_REPOSITORY_LIMIT = 20;
export const CAMPAIGN_FINDING_LIMIT = 50;
export const CAMPAIGN_PAGE_SIZE = 20;
export const CAMPAIGN_RETRY_LIMIT = 10;

export type CampaignStatus = 'DRAFT' | 'ACTIVE' | 'IN_PROGRESS' | 'PARTIALLY_RESOLVED' | 'BLOCKED' | 'COMPLETED' | 'CANCELED';
export type CampaignVerificationStatus = 'UNAVAILABLE' | 'PENDING' | 'UNRESOLVED' | 'VERIFIED';
export type CampaignRepositoryStatus = 'AFFECTED' | 'PLAN_AVAILABLE' | 'BLOCKED' | 'VERIFIED_RESOLVED';
export type CampaignSeverity = 'low' | 'medium' | 'high' | 'critical';

export interface CampaignRepositorySelection {
  repositoryId: string;
  scanId: string;
  sha: string;
}

export interface CampaignCreation {
  providerId: string;
  changeId: string;
  repositories: CampaignRepositorySelection[];
  ownerUserId?: string;
}

export type CampaignTransition =
  | { action: 'start' | 'refresh' | 'retry' | 'complete' | 'cancel'; expectedVersion: number }
  | { action: 'assign_owner'; expectedVersion: number; ownerUserId: string };

export interface CampaignSummary {
  id: string;
  workspaceId: string;
  providerId: string;
  changeId: string;
  title: string;
  sourceUrl: string;
  sourceType: string;
  reviewedAt: string;
  reviewStatus: 'reviewed' | 'verified';
  severity: CampaignSeverity;
  deadline: string | null;
  ownerUserId: string | null;
  status: CampaignStatus;
  version: number;
  retryCount: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CampaignFinding {
  id: string;
  migrationId: string | null;
  verificationStatus: CampaignVerificationStatus;
  verificationScanId: string | null;
  verifiedSha: string | null;
}

export interface CampaignRepository {
  repositoryId: string;
  fullName: string;
  scanId: string;
  baselineSha: string;
  severity: CampaignSeverity;
  deadline: string | null;
  migrationEligible: boolean;
  status: CampaignRepositoryStatus;
  verificationStatus: CampaignVerificationStatus;
  findings: CampaignFinding[];
}

export interface CampaignDetail extends CampaignSummary {
  repositories: CampaignRepository[];
  progress: {
    repositoryCount: number;
    unavailableRepositoryCount: number;
    verifiedRepositoryCount: number;
    blockedRepositoryCount: number;
    plannedRepositoryCount: number;
  };
}

export class CampaignError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'CampaignError';
  }
}

function invalid(message: string): never {
  throw new CampaignError(400, 'CAMPAIGN_INVALID_REQUEST', message);
}

function exactObject(raw: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some((key) => !fields.includes(key))) {
    invalid('Request contains invalid fields.');
  }
  return raw as Record<string, unknown>;
}

export function campaignId(value: unknown, field: string): string {
  const validation = validateSafeId(value, field);
  if (!validation.valid || !validation.data) invalid(validation.error ?? 'Invalid ID.');
  return validation.data;
}

export function campaignIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(value)) invalid('A valid Idempotency-Key header is required.');
  return value;
}

export function isCampaignSha(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}

export function parseCampaignCreation(raw: unknown): CampaignCreation {
  const body = exactObject(raw, ['providerId', 'changeId', 'repositories', 'ownerUserId']);
  if (typeof body.providerId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(body.providerId)) invalid('Invalid providerId.');
  if (typeof body.changeId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(body.changeId)) invalid('Invalid changeId.');
  if (!Array.isArray(body.repositories) || body.repositories.length < 1 || body.repositories.length > CAMPAIGN_REPOSITORY_LIMIT) {
    invalid(`Select 1 to ${CAMPAIGN_REPOSITORY_LIMIT} repositories.`);
  }
  const repositories = body.repositories.map((rawTarget) => {
    const target = exactObject(rawTarget, ['repositoryId', 'scanId', 'sha']);
    if (!isCampaignSha(target.sha)) invalid('Each repository requires an exact lowercase commit SHA.');
    return { repositoryId: campaignId(target.repositoryId, 'repositoryId'), scanId: campaignId(target.scanId, 'scanId'), sha: target.sha };
  }).sort((a, b) => a.repositoryId < b.repositoryId ? -1 : a.repositoryId > b.repositoryId ? 1 : 0);
  if (new Set(repositories.map((target) => target.repositoryId)).size !== repositories.length) invalid('Repository IDs must be unique.');
  return {
    providerId: body.providerId,
    changeId: body.changeId,
    repositories,
    ...(body.ownerUserId !== undefined ? { ownerUserId: campaignId(body.ownerUserId, 'ownerUserId') } : {}),
  };
}

export function parseCampaignTransition(raw: unknown): CampaignTransition {
  const body = exactObject(raw, ['action', 'expectedVersion', 'ownerUserId']);
  const version = body.expectedVersion;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) invalid('A positive expectedVersion is required.');
  if (body.action === 'assign_owner') return { action: body.action, expectedVersion: version, ownerUserId: campaignId(body.ownerUserId, 'ownerUserId') };
  if (body.ownerUserId !== undefined) invalid('ownerUserId is only allowed when assigning an owner.');
  switch (body.action) {
    case 'start':
    case 'refresh':
    case 'retry':
    case 'complete':
    case 'cancel':
      return { action: body.action, expectedVersion: version };
    default:
      return invalid('Invalid campaign action.');
  }
}
