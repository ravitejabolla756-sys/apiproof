import { describe, expect, it } from 'vitest';
import { readBoundMigrationProof, describeMigrationProof } from '../apps/web/src/lib/server/migration-proof.js';
import { getMigrationLifecycleState } from '../apps/web/src/lib/server/migration-lifecycle.js';
import { signedUnitProof } from './fixtures/signed-unit-proof.js';

describe('persisted migration proof and PR wording', () => {
  it('describes the exact recorded proof rather than a hardcoded contract/gate count', () => {
    const wrapper = signedUnitProof({ proofLevel: 'EXECUTION_VERIFIED' });
    const body = describeMigrationProof(JSON.stringify(wrapper));
    expect(body).toContain('EXECUTION_VERIFIED');
    expect(body).toContain(wrapper.report.verificationId);
    expect(body).toContain(wrapper.evidence.verificationReportDigest);
    for (const stage of wrapper.report.steps) expect(body).toContain(`**${stage.stage}**: PASSED (exit 0)`);
    expect(body).not.toContain('CONTRACT_VERIFIED');
    expect(body).not.toContain('4/4');
    expect(getMigrationLifecycleState({ status: 'verified', verificationReport: JSON.stringify(wrapper) })).toBe('Verification Passed');
  });
  it.each(['missing stage', 'failed stage', 'changed report', 'changed snapshot completeness', 'changed baseline', 'changed digest'])('rejects %s without allowing verified UI/proposal wording', (kind) => {
    const wrapper = signedUnitProof();
    if (kind === 'missing stage') wrapper.report.steps.pop();
    if (kind === 'failed stage') wrapper.report.steps[3]!.exitCode = 1;
    if (kind === 'changed report') wrapper.report.warnings.push('tampered');
    if (kind === 'changed snapshot completeness') Reflect.set(wrapper.snapshotEvidence, 'completeness', 'INCOMPLETE');
    if (kind === 'changed baseline') wrapper.baselineSha = 'e'.repeat(40);
    if (kind === 'changed digest') wrapper.patchDigest = 'f'.repeat(64);
    const raw = JSON.stringify(wrapper);
    expect(() => readBoundMigrationProof(raw)).toThrow(/GITHUB_EVIDENCE/);
    expect(() => describeMigrationProof(raw)).toThrow(/GITHUB_EVIDENCE/);
    expect(getMigrationLifecycleState({ status: 'verified', verificationReport: raw })).toBe('Verification Pending');
  });
});
