import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEditorDiagnosticInputs, parseEditorScanReport, type EditorFinding } from '../apps/vscode-extension/src/report.js';

const finding: EditorFinding = {
  providerId: 'stripe',
  changeId: 'stripe-example-change',
  changeTitle: 'Removed parameter',
  status: 'AFFECTED',
  severity: 'high',
  packageName: 'stripe',
  declaredVersion: '^17.0.0',
  resolvedVersion: null,
  officialSourceUrl: 'https://docs.example.invalid/change',
  exactFile: 'src/client.ts',
  exactLine: 8,
  matchedUsages: [{ location: { file: 'src/client.ts', line: 8, column: 4 } }],
  reasonCodes: ['REMOVED_PARAMETER'],
  recommendedNextAction: 'MANUAL_REVIEW',
};

describe('VS Code compatibility report mapping', () => {
  it('maps in-workspace evidence into bounded editor diagnostics', () => {
    const root = path.resolve('fixture-workspace');
    const diagnostics = createEditorDiagnosticInputs(root, [finding]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      filePath: path.join(root, 'src', 'client.ts'),
      line: 8,
      column: 4,
      message: 'Removed parameter: AFFECTED · stripe@^17.0.0 · MANUAL_REVIEW · REMOVED_PARAMETER',
    });
  });

  it('rejects paths outside the selected workspace and malformed scan reports', () => {
    const outside = { ...finding, exactFile: '../private.ts' };
    expect(createEditorDiagnosticInputs(path.resolve('fixture-workspace'), [outside])).toHaveLength(0);
    expect(() => parseEditorScanReport('{"status":"VERIFIED"}')).toThrow('Scanner returned an invalid status.');
  });

  it('uses the first concrete usage location when exact location metadata is absent', () => {
    const fallback = { ...finding, exactFile: null, exactLine: null };
    expect(createEditorDiagnosticInputs(path.resolve('fixture-workspace'), [fallback])[0]).toMatchObject({ line: 8, column: 4 });
  });
});
