export type IntegrationSurface = 'dashboard' | 'cli' | 'mcp' | 'vscode' | 'api' | 'private-runner' | 'export';

export interface IntegrationEvidence {
  surface: IntegrationSurface;
  contractVerified: boolean;
  tenantScoped: boolean;
  liveWriteEnabled: boolean;
}

export interface IntegrationReadiness {
  status: 'READY' | 'INCOMPLETE';
  missing: readonly IntegrationSurface[];
  unsafeWrites: readonly IntegrationSurface[];
}

export function evaluatePhase6Integration(evidence: readonly IntegrationEvidence[]): IntegrationReadiness {
  const required: readonly IntegrationSurface[] = ['dashboard', 'cli', 'mcp', 'vscode', 'api', 'private-runner', 'export'];
  const bySurface = new Map(evidence.map((item) => [item.surface, item]));
  const missing = required.filter((surface) => {
    const item = bySurface.get(surface);
    return !item || !item.contractVerified || !item.tenantScoped;
  });
  const unsafeWrites = evidence.filter((item) => item.liveWriteEnabled).map((item) => item.surface);
  return { status: missing.length === 0 && unsafeWrites.length === 0 ? 'READY' : 'INCOMPLETE', missing, unsafeWrites };
}
