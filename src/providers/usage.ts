import Database from 'better-sqlite3';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

export type UsageOperation = 'embed' | 'generate' | 'rerank';

export type UsageRecord = {
  timestamp?: string;
  provider: string;
  role: 'embedding' | 'generation' | 'reranking';
  model: string;
  operation: UsageOperation;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number;
  metadata?: Record<string, any>;
};

export type UsageSummary = {
  totalRequests: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalEstimatedCostUsd: number;
  byProvider: Array<{
    provider: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
  }>;
};

let usageDb: Database.Database | null = null;
let usageDbUnavailable = false;
const inMemoryRecords: UsageRecord[] = [];

export function getUsageDbPath(): string {
  const base = process.env.XDG_CACHE_HOME
    ? join(process.env.XDG_CACHE_HOME, 'qmd')
    : join(homedir(), '.cache', 'qmd');
  return join(base, 'usage.sqlite');
}

function getUsageDb(): Database.Database {
  if (usageDbUnavailable) {
    throw new Error('Usage database unavailable');
  }

  if (usageDb) {
    return usageDb;
  }

  const dbPath = getUsageDbPath();
  mkdirSync(dirname(dbPath), { recursive: true });
  try {
    usageDb = new Database(dbPath);
    usageDb.pragma('journal_mode = WAL');
    usageDb.exec(`
      CREATE TABLE IF NOT EXISTS api_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        provider TEXT NOT NULL,
        role TEXT NOT NULL,
        model TEXT NOT NULL,
        operation TEXT NOT NULL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        estimated_cost_usd REAL,
        metadata TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_api_usage_timestamp ON api_usage(timestamp);
      CREATE INDEX IF NOT EXISTS idx_api_usage_provider ON api_usage(provider);
    `);
  } catch (error) {
    usageDbUnavailable = true;
    throw error;
  }

  return usageDb;
}

function summarizeRecords(records: UsageRecord[]): UsageSummary {
  const byProviderMap = new Map<
    string,
    {
      provider: string;
      requests: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    }
  >();

  let totalRequests = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalEstimatedCostUsd = 0;

  for (const record of records) {
    totalRequests += 1;
    totalInputTokens += record.inputTokens ?? 0;
    totalOutputTokens += record.outputTokens ?? 0;
    totalEstimatedCostUsd += record.estimatedCostUsd ?? 0;

    const existing = byProviderMap.get(record.provider) ?? {
      provider: record.provider,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    };

    existing.requests += 1;
    existing.inputTokens += record.inputTokens ?? 0;
    existing.outputTokens += record.outputTokens ?? 0;
    existing.costUsd += record.estimatedCostUsd ?? 0;

    byProviderMap.set(record.provider, existing);
  }

  const byProvider = [...byProviderMap.values()].sort((a, b) => {
    if (b.costUsd !== a.costUsd) {
      return b.costUsd - a.costUsd;
    }
    return b.requests - a.requests;
  });

  return {
    totalRequests,
    totalInputTokens,
    totalOutputTokens,
    totalEstimatedCostUsd,
    byProvider,
  };
}

export function trackUsage(record: UsageRecord): void {
  if (usageDbUnavailable) {
    inMemoryRecords.push({
      ...record,
      timestamp: record.timestamp || new Date().toISOString(),
    });
    return;
  }

  try {
    const db = getUsageDb();
    db.prepare(`
      INSERT INTO api_usage (
        timestamp, provider, role, model, operation,
        input_tokens, output_tokens, estimated_cost_usd, metadata
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.timestamp || new Date().toISOString(),
      record.provider,
      record.role,
      record.model,
      record.operation,
      record.inputTokens ?? null,
      record.outputTokens ?? null,
      record.estimatedCostUsd ?? null,
      record.metadata ? JSON.stringify(record.metadata) : null
    );
  } catch {
    usageDbUnavailable = true;
    inMemoryRecords.push({
      ...record,
      timestamp: record.timestamp || new Date().toISOString(),
    });
  }
}

export function getUsageSummary(startDate?: string, endDate?: string): UsageSummary {
  if (usageDbUnavailable) {
    const filtered = inMemoryRecords.filter((record) => {
      const timestamp = record.timestamp || '';
      if (startDate && timestamp < startDate) {
        return false;
      }
      if (endDate && timestamp > endDate) {
        return false;
      }
      return true;
    });
    return summarizeRecords(filtered);
  }

  let db: Database.Database;
  try {
    db = getUsageDb();
  } catch {
    usageDbUnavailable = true;
    const filtered = inMemoryRecords.filter((record) => {
      const timestamp = record.timestamp || '';
      if (startDate && timestamp < startDate) {
        return false;
      }
      if (endDate && timestamp > endDate) {
        return false;
      }
      return true;
    });
    return summarizeRecords(filtered);
  }

  const clauses: string[] = [];
  const params: any[] = [];

  if (startDate) {
    clauses.push('timestamp >= ?');
    params.push(startDate);
  }
  if (endDate) {
    clauses.push('timestamp <= ?');
    params.push(endDate);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const totals = db.prepare(`
    SELECT
      COUNT(*) as totalRequests,
      COALESCE(SUM(input_tokens), 0) as totalInputTokens,
      COALESCE(SUM(output_tokens), 0) as totalOutputTokens,
      COALESCE(SUM(estimated_cost_usd), 0) as totalEstimatedCostUsd
    FROM api_usage
    ${where}
  `).get(...params) as {
    totalRequests: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalEstimatedCostUsd: number;
  };

  const byProvider = db.prepare(`
    SELECT
      provider,
      COUNT(*) as requests,
      COALESCE(SUM(input_tokens), 0) as inputTokens,
      COALESCE(SUM(output_tokens), 0) as outputTokens,
      COALESCE(SUM(estimated_cost_usd), 0) as costUsd
    FROM api_usage
    ${where}
    GROUP BY provider
    ORDER BY costUsd DESC, requests DESC
  `).all(...params) as UsageSummary['byProvider'];

  return {
    totalRequests: totals.totalRequests,
    totalInputTokens: totals.totalInputTokens,
    totalOutputTokens: totals.totalOutputTokens,
    totalEstimatedCostUsd: totals.totalEstimatedCostUsd,
    byProvider,
  };
}

export function estimateCost(
  provider: string,
  model: string,
  inputTokens: number = 0,
  outputTokens: number = 0
): number {
  const pricingPer1M: Record<string, { input: number; output: number }> = {
    'openai:text-embedding-3-small': { input: 0.02, output: 0 },
    'openai:text-embedding-3-large': { input: 0.13, output: 0 },
    'openai:gpt-4o-mini': { input: 0.15, output: 0.6 },
    'cohere:rerank-english-v3.0': { input: 2.0, output: 0 },
    'cohere:embed-english-v3.0': { input: 0.1, output: 0 },
    'anthropic:claude-3-5-sonnet-latest': { input: 3.0, output: 15.0 },
    'voyage:voyage-3-large': { input: 0.12, output: 0 },
    'gemini:text-embedding-004': { input: 0, output: 0 },
    'gemini:embedding-001': { input: 0, output: 0 },
  };

  const rates = pricingPer1M[`${provider}:${model}`];
  if (!rates) {
    return 0;
  }

  return (inputTokens / 1_000_000) * rates.input
    + (outputTokens / 1_000_000) * rates.output;
}
