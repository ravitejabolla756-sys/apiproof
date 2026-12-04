import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { root } from './helpers.js';

const execFile = promisify(execFileCallback);
const repositories: string[] = [];
const servers: ChildProcessWithoutNullStreams[] = [];
const PROTOCOL_VERSION = '2025-11-25';

type JsonRpcMessage = {
  id?: number | string;
  result?: {
    protocolVersion?: string;
    tools?: Array<{ name: string; annotations?: Record<string, unknown> }>;
    content?: Array<{ text?: string }>;
    isError?: boolean;
  };
  error?: unknown;
  method?: string;
};

async function makeRepository(): Promise<{ path: string; commitSha: string }> {
  const repositoryPath = await mkdtemp(path.join(os.tmpdir(), 'my-owl-mcp-repository-'));
  repositories.push(repositoryPath);
  await execFile('git', ['init', repositoryPath], { windowsHide: true });
  await execFile('git', ['-C', repositoryPath, 'config', 'user.email', 'mcp-test@example.invalid'], { windowsHide: true });
  await execFile('git', ['-C', repositoryPath, 'config', 'user.name', 'APIProof MCP Test'], { windowsHide: true });
  await writeFile(path.join(repositoryPath, 'client.ts'), 'export const client = 1;\n');
  await writeFile(path.join(repositoryPath, 'package.json'), '{"name":"mcp-fixture"}\n');
  await mkdir(path.join(repositoryPath, '.apiproof'), { recursive: true });
  await writeFile(path.join(repositoryPath, '.apiproof', 'compatibility-policy.json'), '{"schemaVersion":1,"requiredProviders":["stripe"]}');
  await execFile('git', ['-C', repositoryPath, 'add', '.'], { windowsHide: true });
  await execFile('git', ['-C', repositoryPath, 'commit', '-m', 'MCP fixture'], { windowsHide: true });
  const { stdout } = await execFile('git', ['-C', repositoryPath, 'rev-parse', 'HEAD'], { windowsHide: true });
  return { path: repositoryPath, commitSha: stdout.trim() };
}

function startServer(): { child: ChildProcessWithoutNullStreams; nextMessage: (id: number) => Promise<JsonRpcMessage>; send: (message: object) => void; stderr: () => string } {
  const child = spawn(process.execPath, ['--import', 'tsx', '--conditions=apiproof-source', 'apps/cli/src/mcp.ts'], {
    cwd: root,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  servers.push(child);
  let stdoutBuffer = '';
  let stderrBuffer = '';
  const queued: JsonRpcMessage[] = [];
  const waiters = new Map<number, ((message: JsonRpcMessage) => void)[]>();
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    while (true) {
      const newline = stdoutBuffer.indexOf('\n');
      if (newline < 0) return;
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line) as JsonRpcMessage;
      const id = typeof message.id === 'number' ? message.id : undefined;
      const waiter = id === undefined ? undefined : waiters.get(id)?.shift();
      if (waiter) waiter(message);
      else queued.push(message);
    }
  });
  child.stderr.on('data', (chunk: string) => { stderrBuffer += chunk; });
  return {
    child,
    send: (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
    stderr: () => stderrBuffer,
    nextMessage: (id) => {
      const index = queued.findIndex((message) => message.id === id);
      if (index >= 0) return Promise.resolve(queued.splice(index, 1)[0]!);
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timed out waiting for MCP response ${id}.`)), 30_000);
        const listeners = waiters.get(id) ?? [];
        listeners.push((message) => { clearTimeout(timeout); resolve(message); });
        waiters.set(id, listeners);
      });
    },
  };
}

async function initialize(server: ReturnType<typeof startServer>): Promise<void> {
  server.send({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'apiproof-mcp-test', version: '1.0.0' } },
  });
  const initialized = await server.nextMessage(1);
  expect(initialized.result?.protocolVersion).toBe(PROTOCOL_VERSION);
  server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
}

async function callScan(server: ReturnType<typeof startServer>, id: number, repositoryPath: string): Promise<JsonRpcMessage> {
  server.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'compat_scan', arguments: { repositoryPath } } });
  return server.nextMessage(id);
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    if (!server.killed && server.exitCode === null) server.kill();
  }
  await Promise.all(repositories.splice(0).map((repositoryPath) => rm(repositoryPath, { recursive: true, force: true })));
});

describe('read-only compatibility MCP server', () => {
  it('advertises only the bounded read-only tool, returns exact-SHA analysis, and rejects dirty sources safely', async () => {
    const repository = await makeRepository();
    const server = startServer();
    await initialize(server);

    server.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const listed = await server.nextMessage(2);
    expect(listed.result?.tools).toHaveLength(1);
    expect(listed.result?.tools?.[0]).toMatchObject({
      name: 'compat_scan',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    });

    const response = await callScan(server, 3, repository.path);
    const content = response.result?.content?.[0];
    expect(content?.text).toBeDefined();
    expect(Buffer.byteLength(content!.text!, 'utf8')).toBeLessThanOrEqual(512 * 1024);
    const result = JSON.parse(content!.text!);
    expect(response.result?.isError).not.toBe(true);
    expect(result.status).toBe('COMPATIBILITY_SCAN_COMPLETED');
    expect(result.source.commitSha).toBe(repository.commitSha);
    expect(result.source.analyzedInputFileCount).toBeGreaterThan(0);
    expect(result.analysis.policyEvaluation).toMatchObject({ status: 'FAIL', missingProviders: ['stripe'], blockingReasons: ['REQUIRED_PROVIDER_MISSING'] });
    expect(result.analysis.privacy).toEqual({ externalAiRequired: false, rawSourceExternalTransmission: false, authoritativeDecision: 'deterministic-reviewed-registry' });
    expect(JSON.stringify(result)).not.toContain('export const client = 1');
    expect(server.stderr()).toBe('');

    await writeFile(path.join(repository.path, 'client.ts'), 'export const privateValue = "never return source";\n');
    const dirtyResponse = await callScan(server, 4, repository.path);
    expect(dirtyResponse.result?.isError).toBe(true);
    const dirtyError = JSON.parse(dirtyResponse.result?.content?.[0]?.text ?? '{}');
    expect(dirtyError.error).toMatchObject({ code: 'WORKTREE_DIRTY', message: 'Commit-bound local scans require a clean worktree.' });
    expect(JSON.stringify(dirtyResponse)).not.toContain('never return source');
    server.child.stdin.end();
  }, 30_000);
});
