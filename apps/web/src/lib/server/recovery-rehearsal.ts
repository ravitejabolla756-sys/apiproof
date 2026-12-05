export type RecoveryStep = 'backup' | 'restore' | 'rollback' | 'health' | 'tenant-isolation' | 'worker-recovery';

export interface RecoveryRehearsalPlan {
  environment: 'disposable';
  sourceDatabase: string;
  targetDatabase: string;
  steps: readonly RecoveryStep[];
  productionMutationAllowed: false;
}

export interface RecoveryEvidence {
  completed: readonly RecoveryStep[];
  healthcheckPassed: boolean;
  tenantIsolationPassed: boolean;
  restoredRecordCount: number;
}

export function buildRecoveryRehearsalPlan(input: { sourceDatabase: string; targetDatabase: string }): RecoveryRehearsalPlan {
  if (!input.sourceDatabase || !input.targetDatabase || input.sourceDatabase === input.targetDatabase) throw new Error('RECOVERY_TARGET_INVALID');
  return { environment: 'disposable', sourceDatabase: input.sourceDatabase, targetDatabase: input.targetDatabase, steps: ['backup', 'restore', 'rollback', 'health', 'tenant-isolation', 'worker-recovery'], productionMutationAllowed: false };
}

export function evaluateRecoveryEvidence(plan: RecoveryRehearsalPlan, evidence: RecoveryEvidence): 'PASSED' | 'INCOMPLETE' {
  if (plan.environment !== 'disposable' || plan.productionMutationAllowed) return 'INCOMPLETE';
  const completed = new Set(evidence.completed);
  const allSteps = plan.steps.every((step) => completed.has(step));
  return allSteps && evidence.healthcheckPassed && evidence.tenantIsolationPassed && evidence.restoredRecordCount >= 0 ? 'PASSED' : 'INCOMPLETE';
}
