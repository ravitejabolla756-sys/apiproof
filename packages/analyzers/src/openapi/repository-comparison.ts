import type { RepositoryIdentity } from '@apiproof/core';
import {
  compareOpenApiContracts,
  failedOpenApiContractComparison,
  type OpenApiContractComparison,
} from './contract-comparison.js';

export interface ExactRevisionOpenApiReader {
  getRepository(): Promise<RepositoryIdentity>;
  readFileWithMetadata(path: string, commitSha: string): Promise<{ path: string; blobSha: string; content: string }>;
}

const COMMIT_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

/** Fetches each document at its exact revision through the configured repository provider. */
export async function compareOpenApiContractsAtRevisions(
  provider: ExactRevisionOpenApiReader,
  input: { path: string; beforeSha: string; afterSha: string },
): Promise<OpenApiContractComparison> {
  if (!COMMIT_SHA.test(input.beforeSha) || !COMMIT_SHA.test(input.afterSha)
    || !input.path || input.path.startsWith('/') || input.path.includes('\\')
    || input.path.split('/').some((part) => part === '..' || part === '.')) {
    return failedOpenApiContractComparison('', input.beforeSha, input.afterSha, 'OPENAPI_SOURCE_IDENTITY_MISMATCH');
  }

  let repository: RepositoryIdentity;
  let before: Awaited<ReturnType<ExactRevisionOpenApiReader['readFileWithMetadata']>>;
  let after: Awaited<ReturnType<ExactRevisionOpenApiReader['readFileWithMetadata']>>;
  try {
    repository = await provider.getRepository();
    [before, after] = await Promise.all([
      provider.readFileWithMetadata(input.path, input.beforeSha),
      provider.readFileWithMetadata(input.path, input.afterSha),
    ]);
  } catch {
    return failedOpenApiContractComparison('', input.beforeSha, input.afterSha, 'OPENAPI_SOURCE_RETRIEVAL_FAILED');
  }
  if (!repository.repositoryId || before.path !== input.path || after.path !== input.path) {
    return failedOpenApiContractComparison(repository.repositoryId ?? '', input.beforeSha, input.afterSha, 'OPENAPI_SOURCE_IDENTITY_MISMATCH');
  }

  return compareOpenApiContracts(
    { repositoryId: repository.repositoryId, sha: input.beforeSha, path: before.path, blobSha: before.blobSha, commitBlobSha: before.blobSha, content: before.content },
    { repositoryId: repository.repositoryId, sha: input.afterSha, path: after.path, blobSha: after.blobSha, commitBlobSha: after.blobSha, content: after.content },
  );
}
