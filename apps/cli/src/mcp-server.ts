import { McpServer } from '@modelcontextprotocol/server';
import { AnalysisError, TOOL_VERSION } from '@apiproof/shared';
import { z } from 'zod';
import { scanLocalCompatibility } from './local-compatibility.js';

const MAX_REPORTED_LIMITATIONS = 100;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_REPORTED_RESULTS = 50;
const MAX_REPORTED_USAGES_PER_RESULT = 10;
const MAX_REPORTED_EVIDENCE_PATHS = 20;
const boundedText = (value: string, maxLength = 256) => value.slice(0, maxLength);

function toToolResult(result: Awaited<ReturnType<typeof scanLocalCompatibility>>) {
  const { analysis, source, status } = result;
  const compatibilityResults = analysis.compatibilityResults.slice(0, MAX_REPORTED_RESULTS).map((item) => ({
    providerId: boundedText(item.providerId, 100),
    changeId: boundedText(item.changeId, 160),
    status: item.status,
    severity: item.severity,
    declaredVersion: item.declaredVersion === null ? null : boundedText(item.declaredVersion),
    resolvedVersion: item.resolvedVersion === null ? null : boundedText(item.resolvedVersion),
    versionConfidence: item.versionConfidence,
    usageAssessment: item.usageAssessment,
    evidenceCoverage: item.evidenceCoverage,
    recommendedNextAction: item.recommendedNextAction,
    migrationAvailable: item.migrationAvailable,
    verificationAvailable: item.verificationAvailable,
    reviewStatus: item.reviewStatus,
    reasonCodes: item.reasonCodes.slice(0, 20).map((code) => boundedText(code, 128)),
    exactFile: item.exactFile === null ? null : boundedText(item.exactFile, 512),
    exactLine: item.exactLine,
    officialSourceUrl: item.officialSourceUrl,
    matchedUsages: item.matchedUsages.slice(0, MAX_REPORTED_USAGES_PER_RESULT).map((usage) => ({
      operation: usage.operation ? boundedText(usage.operation) : undefined,
      location: {
        ...usage.location,
        file: boundedText(usage.location.file, 512),
        symbol: usage.location.symbol ? boundedText(usage.location.symbol, 128) : undefined,
      },
    })),
    omittedUsageCount: Math.max(0, item.matchedUsages.length - MAX_REPORTED_USAGES_PER_RESULT),
  }));
  return {
    status,
    source: {
      commitSha: source.commitSha,
      discoveredFileCount: source.discoveredFiles,
      analyzedInputFileCount: source.analyzedInputFiles,
      safeExcludedPathCount: source.safeExcludedPaths,
      limitationCount: source.limitations.length,
      limitations: source.limitations.slice(0, MAX_REPORTED_LIMITATIONS).map((item) => boundedText(item, 512)),
      omittedLimitationCount: Math.max(0, source.limitations.length - MAX_REPORTED_LIMITATIONS),
    },
    analysis: {
      languages: analysis.languages.map((item) => ({
        language: item.language,
        evidencePaths: item.evidence.slice(0, MAX_REPORTED_EVIDENCE_PATHS).map((itemPath) => boundedText(itemPath, 512)),
        omittedEvidencePathCount: Math.max(0, item.evidence.length - MAX_REPORTED_EVIDENCE_PATHS),
      })),
      providers: analysis.discoveries.slice(0, 50).map((provider) => ({
        providerId: boundedText(provider.providerId, 100),
        packageName: provider.packageName ? boundedText(provider.packageName, 256) : undefined,
        declaredVersion: provider.declaredVersion ? boundedText(provider.declaredVersion) : undefined,
        resolvedVersion: provider.resolvedVersion ? boundedText(provider.resolvedVersion) : undefined,
        versionSource: provider.versionSource,
        versionConfidence: provider.versionConfidence,
        evidencePaths: [...new Set(provider.evidence.map((item) => item.file))].slice(0, MAX_REPORTED_EVIDENCE_PATHS).map((itemPath) => boundedText(itemPath, 512)),
        omittedEvidencePathCount: Math.max(0, new Set(provider.evidence.map((item) => item.file)).size - MAX_REPORTED_EVIDENCE_PATHS),
      })),
      compatibilityResults,
      omittedCompatibilityResultCount: Math.max(0, analysis.compatibilityResults.length - MAX_REPORTED_RESULTS),
      analysisComplete: analysis.analysisComplete,
      ...(analysis.policyEvaluation ? { policyEvaluation: analysis.policyEvaluation } : {}),
      metrics: analysis.metrics,
      privacy: analysis.privacy,
    },
    notices: [
      'Static local analysis only. Repository source is not returned or transmitted.',
      'Compatibility findings are evidence for human review and do not authorize a migration or write.',
    ],
  };
}

