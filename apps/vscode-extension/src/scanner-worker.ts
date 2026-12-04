import { AnalysisError } from '@apiproof/shared';
import { scanLocalCompatibility } from '@apiproof/cli/local-compatibility';
import type { EditorFinding, EditorScanReport } from './report.js';

const MAX_OUTPUT_BYTES = 512 * 1024;
const MAX_FINDINGS = 200;
const MAX_LIMITATIONS = 100;
const bounded = (value: string, length = 512) => value.slice(0, length);

function errorReport(error: unknown): EditorScanReport {
  return {
    status: 'SCAN_FAILED',
    source: error instanceof AnalysisError
      ? { error: { code: bounded(error.code, 100), message: bounded(error.message, 512) } }
      : { error: { code: 'ANALYSIS_FAILED', message: 'Local compatibility analysis failed safely.' } },
  };
}

function serializeReport(report: EditorScanReport): string {
  const json = JSON.stringify(report);
  if (Buffer.byteLength(json, 'utf8') <= MAX_OUTPUT_BYTES) return json;
  const limitations = [...(report.source.limitations ?? []).slice(0, 19), 'EDITOR_REPORT_SIZE_LIMIT_REACHED'];
  const compact: EditorScanReport = {
    status: report.status === 'COMPATIBILITY_SCAN_COMPLETED' ? 'COMPATIBILITY_SCAN_INCOMPLETE' : report.status,
    source: {
      ...(report.source.commitSha ? { commitSha: report.source.commitSha } : {}),
      limitationCount: (report.source.limitationCount ?? 0) + 1,
      limitations: limitations.map((item) => bounded(item, 256)),
    },
    ...(report.analysis ? { analysis: {
      compatibilityResults: report.analysis.compatibilityResults.slice(0, 50).map((finding) => ({
        providerId: finding.providerId,
        changeId: finding.changeId,
        changeTitle: bounded(finding.changeTitle, 200),
        status: finding.status,
        packageName: finding.packageName ? bounded(finding.packageName, 160) : null,
        declaredVersion: finding.declaredVersion ? bounded(finding.declaredVersion, 128) : null,
        resolvedVersion: finding.resolvedVersion ? bounded(finding.resolvedVersion, 128) : null,
        officialSourceUrl: bounded(finding.officialSourceUrl, 500),
        exactFile: finding.exactFile ? bounded(finding.exactFile, 256) : null,
        exactLine: finding.exactLine,
        matchedUsages: [],
        reasonCodes: finding.reasonCodes.slice(0, 5).map((code) => bounded(code, 100)),
        recommendedNextAction: bounded(finding.recommendedNextAction, 100),
      })),
      metrics: report.analysis.metrics,
    } } : {}),
  };
  return JSON.stringify(compact);
}

async function main(): Promise<void> {
  const repositoryPath = process.argv[2];
  if (!repositoryPath) {
    process.stdout.write(`${JSON.stringify(errorReport(new AnalysisError('INVALID_REPOSITORY', 'A workspace path is required.')))}\n`);
    return;
  }
  try {
    const result = await scanLocalCompatibility(repositoryPath, 'vscode');
    const allFindings = result.analysis.compatibilityResults.filter((item) => item.status !== 'NOT_AFFECTED');
    const findings: EditorFinding[] = allFindings
      .slice(0, MAX_FINDINGS)
      .map((item) => ({
        providerId: bounded(item.providerId, 100),
        changeId: bounded(item.changeId, 160),
        changeTitle: bounded(item.changeTitle, 300),
        status: item.status as EditorFinding['status'],
        ...(item.severity ? { severity: item.severity } : {}),
        packageName: item.packageName ? bounded(item.packageName, 256) : null,
        declaredVersion: item.declaredVersion ? bounded(item.declaredVersion) : null,
        resolvedVersion: item.resolvedVersion ? bounded(item.resolvedVersion) : null,
        officialSourceUrl: bounded(item.officialSourceUrl, 500),
        exactFile: item.exactFile ? bounded(item.exactFile, 512) : null,
        exactLine: item.exactLine,
        matchedUsages: item.matchedUsages.slice(0, 20).map((usage) => ({ location: {
          file: bounded(usage.location.file, 512), line: usage.location.line, column: usage.location.column,
          ...(usage.location.symbol ? { symbol: bounded(usage.location.symbol, 128) } : {}),
        } })),
        reasonCodes: item.reasonCodes.slice(0, 20).map((code) => bounded(code, 128)),
        recommendedNextAction: item.recommendedNextAction,
      }));
    const findingLimitReached = allFindings.length > MAX_FINDINGS;
    const limitations = [
      ...result.source.limitations.slice(0, MAX_LIMITATIONS - Number(findingLimitReached)).map((item) => bounded(item, 512)),
      ...(findingLimitReached ? [`EDITOR_FINDING_LIMIT_REACHED:${allFindings.length - MAX_FINDINGS} omitted`] : []),
    ];
    const report: EditorScanReport = {
      status: findingLimitReached && result.status === 'COMPATIBILITY_SCAN_COMPLETED' ? 'COMPATIBILITY_SCAN_INCOMPLETE' : result.status,
      source: {
        commitSha: result.source.commitSha,
        limitationCount: result.source.limitations.length + Number(findingLimitReached),
        limitations,
      },
      analysis: {
        compatibilityResults: findings,
        metrics: { findings: result.analysis.metrics.findings, analyzedFiles: result.analysis.metrics.analyzedFiles },
        analysisComplete: result.analysis.analysisComplete,
        ...(result.analysis.policyEvaluation ? { policyEvaluation: result.analysis.policyEvaluation } : {}),
      },
    };
    process.stdout.write(`${serializeReport(report)}\n`);
  } catch (error) {
    process.stdout.write(`${serializeReport(errorReport(error))}\n`);
  }
}

void main();
