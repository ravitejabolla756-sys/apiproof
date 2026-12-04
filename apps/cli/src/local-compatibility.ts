import { runProductizationScan } from '@apiproof/analyzers';
import { loadLocalRepositorySnapshot } from './local-snapshot.js';

/** Runs bounded compatibility analysis against one clean, commit-bound local snapshot. */
export async function scanLocalCompatibility(repositoryPath: string, scanIdPrefix = 'cli') {
  const snapshot = await loadLocalRepositorySnapshot(repositoryPath);
  const analysis = await runProductizationScan({
    repositoryId: `local:${snapshot.commitSha}`,
    baselineSha: snapshot.commitSha,
    scanId: `${scanIdPrefix}-${snapshot.commitSha}`,
    files: snapshot.files,
    snapshotComplete: snapshot.complete,
    ...(snapshot.policy ? { policy: snapshot.policy } : {}),
  });
  return {
    status: snapshot.complete && analysis.analysisComplete ? 'COMPATIBILITY_SCAN_COMPLETED' as const : 'COMPATIBILITY_SCAN_INCOMPLETE' as const,
    source: {
      commitSha: snapshot.commitSha,
      cleanWorktreeRequired: true as const,
      complete: snapshot.complete,
      discoveredFiles: snapshot.discoveredFiles.length,
      analyzedInputFiles: snapshot.files.size,
      safeExcludedPaths: snapshot.safeExcludedFiles.length,
      limitations: snapshot.limitations,
      ...(snapshot.policy ? { policyConfigured: true as const } : {}),
    },
    analysis,
  };
}