function serializeToolResult(result: Awaited<ReturnType<typeof scanLocalCompatibility>>): string {
  const payload = toToolResult(result);
  const serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized, 'utf8') <= MAX_RESPONSE_BYTES) return serialized;

  const compact = {
    status: payload.status,
    source: {
      commitSha: payload.source.commitSha,
      discoveredFileCount: payload.source.discoveredFileCount,
      analyzedInputFileCount: payload.source.analyzedInputFileCount,
      safeExcludedPathCount: payload.source.safeExcludedPathCount,
      limitationCount: payload.source.limitationCount,
      limitations: payload.source.limitations.slice(0, 20),
      omittedLimitationCount: payload.source.omittedLimitationCount + Math.max(0, payload.source.limitations.length - 20),
    },
    analysis: {
      languages: payload.analysis.languages.map(({ language }) => language),
      providers: payload.analysis.providers.map(({ providerId, packageName, declaredVersion, resolvedVersion }) => ({ providerId, packageName, declaredVersion, resolvedVersion })),
      compatibilityResults: payload.analysis.compatibilityResults.map(({ providerId, changeId, status, severity, reasonCodes }) => ({ providerId, changeId, status, severity, reasonCodes: reasonCodes.slice(0, 5) })),
      omittedCompatibilityResultCount: payload.analysis.omittedCompatibilityResultCount,
      analysisComplete: payload.analysis.analysisComplete,
      ...('policyEvaluation' in payload.analysis ? { policyEvaluation: payload.analysis.policyEvaluation } : {}),
      metrics: payload.analysis.metrics,
      privacy: payload.analysis.privacy,
    },
    responseTruncated: true,
    notices: payload.notices,
  };
  const compactJson = JSON.stringify(compact);
  if (Buffer.byteLength(compactJson, 'utf8') <= MAX_RESPONSE_BYTES) return compactJson;

  return JSON.stringify({
    status: payload.status,
    source: { commitSha: payload.source.commitSha, discoveredFileCount: payload.source.discoveredFileCount, analyzedInputFileCount: payload.source.analyzedInputFileCount, limitationCount: payload.source.limitationCount },
    analysis: { providerCount: payload.analysis.providers.length, compatibilityResultCount: payload.analysis.compatibilityResults.length, analysisComplete: payload.analysis.analysisComplete, ...('policyEvaluation' in payload.analysis ? { policyEvaluation: payload.analysis.policyEvaluation } : {}), metrics: payload.analysis.metrics, privacy: payload.analysis.privacy },
    responseTruncated: true,
    notices: payload.notices,
  });
}

export function createApiProofMcpServer(): McpServer {
  const server = new McpServer({ name: 'apiproof-compatibility', version: TOOL_VERSION });
  server.registerTool('compat_scan', {
    title: 'Scan local repository compatibility',
    description: 'Run bounded, offline compatibility analysis on a clean local Git repository commit. Reads source and dependency metadata only; never executes repository code, transmits source, modifies files, accesses GitHub, or performs migrations.',
    inputSchema: z.object({
      repositoryPath: z.string().trim().min(1).max(4096).describe('Absolute or current-working-directory-relative path to the clean Git repository root.'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ repositoryPath }) => {
    try {
      const result = await scanLocalCompatibility(repositoryPath, 'mcp');
      return { content: [{ type: 'text', text: serializeToolResult(result) }] };
    } catch (error) {
      const code = error instanceof AnalysisError ? error.code : 'ANALYSIS_FAILED';
      const message = error instanceof AnalysisError ? error.message : 'Local compatibility analysis failed safely.';
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }] };
    }
  });
  return server;
}
