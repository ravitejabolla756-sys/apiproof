import path from 'node:path';

export interface EditorFinding {
  providerId: string;
  changeId: string;
  changeTitle: string;
  status: 'AFFECTED' | 'NEEDS_REVIEW';
  severity?: 'low' | 'medium' | 'high' | 'critical';
  packageName: string | null;
  declaredVersion: string | null;
  resolvedVersion: string | null;
  officialSourceUrl: string;
  exactFile: string | null;
  exactLine: number | null;
  matchedUsages: Array<{ location: { file: string; line: number; column: number; symbol?: string } }>;
  reasonCodes: string[];
  recommendedNextAction: string;
}

export interface EditorScanReport {
  status: 'COMPATIBILITY_SCAN_COMPLETED' | 'COMPATIBILITY_SCAN_INCOMPLETE' | 'SCAN_FAILED';
  source: { commitSha?: string; limitationCount?: number; limitations?: string[]; error?: { code: string; message: string } };
  analysis?: {
    compatibilityResults: EditorFinding[];
    metrics: { findings: number; analyzedFiles: number };
    analysisComplete?: boolean;
    policyEvaluation?: { status: 'PASS' | 'FAIL'; blockingReasons: string[]; blockingFindings: number; reviewRequired: number; missingProviders: string[] };
  };
}

export interface EditorDiagnosticInput {
  filePath: string;
  line: number;
  column: number;
  finding: EditorFinding;
  message: string;
}

/** Maps only evidence paths contained by the selected workspace to editor diagnostics. */
export function createEditorDiagnosticInputs(workspaceRoot: string, findings: readonly EditorFinding[]): EditorDiagnosticInput[] {
  const root = path.resolve(workspaceRoot);
  const diagnostics: EditorDiagnosticInput[] = [];
  for (const finding of findings) {
    const matchingUsage = finding.matchedUsages.find((usage) =>
      (!finding.exactFile || usage.location.file === finding.exactFile)
      && (!finding.exactLine || usage.location.line === finding.exactLine));
    const location = finding.exactFile && finding.exactLine
      ? { file: finding.exactFile, line: finding.exactLine, column: matchingUsage?.location.column ?? 1 }
      : finding.matchedUsages[0]?.location;
    if (!location || !Number.isInteger(location.line) || location.line < 1) continue;
    const filePath = path.resolve(root, location.file);
    const relative = path.relative(root, filePath);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
    const version = finding.resolvedVersion ?? finding.declaredVersion;
    const packageEvidence = finding.packageName ? `${finding.packageName}${version ? `@${version}` : ''}` : undefined;
    const details = [finding.status, packageEvidence, finding.recommendedNextAction, ...finding.reasonCodes].filter(Boolean);
    diagnostics.push({
      filePath,
      line: location.line,
      column: 'column' in location && Number.isInteger(location.column) && location.column > 0 ? location.column : 1,
      finding,
      message: `${finding.changeTitle}: ${details.join(' · ')}`.slice(0, 1200),
    });
  }
  return diagnostics.sort((left, right) => left.filePath.localeCompare(right.filePath, 'en') || left.line - right.line || left.finding.changeId.localeCompare(right.finding.changeId, 'en'));
}

export function parseEditorScanReport(raw: string): EditorScanReport {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Scanner returned an invalid report.');
  const report = parsed as Partial<EditorScanReport>;
  if (!['COMPATIBILITY_SCAN_COMPLETED', 'COMPATIBILITY_SCAN_INCOMPLETE', 'SCAN_FAILED'].includes(report.status ?? '')) {
    throw new Error('Scanner returned an invalid status.');
  }
  if (!report.source || typeof report.source !== 'object') throw new Error('Scanner returned an invalid source identity.');
  if (report.status !== 'SCAN_FAILED' && (!report.analysis || !Array.isArray(report.analysis.compatibilityResults))) {
    throw new Error('Scanner returned an invalid analysis report.');
  }
  const evaluation = report.analysis?.policyEvaluation;
  if (evaluation && (!['PASS', 'FAIL'].includes(evaluation.status) || !Array.isArray(evaluation.blockingReasons) || !Array.isArray(evaluation.missingProviders)
    || !Number.isInteger(evaluation.blockingFindings) || !Number.isInteger(evaluation.reviewRequired))) throw new Error('Scanner returned an invalid repository policy result.');
  return report as EditorScanReport;
}
