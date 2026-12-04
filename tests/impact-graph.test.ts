import { describe, expect, it } from 'vitest';
import { ImpactGraphSchema } from '@apiproof/shared';
import { buildImpactGraph } from '../packages/core/src/impact-graph.js';
import { change, fixture, proof } from './helpers.js';

describe('bounded API impact graph', () => {
  it('connects repository, dependencies, usages, change and impact evidence deterministically', async () => {
    const result = await proof.impact(fixture('affected'), change);
    const graph = result.impactGraph;
    expect(graph).toBeDefined();
    expect(ImpactGraphSchema.safeParse(graph).success).toBe(true);
    expect(graph?.complete).toBe(true);
    expect(graph?.truncated).toBe(false);
    expect(graph?.nodes.map((node) => node.kind)).toEqual(expect.arrayContaining(['repository', 'change', 'dependency', 'usage', 'impact']));
    expect(graph?.edges.map((edge) => edge.relation)).toEqual(expect.arrayContaining(['DECLARES_DEPENDENCY', 'CONTAINS', 'PRODUCES_FINDING', 'MATCHES_CHANGE', 'AFFECTS_USAGE']));
    const kinds = new Map(graph?.nodes.map((node) => [node.id, node.kind]));
    for (const edge of graph?.edges ?? []) {
      if (edge.relation === 'PRODUCES_FINDING') expect([kinds.get(edge.from), kinds.get(edge.to)]).toEqual(['change', 'impact']);
      if (edge.relation === 'AFFECTS_USAGE') expect([kinds.get(edge.from), kinds.get(edge.to)]).toEqual(['change', 'usage']);
      if (edge.relation === 'MATCHES_CHANGE') expect([kinds.get(edge.from), kinds.get(edge.to)]).toEqual(['impact', 'usage']);
    }
    const invalidEndpoint = { ...graph!, edges: graph!.edges.map((edge) => edge.relation === 'CONTAINS' ? { ...edge, relation: 'AFFECTS_USAGE' as const } : edge) };
    expect(ImpactGraphSchema.safeParse(invalidEndpoint).success).toBe(false);
    expect(graph?.inputDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(graph?.inputDigest).not.toBe(result.scan.audit.inputDigest);
    expect(graph).toEqual(buildImpactGraph(result.scan, result.change.id, result.impacts, result.changeDigest, result.diagnostics));
  });

  it('marks node or edge bound exhaustion as truncated and incomplete', async () => {
    const result = await proof.impact(fixture('affected'), change);
    const usage = result.scan.usages[0]!;
    const largeScan = { ...result.scan, usages: Array.from({ length: 10_001 }, (_, index) => ({ ...usage, id: `usage-${index}` })) };
    const nodeLimited = buildImpactGraph(largeScan, result.change.id, []);
    expect(nodeLimited.complete).toBe(false);
    expect(nodeLimited.truncated).toBe(true);
    expect(nodeLimited.limitations).toContain('NODE_LIMIT');

    const impact = result.impacts[0]!;
    const manyImpacts = Array.from({ length: 7_500 }, (_, index) => ({ ...impact, matchedRule: `rule-${index}`, matchedRuleIndex: index }));
    const edgeLimited = buildImpactGraph(result.scan, result.change.id, manyImpacts);
    expect(edgeLimited.complete).toBe(false);
    expect(edgeLimited.truncated).toBe(true);
    expect(edgeLimited.limitations).toContain('EDGE_LIMIT');

    const impactLimited = buildImpactGraph(result.scan, result.change.id, Array.from({ length: 10_001 }, (_, index) => ({
      ...impact, matchedRule: `impact-${index}`, matchedRuleIndex: index,
    })));
    expect(impactLimited.complete).toBe(false);
    expect(impactLimited.limitations).toContain('IMPACT_LIMIT');
  });

  it('preserves incomplete scan coverage in graph completeness', async () => {
    const result = await proof.impact(fixture('affected'), change);
    const partialScan = { ...result.scan, coverage: { ...result.scan.coverage, complete: false } };
    const graph = buildImpactGraph(partialScan, result.change.id, result.impacts);
    expect(graph.complete).toBe(false);
    expect(graph.truncated).toBe(false);
    expect(graph.limitations).toContain('SCAN_INCOMPLETE');

    const matchIncomplete = buildImpactGraph(result.scan, result.change.id, result.impacts, '', [
      { code: 'INSUFFICIENT_STATIC_EVIDENCE', reasonCode: 'INSUFFICIENT_STATIC_EVIDENCE', message: 'fixture' },
    ]);
    expect(matchIncomplete.complete).toBe(false);
    expect(matchIncomplete.limitations).toContain('MATCHING_INCOMPLETE');
  });

  it('marks mismatched impact-to-usage or impact-to-change references incomplete', async () => {
    const result = await proof.impact(fixture('affected'), change);
    const impact = result.impacts[0]!;
    const missingUsage = buildImpactGraph(result.scan, result.change.id, [{ ...impact, usageId: 'missing-usage' }]);
    expect(missingUsage.complete).toBe(false);
    expect(missingUsage.limitations).toContain('MATCHING_INCOMPLETE');
    expect(missingUsage.nodes.every((node) => node.kind !== 'impact')).toBe(true);
    const wrongChange = buildImpactGraph(result.scan, result.change.id, [{ ...impact, changeId: 'other-change' }]);
    expect(wrongChange.complete).toBe(false);
    expect(wrongChange.limitations).toContain('MATCHING_INCOMPLETE');
  });
});
