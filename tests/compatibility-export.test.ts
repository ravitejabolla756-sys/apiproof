import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { exportCompatibilityScan } from '../apps/cli/src/compatibility-export.js';
import { scanLocalCompatibility } from '../apps/cli/src/local-compatibility.js';

const execFile = promisify(execFileCallback);
const roots: string[] = [];

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'apiproof-compat-export-'));
  roots.push(root);
  await execFile('git', ['init', root], { windowsHide: true });
  await execFile('git', ['-C', root, 'config', 'user.email', 'export@example.invalid'], { windowsHide: true });
  await execFile('git', ['-C', root, 'config', 'user.name', 'Export Test'], { windowsHide: true });
  await writeFile(path.join(root, 'package.json'), '{"name":"export-fixture","dependencies":{"stripe":"^12.0.0"}}');
  await writeFile(path.join(root, 'client.ts'), 'const source = "SOURCE_MUST_NOT_BE_EXPORTED";\n');
  await mkdir(path.join(root, '.apiproof'), { recursive: true });
  await writeFile(path.join(root, '.apiproof', 'compatibility-policy.json'), '{"schemaVersion":1,"requiredProviders":["stripe"]}');
  await execFile('git', ['-C', root, 'add', '.'], { windowsHide: true });
  await execFile('git', ['-C', root, 'commit', '-m', 'export fixture'], { windowsHide: true });
  return { root, report: await scanLocalCompatibility(root) };
}

afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('compatibility exports', () => {
  it('exports the same commit-bound scan as JSON and Markdown without source bytes', async () => {
    const { report } = await fixture();
    const json = JSON.parse(exportCompatibilityScan(report, 'json')) as { source: { commitSha: string }; analysis: { policy: { status: string } } };
    const markdown = exportCompatibilityScan(report, 'markdown');
    expect(json.source.commitSha).toBe(report.source.commitSha);
    expect(json.analysis.policy.status).toBe('PASS');
    expect(markdown).toContain(report.source.commitSha);
    expect(markdown).toContain('Policy: **PASS**');
    expect(JSON.stringify(json)).not.toContain('SOURCE_MUST_NOT_BE_EXPORTED');
    expect(markdown).not.toContain('SOURCE_MUST_NOT_BE_EXPORTED');
  }, 30_000);

  it('emits SARIF 2.1.0 and a deterministic CSV header', async () => {
    const { report } = await fixture();
    const sarif = JSON.parse(exportCompatibilityScan(report, 'sarif')) as { version: string; runs: Array<{ properties: { commitSha: string; policy: { status: string } } }> };
    const csv = exportCompatibilityScan(report, 'csv');
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs[0]?.properties.commitSha).toBe(report.source.commitSha);
    expect(sarif.runs[0]?.properties.policy.status).toBe('PASS');
    expect(csv.startsWith('commitSha,analysisComplete,policyStatus,policyDigest,policyBlockingReasons,providerId,')).toBe(true);
    expect(csv).toContain(report.source.commitSha);
    expect(csv.endsWith('\r\n')).toBe(true);
  }, 30_000);

  it('runs the public compat-export CLI command for SARIF output', async () => {
    const { root } = await fixture();
    const { stdout } = await execFile(process.execPath, [
      '--import', 'tsx', '--conditions=apiproof-source', 'apps/cli/src/index.ts', 'compat-export', root, '--format', 'sarif',
    ], { cwd: path.resolve('.'), windowsHide: true, maxBuffer: 12 * 1024 * 1024 });
    const sarif = JSON.parse(stdout) as { version: string };
    expect(sarif.version).toBe('2.1.0');
  }, 30_000);
});
