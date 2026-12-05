export type WorkspaceRole =
  | 'owner'
  | 'admin'
  | 'engineering_manager'
  | 'developer'
  | 'security_reviewer'
  | 'billing_admin'
  | 'auditor'
  | 'member';

export const WORKSPACE_CAPABILITIES = [
  'workspace:read',
  'workspace:manage_members',
  'workspace:manage_settings',
  'workspace:delete',
  'repository:read',
  'repository:write',
  'integration:manage',
  'provider_rules:review',
  'provider:configure',
  'compatibility:manage',
  'finding:assign',
  'finding:suppress',
  'migration:campaign',
  'migration:approve',
  'verification:execute',
  'github:publish',
  'api_credentials:manage',
  'data:export',
  'billing:manage',
  'audit:read',
] as const;

export type WorkspaceCapability = typeof WORKSPACE_CAPABILITIES[number];

export function isWorkspaceRole(value: unknown): value is WorkspaceRole {
  return value === 'owner'
    || value === 'admin'
    || value === 'engineering_manager'
    || value === 'developer'
    || value === 'security_reviewer'
    || value === 'billing_admin'
    || value === 'auditor'
    || value === 'member';
}
const ROLE_CAPABILITIES: Readonly<Record<WorkspaceRole, ReadonlySet<WorkspaceCapability>>> = {
  owner: new Set(WORKSPACE_CAPABILITIES),
  admin: new Set([
    'workspace:read',
    'workspace:manage_members',
    'workspace:manage_settings',
    'repository:read',
    'repository:write',
    'integration:manage',
    'provider_rules:review',
    'provider:configure',
    'compatibility:manage',
    'finding:assign',
    'finding:suppress',
    'migration:campaign',
    'migration:approve',
    'verification:execute',
    'github:publish',
    'api_credentials:manage',
    'data:export',
    'audit:read',
  ]),
  engineering_manager: new Set([
    'workspace:read', 'repository:read', 'repository:write', 'integration:manage',
    'provider_rules:review', 'provider:configure', 'compatibility:manage',
    'finding:assign', 'finding:suppress', 'migration:campaign', 'migration:approve',
    'verification:execute', 'github:publish', 'audit:read',
  ]),
  developer: new Set([
    'workspace:read', 'repository:read', 'repository:write', 'integration:manage',
    'migration:campaign', 'verification:execute',
  ]),
  security_reviewer: new Set([
    'workspace:read', 'repository:read', 'provider_rules:review', 'compatibility:manage',
    'finding:assign', 'finding:suppress', 'verification:execute', 'audit:read',
  ]),
  billing_admin: new Set(['workspace:read', 'billing:manage', 'audit:read']),
  auditor: new Set(['workspace:read', 'repository:read', 'audit:read', 'data:export']),
  member: new Set(['workspace:read', 'repository:read', 'repository:write', 'integration:manage', 'audit:read']),
};

export function normalizeWorkspaceRole(value: string): WorkspaceRole {
  if (isWorkspaceRole(value)) return value;
  throw new Error('WORKSPACE_ROLE_INVALID');
}

export function workspaceRoleCan(role: WorkspaceRole | string, capability: WorkspaceCapability): boolean {
  return ROLE_CAPABILITIES[role as WorkspaceRole]?.has(capability) ?? false;
}

export function assertWorkspaceCapability(role: WorkspaceRole | string, capability: WorkspaceCapability): void {
  if (!workspaceRoleCan(role, capability)) throw new Error('WORKSPACE_CAPABILITY_DENIED');
}

/** Only owners may grant elevated administrative or financial authority. */
export function workspaceRoleCanAssign(actorRole: WorkspaceRole | string, targetRole: WorkspaceRole): boolean {
  if (actorRole === 'owner') return true;
  if (actorRole !== 'admin') return false;
  return targetRole === 'developer' || targetRole === 'member' || targetRole === 'auditor';
}

