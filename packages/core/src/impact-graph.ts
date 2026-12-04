import { createHash } from 'node:crypto';
import { ImpactGraphSchema } from '@apiproof/shared';
import type { Diagnostic, ImpactFinding, ImpactGraph, ImpactGraphEdge, ImpactGraphNode, ScanResult } from '@apiproof/shared';

const MAX_NODES = 10_000;
const MAX_EDGES = 15_000;
const id = (kind: string, identity: unknown) => createHash('sha256').update(JSON.stringify([kind, identity])).digest('hex');

/** Builds a deterministic, bounded evidence graph without copying source text. */
export function buildImpactGraph(scan: ScanResult, changeId: string, impacts: ImpactFinding[], changeDigest = '', diagnostics: Diagnostic[] = []): ImpactGraph {
  const nodes: ImpactGraphNode[] = [];
  const edges: ImpactGraphEdge[] = [];
  const limitations = new Set<ImpactGraph['limitations'][number]>();
  const nodeIds = new Map<string, string>();
  const edgeIds = new Set<string>();
  let truncated = false;
  let matchingIncomplete = diagnostics.some((diagnostic) => diagnostic.reasonCode === 'INSUFFICIENT_STATIC_EVIDENCE');
  if (matchingIncomplete) limitations.add('MATCHING_INCOMPLETE');
  if (impacts.length > MAX_NODES) { truncated = true; limitations.add('IMPACT_LIMIT'); }
  const boundedImpacts = impacts.slice(0, MAX_NODES);

  const addNode = (kind: ImpactGraphNode['kind'], identity: unknown, label: string, properties: Partial<Pick<ImpactGraphNode, 'file' | 'line' | 'reachability'>> = {}) => {
    const nodeId = id(kind, identity);
    if (nodeIds.has(nodeId)) return nodeId;
    if (nodes.length >= MAX_NODES) { truncated = true; limitations.add('NODE_LIMIT'); return undefined; }
    nodeIds.set(nodeId, nodeId);
    nodes.push({ id: nodeId, kind, label: label.slice(0, 500), ...properties });
    return nodeId;
  };
  const addEdge = (from: string | undefined, to: string | undefined, relation: ImpactGraphEdge['relation']) => {
    if (!from || !to) return;
    const edgeId = id('edge', [from, relation, to]);
    if (edgeIds.has(edgeId)) return;
    if (edges.length >= MAX_EDGES) { truncated = true; limitations.add('EDGE_LIMIT'); return; }
    edgeIds.add(edgeId);
    edges.push({ id: edgeId, from, to, relation });
  };

  const repositoryId = addNode('repository', scan.audit.inputDigest, `${scan.language} repository`);
  const changeNodeId = addNode('change', [scan.provider, changeId], `${scan.provider}:${changeId}`);
  if (!scan.coverage.complete) limitations.add('SCAN_INCOMPLETE');

  if (scan.dependencies.length > MAX_NODES || scan.usages.length > MAX_NODES || impacts.length > MAX_NODES) {
    truncated = true;
    if (scan.dependencies.length > MAX_NODES || scan.usages.length > MAX_NODES) limitations.add('NODE_LIMIT');
    if (impacts.length > MAX_NODES) limitations.add('IMPACT_LIMIT');
    return ImpactGraphSchema.parse({ inputDigest: id('graph-input', [scan.audit.inputDigest, changeDigest || changeId]),
      complete: false, truncated, limitations: [...limitations].sort(), nodes, edges });
  }
  const scanUsageIds = new Set(scan.usages.map((usage) => usage.id));
  const validImpacts = boundedImpacts.filter((impact) => impact.changeId === changeId && scanUsageIds.has(impact.usageId));
  if (validImpacts.length !== boundedImpacts.length) {
    matchingIncomplete = true;
    limitations.add('MATCHING_INCOMPLETE');
  }

  const dependencies = [...scan.dependencies].sort((a, b) => a.manifest.localeCompare(b.manifest, 'en') || a.packageName.localeCompare(b.packageName, 'en'));
  for (const dependency of dependencies) {
    const dependencyId = addNode('dependency', [dependency.manifest, dependency.packageName], dependency.packageName, { file: dependency.manifest });
    addEdge(repositoryId, dependencyId, 'DECLARES_DEPENDENCY');
    if (truncated) break;
  }

  const impactedUsageIds = new Set(validImpacts.map((impact) => impact.usageId));
  const usages = [...scan.usages].sort((a, b) => Number(impactedUsageIds.has(b.id)) - Number(impactedUsageIds.has(a.id))
    || a.location.file.localeCompare(b.location.file, 'en') || a.location.start.line - b.location.start.line
    || a.location.start.column - b.location.start.column || a.id.localeCompare(b.id, 'en'));
  const usageNodeIds = new Map<string, string>();
  for (const usage of usages) {
    const usageId = addNode('usage', usage.id, usage.symbol, {
      file: usage.location.file,
      line: usage.location.start.line,
      ...(usage.reachability ? { reachability: usage.reachability.status } : {}),
    });
    if (usageId) usageNodeIds.set(usage.id, usageId);
    addEdge(repositoryId, usageId, 'CONTAINS');
    if (truncated) break;
  }

  const sortedImpacts = [...validImpacts].sort((a, b) => a.usageId.localeCompare(b.usageId, 'en')
    || a.matchedRule.localeCompare(b.matchedRule, 'en') || (a.matchedRuleIndex ?? -1) - (b.matchedRuleIndex ?? -1));
  for (const impact of sortedImpacts) {
    const findingId = addNode('impact', [impact.changeId, impact.usageId, impact.matchedRule, impact.matchedRuleIndex ?? null], impact.matchedRule, {
      file: impact.location.file, line: impact.location.start.line,
    });
    addEdge(changeNodeId, findingId, 'PRODUCES_FINDING');
    addEdge(changeNodeId, usageNodeIds.get(impact.usageId), 'AFFECTS_USAGE');
    addEdge(findingId, usageNodeIds.get(impact.usageId), 'MATCHES_CHANGE');
    if (truncated) break;
  }

  return ImpactGraphSchema.parse({
    inputDigest: id('graph-input', [scan.audit.inputDigest, changeDigest || changeId]),
    complete: scan.coverage.complete && !matchingIncomplete && !truncated,
    truncated,
    limitations: [...limitations].sort(),
    nodes,
    edges,
  });
}
