import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { createEditorDiagnosticInputs, parseEditorScanReport } from './report.js';

const execFileAsync = promisify(execFile);
const MAX_WORKER_OUTPUT = 600 * 1024;

async function runScanner(workerPath: string, workspacePath: string) {
  const { stdout } = await execFileAsync(process.execPath, [workerPath, workspacePath], {
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: MAX_WORKER_OUTPUT,
  });
  return parseEditorScanReport(stdout);
}

function toSeverity(status: string, severity?: string): vscode.DiagnosticSeverity {
  if (status === 'NEEDS_REVIEW') return vscode.DiagnosticSeverity.Warning;
  if (severity === 'critical' || severity === 'high') return vscode.DiagnosticSeverity.Error;
  if (severity === 'low') return vscode.DiagnosticSeverity.Information;
  return vscode.DiagnosticSeverity.Warning;
}

export function activate(context: vscode.ExtensionContext): void {
  const diagnostics = vscode.languages.createDiagnosticCollection('apiproof');
  const output = vscode.window.createOutputChannel('APIProof Compatibility');
  context.subscriptions.push(diagnostics, output);

  context.subscriptions.push(vscode.commands.registerCommand('apiproof.clearFindings', () => diagnostics.clear()));
  context.subscriptions.push(vscode.commands.registerCommand('apiproof.scanWorkspace', async () => {
    if (!vscode.workspace.isTrusted) {
      await vscode.window.showWarningMessage('APIProof scans only trusted workspaces. Trust this workspace in VS Code, then run the scan again.');
      return;
    }
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) {
      await vscode.window.showWarningMessage('Open a Git repository folder before running an APIProof scan.');
      return;
    }
    const folder = folders.length === 1
      ? folders[0]!
      : await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Choose the Git repository to scan locally' });
    if (!folder) return;

    diagnostics.clear();
    output.clear();
    output.appendLine(`Scanning clean Git snapshot at ${folder.uri.fsPath}`);
    try {
      const report = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: 'APIProof: analyzing local compatibility',
        cancellable: false,
      }, () => runScanner(context.asAbsolutePath(path.join('dist', 'scanner-worker.js')), folder.uri.fsPath));

      if (report.status === 'SCAN_FAILED') {
        const failure = report.source.error;
        output.appendLine(`Scan failed${failure ? ` [${failure.code}]: ${failure.message}` : '.'}`);
        output.show(true);
        await vscode.window.showWarningMessage('APIProof could not complete the local scan. See the APIProof Compatibility output for details.');
        return;
      }
      const findings = report.analysis?.compatibilityResults ?? [];
      const mapped = createEditorDiagnosticInputs(folder.uri.fsPath, findings);
      const grouped = new Map<string, vscode.Diagnostic[]>();
      for (const item of mapped) {
        const range = new vscode.Range(item.line - 1, item.column - 1, item.line - 1, item.column);
        const diagnostic = new vscode.Diagnostic(range, item.message, toSeverity(item.finding.status, item.finding.severity));
        diagnostic.source = 'APIProof';
        diagnostic.code = { value: item.finding.changeId, target: vscode.Uri.parse(item.finding.officialSourceUrl) };
        const diagnosticsForFile = grouped.get(item.filePath) ?? [];
        diagnosticsForFile.push(diagnostic);
        grouped.set(item.filePath, diagnosticsForFile);
      }
      for (const [filePath, values] of grouped) diagnostics.set(vscode.Uri.file(filePath), values);

      const sha = report.source.commitSha ?? 'unknown';
      output.appendLine(`Commit: ${sha}`);
      output.appendLine(`Analyzed files: ${report.analysis?.metrics.analyzedFiles ?? 0}; findings: ${findings.length}; mapped diagnostics: ${mapped.length}`);
      if (report.analysis?.policyEvaluation) {
        const policy = report.analysis.policyEvaluation;
        output.appendLine(`Repository policy: ${policy.status}; blockers: ${policy.blockingReasons.join(', ') || 'none'}; blocking findings: ${policy.blockingFindings}; review required: ${policy.reviewRequired}; missing providers: ${policy.missingProviders.join(', ') || 'none'}`);
      }
      for (const finding of findings) {
        const location = finding.exactFile && finding.exactLine ? `${finding.exactFile}:${finding.exactLine}` : 'location unavailable';
        output.appendLine(`${finding.status} [${finding.changeId}] ${finding.changeTitle} — ${location}`);
      }
      if (report.status === 'COMPATIBILITY_SCAN_INCOMPLETE') {
        output.appendLine(`Incomplete snapshot: ${report.source.limitationCount ?? 0} limitation(s)`);
        for (const limitation of report.source.limitations ?? []) output.appendLine(`Limitation: ${limitation}`);
        await vscode.window.showWarningMessage('APIProof scan is incomplete. Results are provisional; review the output limitations.');
      } else if (report.analysis?.policyEvaluation?.status === 'FAIL') {
        await vscode.window.showWarningMessage('APIProof repository compatibility policy failed. See the output for required providers and blocking evidence.');
      } else if (findings.length === 0) {
        await vscode.window.showInformationMessage('APIProof found no reviewed compatibility issues in the analyzed snapshot.');
      } else {
        await vscode.window.showInformationMessage(`APIProof reported ${findings.length} compatibility item(s). Review the Problems panel and output. Findings require human review.`);
      }
      output.show(true);
    } catch {
      output.appendLine('Scan process failed, timed out, or exceeded the output limit. No source contents were logged.');
      output.show(true);
      await vscode.window.showErrorMessage('APIProof scan failed safely. See the APIProof Compatibility output for details.');
    }
  }));
}

export function deactivate(): void {}
