import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

describe('usage tracking', () => {
  beforeAll(() => {
    process.env.XDG_CACHE_HOME = mkdtempSync(join(tmpdir(), 'qmd-usage-'));
  });

  test('trackUsage persists records and summary aggregates', async () => {
    const usage = await import('../../src/providers/usage.js');

    usage.trackUsage({
      provider: 'openai',
      role: 'embedding',
      model: 'text-embedding-3-small',
      operation: 'embed',
      inputTokens: 1000,
      outputTokens: 0,
      estimatedCostUsd: 0.00002,
    });

    usage.trackUsage({
      provider: 'cohere',
      role: 'reranking',
      model: 'rerank-english-v3.0',
      operation: 'rerank',
      inputTokens: 200,
      outputTokens: 0,
      estimatedCostUsd: 0.0004,
    });

    const summary = usage.getUsageSummary();
    expect(summary.totalRequests).toBeGreaterThanOrEqual(2);
    expect(summary.totalInputTokens).toBeGreaterThanOrEqual(1200);
    expect(summary.byProvider.length).toBeGreaterThanOrEqual(2);
  });
});
