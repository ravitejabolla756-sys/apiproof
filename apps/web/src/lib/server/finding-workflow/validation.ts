import { validateSafeId } from '../validation.js';
import { FindingWorkflowError } from './types.js';
import type { FindingWorkflowChange } from './types.js';

const VERSION = /^[a-f0-9]{64}$/;
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const MAX_REASON_LENGTH = 1_000;

function containsControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if ((code >= 0 && code <= 8) || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127) return true;
  }
  return false;
}

function invalid(): never {
  throw new FindingWorkflowError('FINDING_WORKFLOW_INVALID_INPUT');
}

function onlyKeys(input: Record<string, unknown>, actionKeys: readonly string[]): void {
  const keys = ['action', 'expectedVersion', 'reason', ...actionKeys];
  if (Object.keys(input).some((key) => !keys.includes(key))) invalid();
}

function parseExpiry(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !UTC_TIMESTAMP.test(value)) invalid();
  const time = Date.parse(value);
  if (!Number.isFinite(time)) invalid();
  const normalized = new Date(time).toISOString();
  const expected = value.length === 20 ? value.replace(/Z$/, '.000Z') : value;
  if (expected !== normalized) invalid();
  return normalized;
}

export function parseFindingWorkflowChange(value: unknown): FindingWorkflowChange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const input = value as Record<string, unknown>;
  if (typeof input.reason !== 'string' || input.reason.length > MAX_REASON_LENGTH
      || containsControlCharacter(input.reason) || !input.reason.trim()) invalid();
  if (typeof input.expectedVersion !== 'string' || !VERSION.test(input.expectedVersion)) invalid();
  const { action, expectedVersion } = input;
  const reason = input.reason.trim();
  const base = { expectedVersion, reason };

  switch (action) {
    case 'assign':
      onlyKeys(input, ['assigneeUserId']);
      if (input.assigneeUserId === null) return { ...base, action, assigneeUserId: null };
      if (typeof input.assigneeUserId !== 'string' || !validateSafeId(input.assigneeUserId).valid) invalid();
      return { ...base, action, assigneeUserId: input.assigneeUserId };
    case 'transition':
      onlyKeys(input, ['toState']);
      if (input.toState !== 'acknowledged' && input.toState !== 'remediating' && input.toState !== 'reopened') invalid();
      return { ...base, action, toState: input.toState };
    case 'comment':
      onlyKeys(input, []);
      return { ...base, action };
    case 'suppress': {
      onlyKeys(input, ['kind', 'expiresAt']);
      const { kind } = input;
      if (kind !== 'false_positive' && kind !== 'risk_accepted' && kind !== 'snoozed') invalid();
      const expiresAt = parseExpiry(input.expiresAt);
      if (reason.length < 10 || (kind === 'snoozed' && !expiresAt)) invalid();
      return { ...base, action, kind, expiresAt };
    }
    case 'clear_suppression':
      onlyKeys(input, []);
      if (reason.length < 10) invalid();
      return { ...base, action };
    default:
      return invalid();
  }
}
