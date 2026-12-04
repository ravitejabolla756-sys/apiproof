import { TOOL_VERSION } from '@apiproof/shared';
import { AnalysisError } from '@apiproof/shared';
import type { scanLocalCompatibility } from './local-compatibility.js';

export type CompatibilityExportFormat = 'json' | 'markdown' | 'sarif' | 'csv';
type ScanReport = Awaited<ReturnType<typeof scanLocalCompatibility>>;

const clean = (value: string) => value.replace(/[\p{Cc}\p{Cf}]/gu, ' ');
const markdown = (value: string) => clean(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/`/g, '\\`').replace(/\r?\n/g, ' ');
const csv = (value: unknown) => {
  let text = clean(typeof value === 'string' ? value : JSON.stringify(value ?? ''));
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};
const levelFor = (severity?: string): 'error' | 'warning' | 'note' => severity === 'critical' || severity === 'high' ? 'error' : severity === 'low' ? 'note' : 'warning';
const artifactUri = (file: string) => clean(file).replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');

function reportData(report: ScanReport) {
  return {
    schemaVersion: 1,
    source: {
      commitSha: report.source.commitSha,
      complete: report.source.complete && report.analysis.analysisComplete,
      discoveredFiles: report.source.discoveredFiles,
      analyzedInputFiles: report.source.analyzedInputFiles,
      safeExcludedPaths: report.source.safeExcludedPaths,
      limitations: report.source.limitations,
    },
    analysis: {
      complete: report.analysis.analysisComplete,
      languages: report.analysis.languages,
      metrics: report.analysis.metrics,
      ...(report.analysis.policyEvaluation ? { policy: report.analysis.policyEvaluation } : {}),
      compatibilityResults: report.analysis.compatibilityResults,
    },
    privacy: report.analysis.privacy,
  };
}

function toMarkdown(report: ScanReport): string {
  const data = reportData(report);
  const rows = report.analysis.compatibilityResults.map((finding) => `| ${markdown(finding.providerName)} | ${markdown(finding.changeId)} | ${finding.status} | ${finding.severity ?? 'unknown'} | ${markdown(finding.exactFile ?? '')}${finding.exactLine ? `:${finding.exactLine}` : ''} | ${markdown(finding.reasonCodes.join(', '))} |`);
  const policy = report.analysis.policyEvaluation ? `\nPolicy: **${report.analysis.policyEvaluation.status}** (${report.analysis.policyEvaluation.blockingReasons.join(', ') || 'no blockers'}).` : '';
  return [
    '# APIProof compatibility report',
    '',
    `- Commit: \`${data.source.commitSha}\``,
    `- Analysis complete: **${data.analysis.complete ? 'yes' : 'no'}**`,
    `- Files analyzed: ${data.source.analyzedInputFiles}; discovered: ${data.source.discoveredFiles}`,
    `- Findings: ${report.analysis.compatibilityResults.filter((item) => item.status === 'AFFECTED').length}`,
    policy,
    '',
    '| Provider | Change | Status | Severity | Location | Evidence codes |',
    '| --- | --- | --- | --- | --- | --- |',
    ...(rows.length ? rows : ['| — | — | No compatibility results | — | — | — |']),
    '',
    ...(data.source.limitations.length ? ['## Analysis limitations', '', ...data.source.limitations.map((item) => `- ${markdown(item)}`), ''] : []),
    'Static analysis evidence only. Findings require human review and do not authorize migrations or writes.',
  ].join('\n');
}

function toSarif(report: ScanReport): string {
  const findings = report.analysis.compatibilityResults.filter((item) => item.status !== 'NOT_AFFECTED');
  const rules = [...new Map(findings.map((finding) => [finding.changeId, {
    id: finding.changeId,
    name: finding.providerId,
    shortDescription: { text: clean(finding.changeTitle) },
    helpUri: finding.officialSourceUrl,
    defaultConfiguration: { level: levelFor(finding.severity) },
    properties: { tags: ['compatibility', finding.status.toLowerCase()] },
  }])).values()];
  const results = findings.map((finding) => {
    const location = finding.evidence[0] ?? (finding.exactFile && finding.exactLine ? { file: finding.exactFile, line: finding.exactLine, column: 1 } : undefined);
    return {
      ruleId: finding.changeId,
      level: levelFor(finding.severity),
      kind: finding.status === 'NEEDS_REVIEW' ? 'review' : 'fail',
      message: { text: `${clean(finding.providerName)}: ${clean(finding.changeTitle)} (${finding.status}). Evidence codes: ${finding.reasonCodes.map(clean).join(', ')}` },
      ...(location ? { locations: [{ physicalLocation: { artifactLocation: { uri: artifactUri(location.file) }, region: { startLine: location.line, startColumn: location.column } } }] } : {}),
      properties: { severity: finding.severity ?? 'unknown', evidenceCoverage: finding.evidenceCoverage, reviewStatus: finding.reviewStatus, confidence: finding.confidence },
    };
  });
  return JSON.stringify({
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'APIProof', semanticVersion: TOOL_VERSION, rules } },
      artifacts: [...new Set(findings.flatMap((finding) => finding.evidence.map((item) => artifactUri(item.file))))].map((uri) => ({ location: { uri } })),
      results,
      properties: { commitSha: report.source.commitSha, analysisComplete: report.analysis.analysisComplete, policy: report.analysis.policyEvaluation ?? null },
    }],
  }, null, 2);
}

function toCsv(report: ScanReport): string {
  const policy = report.analysis.policyEvaluation;
  const columns = ['commitSha', 'analysisComplete', 'policyStatus', 'policyDigest', 'policyBlockingReasons', 'providerId', 'providerName', 'changeId', 'changeTitle', 'status', 'severity', 'confidence', 'evidenceCoverage', 'reviewStatus', 'file', 'line', 'packageName', 'declaredVersion', 'resolvedVersion', 'officialSourceUrl', 'reasonCodes'];
  const metadata = [report.source.commitSha, report.analysis.analysisComplete, policy?.status ?? '', policy?.policyDigest ?? '', policy?.blockingReasons.join('; ') ?? ''];
  const findings = report.analysis.compatibilityResults.length ? report.analysis.compatibilityResults : [undefined];
  const rows = findings.map((finding) => [
    ...metadata,
    finding?.providerId ?? '', finding?.providerName ?? '', finding?.changeId ?? '', finding?.changeTitle ?? '', finding?.status ?? '', finding?.severity ?? '', finding?.confidence ?? '',
    finding?.evidenceCoverage ?? '', finding?.reviewStatus ?? '', finding?.exactFile ?? '', finding?.exactLine ?? '', finding?.packageName ?? '',
    finding?.declaredVersion ?? '', finding?.resolvedVersion ?? '', finding?.officialSourceUrl ?? '', finding?.reasonCodes.join('; ') ?? '',
  ].map(csv).join(','));
  return [columns.join(','), ...rows].join('\r\n') + '\r\n';
}

/** Bounded, source-free exports over the exact same analyzed scan object. */
export function exportCompatibilityScan(report: ScanReport, format: CompatibilityExportFormat): string {
  const output = format === 'json' ? JSON.stringify(reportData(report), null, 2)
    : format === 'markdown' ? toMarkdown(report)
      : format === 'sarif' ? toSarif(report) : toCsv(report);
  if (Buffer.byteLength(output, 'utf8') > 10 * 1024 * 1024) throw new AnalysisError('EXPORT_LIMIT_EXCEEDED', 'Compatibility export exceeds the 10 MiB output limit.');
  return output;
}
