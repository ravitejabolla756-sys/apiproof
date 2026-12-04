import { execFile as execFileCallback } from 'node:child_process';
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanLocalCompatibility } from '../apps/cli/src/local-compatibility.js';
import { loadLocalRepositorySnapshot } from '../apps/cli/src/local-snapshot.js';
import { root } from './helpers.js';

const execFile = promisify(execFileCallback);
const roots: string[] = [];

async function repository(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'my-owl-cli-snapshot-'));
  roots.push(root);
  await execFile('git', ['init', root], { windowsHide: true });
  await execFile('git', ['-C', root, 'config', 'user.email', 'test@example.invalid'], { windowsHide: true });
  await execFile('git', ['-C', root, 'config', 'user.name', 'Snapshot Test'], { windowsHide: true });
  await writeFile(path.join(root, 'client.ts'), 'export const client = 1;\n');
  await writeFile(path.join(root, 'package.json'), '{"name":"fixture"}\n');
  await mkdir(path.join(root, 'node_modules', 'ignored'), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'ignored', 'sdk.js'), 'throw new Error("must not execute");\n');
  await execFile('git', ['-C', root, 'add', '.'], { windowsHide: true });
  await execFile('git', ['-C', root, 'commit', '-m', 'fixture'], { windowsHide: true });
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('CLI local repository snapshots', () => {
  it('binds an offline bounded snapshot to an exact clean Git commit', async () => {
    const root = await repository();
    const snapshot = await loadLocalRepositorySnapshot(root);
    expect(snapshot.commitSha).toMatch(/^[a-f0-9]{40}$/);
    expect(snapshot.complete).toBe(true);
    expect(snapshot.files.has('client.ts')).toBe(true);
    expect(snapshot.files.has('node_modules/ignored/sdk.js')).toBe(false);
    expect(snapshot.safeExcludedFiles).toContain('node_modules');
  });

  it('rejects dirty worktrees so source bytes cannot be misrepresented as the commit snapshot', async () => {
    const root = await repository();
    await writeFile(path.join(root, 'client.ts'), 'export const client = 2;\n');
    await expect(loadLocalRepositorySnapshot(root)).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' });
  });

  it('rejects a subdirectory so the source identity always names the complete repository root', async () => {
    const root = await repository();
    const nested = path.join(root, 'src');
    await mkdir(nested);
    await expect(loadLocalRepositorySnapshot(nested)).rejects.toMatchObject({ code: 'INVALID_REPOSITORY', message: 'Scan the Git repository root, not a subdirectory.' });
  });

  it('runs the shared productization engine in JSON mode without executing or transmitting source', async () => {
    const fixtureRoot = await repository();
    const { stdout } = await execFile(process.execPath, [
      '--import', 'tsx', '--conditions=apiproof-source', 'apps/cli/src/index.ts', 'compat-scan', fixtureRoot, '--json',
    ], { cwd: root, windowsHide: true, maxBuffer: 2_097_152 });
    const result = JSON.parse(stdout) as { status: string; source: { commitSha: string }; analysis: { privacy: { externalAiRequired: boolean; rawSourceExternalTransmission: boolean } } };
    expect(result.status).toBe('COMPATIBILITY_SCAN_COMPLETED');
    expect(result.source.commitSha).toMatch(/^[a-f0-9]{40}$/);
    expect(result.analysis.privacy).toEqual({ externalAiRequired: false, rawSourceExternalTransmission: false, authoritativeDecision: 'deterministic-reviewed-registry' });
  }, 30_000);

  it('keeps private local analysis offline and never executes repository source', async () => {
    const repositoryPath = await repository();
    const marker = path.join(os.tmpdir(), `my-owl-scan-execution-${process.pid}-${Date.now()}`);
    await writeFile(path.join(repositoryPath, 'client.ts'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'executed');\n`);
    await execFile('git', ['-C', repositoryPath, 'add', '.'], { windowsHide: true });
    await execFile('git', ['-C', repositoryPath, 'commit', '-m', 'static source fixture'], { windowsHide: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const result = await scanLocalCompatibility(repositoryPath);
      expect(result.source.complete).toBe(true);
      expect(result.status).toBe('COMPATIBILITY_SCAN_COMPLETED');
      expect(fetchSpy).not.toHaveBeenCalled();
      await expect(access(marker)).rejects.toThrow();
    } finally {
      fetchSpy.mockRestore();
      await rm(marker, { force: true });
    }
  }, 30_000);

  it('loads a tracked repository policy, excludes it from source parsing, and evaluates required providers', async () => {
    const repositoryPath = await repository();
    await writeFile(path.join(repositoryPath, 'package.json'), '{"name":"fixture","dependencies":{"stripe":"^12.0.0"}}\n');
    await mkdir(path.join(repositoryPath, '.apiproof'), { recursive: true });
    await writeFile(path.join(repositoryPath, '.apiproof', 'compatibility-policy.json'), JSON.stringify({ schemaVersion: 1, requiredProviders: ['stripe'], blockOnSeverity: ['high', 'critical'] }));
    await execFile('git', ['-C', repositoryPath, 'add', '.'], { windowsHide: true });
    await execFile('git', ['-C', repositoryPath, 'commit', '-m', 'repository policy'], { windowsHide: true });

    const snapshot = await loadLocalRepositorySnapshot(repositoryPath);
    const result = await scanLocalCompatibility(repositoryPath);
    expect(snapshot.complete).toBe(true);
    expect(snapshot.safeExcludedFiles).toContain('.apiproof/compatibility-policy.json');
    expect(snapshot.files.has('.apiproof/compatibility-policy.json')).toBe(false);
    expect(result.analysis.policyEvaluation).toMatchObject({ status: 'PASS', missingProviders: [], blockingReasons: [] });
  }, 30_000);

  it('marks malformed tracked policies incomplete instead of silently ignoring them', async () => {
    const repositoryPath = await repository();
    await mkdir(path.join(repositoryPath, '.apiproof'), { recursive: true });
    await writeFile(path.join(repositoryPath, '.apiproof', 'compatibility-policy.json'), '{"schemaVersion":1,"unexpected":true}');
    await execFile('git', ['-C', repositoryPath, 'add', '.'], { windowsHide: true });
    await execFile('git', ['-C', repositoryPath, 'commit', '-m', 'invalid repository policy'], { windowsHide: true });
    const snapshot = await loadLocalRepositorySnapshot(repositoryPath);
    expect(snapshot.complete).toBe(false);
    expect(snapshot.limitations).toContain('REPOSITORY_POLICY_INVALID_OR_UNCOMMITTED');
    expect(snapshot.policy).toBeUndefined();
  });
});
