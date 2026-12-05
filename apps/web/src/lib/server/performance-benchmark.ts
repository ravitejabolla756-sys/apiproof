import { performance } from 'node:perf_hooks';

export type BenchmarkScenario = 'small' | 'medium' | 'large';

export interface BenchmarkSample {
  durationMs: number;
  cacheHit: boolean;
}

export interface BenchmarkReport {
  scenario: BenchmarkScenario;
  iterations: number;
  durationMs: number;
  throughputPerSecond: number;
  latencyMs: { p50: number; p95: number; p99: number };
  cacheHitRate: number;
  resourceLimitReached: boolean;
}

const percentile = (values: number[], fraction: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)] ?? 0;
};

export async function runPerformanceBenchmark(input: {
  scenario: BenchmarkScenario;
  iterations: number;
  maxDurationMs: number;
  operation: (iteration: number) => Promise<BenchmarkSample> | BenchmarkSample;
}): Promise<BenchmarkReport> {
  if (!Number.isSafeInteger(input.iterations) || input.iterations < 1 || input.iterations > 10_000) throw new Error('BENCHMARK_ITERATIONS_INVALID');
  if (!Number.isSafeInteger(input.maxDurationMs) || input.maxDurationMs < 1) throw new Error('BENCHMARK_LIMIT_INVALID');
  const started = performance.now();
  const samples: BenchmarkSample[] = [];
  for (let iteration = 0; iteration < input.iterations; iteration += 1) {
    const sample = await input.operation(iteration);
    if (!Number.isFinite(sample.durationMs) || sample.durationMs < 0) throw new Error('BENCHMARK_SAMPLE_INVALID');
    samples.push(sample);
    if (performance.now() - started > input.maxDurationMs) break;
  }
  const durationMs = performance.now() - started;
  const latencies = samples.map((sample) => sample.durationMs);
  const completed = samples.length;
  return {
    scenario: input.scenario,
    iterations: completed,
    durationMs,
    throughputPerSecond: durationMs > 0 ? completed / durationMs * 1_000 : 0,
    latencyMs: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95), p99: percentile(latencies, 0.99) },
    cacheHitRate: completed ? samples.filter((sample) => sample.cacheHit).length / completed : 0,
    resourceLimitReached: completed < input.iterations,
  };
}
