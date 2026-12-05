import { workspaceRoleCan, type WorkspaceRole } from './workspace-policy.js';

export type ExternalProcessingMode = 'disabled' | 'approved';
export type DisconnectDisposition = 'retain_evidence';

export interface DataGovernancePolicy {
  privateScanning: boolean;
  externalProcessing: ExternalProcessingMode;
  approvedExternalProviders: readonly string[];
  sourceRetentionDays: number | null;
  evidenceRetentionDays: number | null;
  disconnectDisposition: DisconnectDisposition;
}

export const DEFAULT_DATA_GOVERNANCE_POLICY: DataGovernancePolicy = Object.freeze({
  privateScanning: true,
  externalProcessing: 'disabled',
  approvedExternalProviders: [],
  sourceRetentionDays: null,
  evidenceRetentionDays: null,
  disconnectDisposition: 'retain_evidence',
});

const SENSITIVE_KEY = /(password|token|secret|cookie|authorization|api[_-]?key|private[_-]?key|source|snippet|content)/i;
const MAX_REDACTION_DEPTH = 4;
const MAX_REDACTION_ITEMS = 64;
const MAX_REDACTION_STRING = 512;

function validRetentionDays(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 3_650);
}

function validProviderId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value);
}

export function parseDataGovernancePolicy(value: unknown): DataGovernancePolicy {
  if (value === undefined || value === null) return DEFAULT_DATA_GOVERNANCE_POLICY;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('DATA_GOVERNANCE_POLICY_INVALID');
  const raw = value as Record<string, unknown>;
  const providers = raw.approvedExternalProviders;
  if (typeof raw.privateScanning !== 'boolean' || (raw.externalProcessing !== 'disabled' && raw.externalProcessing !== 'approved')
    || !Array.isArray(providers) || providers.length > 32 || !providers.every(validProviderId)
    || !validRetentionDays(raw.sourceRetentionDays) || !validRetentionDays(raw.evidenceRetentionDays)
    || raw.disconnectDisposition !== 'retain_evidence') throw new Error('DATA_GOVERNANCE_POLICY_INVALID');
  return {
    privateScanning: raw.privateScanning,
    externalProcessing: raw.externalProcessing,
    approvedExternalProviders: [...providers],
    sourceRetentionDays: raw.sourceRetentionDays,
    evidenceRetentionDays: raw.evidenceRetentionDays,
    disconnectDisposition: 'retain_evidence',
  };
}

export function canProcessSourceExternally(policy: DataGovernancePolicy, providerId: string): boolean {
  return policy.privateScanning === false
    && policy.externalProcessing === 'approved'
    && policy.approvedExternalProviders.includes(providerId);
}

export function authorizeDataExport(input: {
  actorUserId: string;
  subjectUserId: string;
  actorRole: WorkspaceRole | string;
  requestedWorkspaceId: string;
  subjectWorkspaceId: string;
}): boolean {
  if (!input.requestedWorkspaceId || input.requestedWorkspaceId !== input.subjectWorkspaceId) return false;
  if (input.actorUserId === input.subjectUserId) return true;
  return workspaceRoleCan(input.actorRole, 'data:export');
}

export function buildRepositoryDisconnectPlan(input: {
  workspaceId: string;
  repositoryId: string;
  policy?: DataGovernancePolicy;
}): {
  workspaceId: string;
  repositoryId: string;
  lifecycle: 'disconnected';
  cancelQueuedOperations: true;
  revokeIntegration: true;
  sourceDisposition: 'retain_until_policy_expiry';
  evidenceDisposition: 'retain';
} {
  if (!input.workspaceId || !input.repositoryId) throw new Error('DATA_GOVERNANCE_SCOPE_REQUIRED');
  parseDataGovernancePolicy(input.policy ?? DEFAULT_DATA_GOVERNANCE_POLICY);
  return {
    workspaceId: input.workspaceId,
    repositoryId: input.repositoryId,
    lifecycle: 'disconnected',
    cancelQueuedOperations: true,
    revokeIntegration: true,
    sourceDisposition: 'retain_until_policy_expiry',
    evidenceDisposition: 'retain',
  };
}

export function redactGovernanceValue(value: unknown, depth = 0): unknown {
  if (depth >= MAX_REDACTION_DEPTH) return '[TRUNCATED]';
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : '[REDACTED]';
  if (typeof value === 'string') return value.length > MAX_REDACTION_STRING ? `${value.slice(0, MAX_REDACTION_STRING)}[TRUNCATED]` : value;
  if (Array.isArray(value)) return value.slice(0, MAX_REDACTION_ITEMS).map((item) => redactGovernanceValue(item, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, MAX_REDACTION_ITEMS).map(([key, item]) => [
      key,
      SENSITIVE_KEY.test(key) ? '[REDACTED]' : redactGovernanceValue(item, depth + 1),
    ]));
  }
  return '[REDACTED]';
}

export function evaluateRetention(input: {
  ageDays: number;
  retentionDays: number | null;
  legalHold: boolean;
}): 'retain_legal_hold' | 'retain_policy' | 'eligible_for_owner_review' {
  if (!Number.isFinite(input.ageDays) || input.ageDays < 0 || !validRetentionDays(input.retentionDays)) throw new Error('DATA_RETENTION_INPUT_INVALID');
  if (input.legalHold) return 'retain_legal_hold';
  if (input.retentionDays === null || input.ageDays < input.retentionDays) return 'retain_policy';
  return 'eligible_for_owner_review';
}
