import type {
  EmbedOptions,
  EmbeddingResponse,
  GenerateOptions,
  GenerationResponse,
  LLMProvider,
  ProviderCapabilities,
  ProviderConfig,
  ProviderHealth,
  RerankItem,
  RerankOptions,
  RerankResponse,
  VoyageProviderConfig,
} from './base.js';
import {
  AuthenticationError,
  InvalidRequestError,
  NetworkError,
  ProviderError,
  RateLimitError,
  UnsupportedOperationError,
} from './base.js';
import { CircuitBreaker, withRetry } from './resilience.js';
import { estimateCost, trackUsage } from './usage.js';

type FetchLike = typeof fetch;

export class VoyageProvider implements LLMProvider {
  readonly type = 'voyage' as const;
  readonly config: VoyageProviderConfig;

  private fetchImpl: FetchLike;
  private initialized = false;
  private lastSuccess?: Date;
  private lastError?: Date;
  private errorCount = 0;
  private latencies: number[] = [];
  private breaker = new CircuitBreaker();

  constructor(config: VoyageProviderConfig, fetchImpl?: FetchLike) {
    if (!config.apiKey) {
      throw new AuthenticationError('voyage', 'Voyage provider requires an API key');
    }

    this.config = config;
    this.fetchImpl = fetchImpl || fetch;
  }

  async initialize(): Promise<void> {
    this.initialized = true;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  async dispose(): Promise<void> {
    this.initialized = false;
  }

  async embed(texts: string | string[], options?: EmbedOptions): Promise<EmbeddingResponse> {
    this.assertInitialized();

    const startTime = Date.now();
    const input = Array.isArray(texts) ? texts : [texts];
    const model = (options as { model?: string } | undefined)?.model || this.config.model;
    const inputType = resolveVoyageInputType(this.config.inputType, options?.inputType);

    try {
      const response = await this.breaker.execute(() =>
        withRetry(
          () => this.request('/embeddings', {
            model,
            input,
            input_type: inputType,
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      const embeddings = (response.data || []).map((item: any) => item.embedding as number[]);
      this.trackTiming(startTime, true);

      trackUsage({
        provider: 'voyage',
        role: 'embedding',
        model,
        operation: 'embed',
        inputTokens: response.usage?.total_tokens,
        estimatedCostUsd: estimateCost('voyage', model, response.usage?.total_tokens || 0, 0),
      });

      return {
        embeddings,
        model,
        usage: {
          inputTokens: response.usage?.total_tokens,
          latencyMs: Date.now() - startTime,
        },
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  async generate(_prompt: string, _options?: GenerateOptions): Promise<GenerationResponse> {
    throw new UnsupportedOperationError(
      'voyage',
      'generation',
      'Voyage provider does not support text generation.'
    );
  }

  async rerank(query: string, items: RerankItem[], options?: RerankOptions): Promise<RerankResponse> {
    this.assertInitialized();

    const startTime = Date.now();
    const model = (options as { model?: string } | undefined)?.model || this.config.model;

    try {
      const response = await this.breaker.execute(() =>
        withRetry(
          () => this.request('/rerank', {
            model,
            query,
            documents: items.map((item) => item.text),
            top_k: options?.topK || items.length,
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      let results = (response.data || []).map((item: any) => ({
        id: items[item.index]?.id || '',
        score: item.relevance_score,
        index: item.index,
      }));

      if (options?.minScore !== undefined) {
        results = results.filter((item) => item.score >= options.minScore!);
      }

      this.trackTiming(startTime, true);

      trackUsage({
        provider: 'voyage',
        role: 'reranking',
        model,
        operation: 'rerank',
        inputTokens: response.usage?.total_tokens,
        estimatedCostUsd: estimateCost('voyage', model, response.usage?.total_tokens || 0, 0),
      });

      return {
        results,
        model,
        usage: {
          inputTokens: response.usage?.total_tokens,
          latencyMs: Date.now() - startTime,
        },
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  getCapabilities(): ProviderCapabilities {
    return {
      embedding: true,
      generation: false,
      reranking: true,
      maxBatchSize: 512,
      maxInputTokens: 32_000,
    };
  }

  async getHealth(): Promise<ProviderHealth> {
    const avgLatency =
      this.latencies.length > 0
        ? this.latencies.reduce((a, b) => a + b, 0) / this.latencies.length
        : undefined;

    return {
      healthy: this.initialized && this.errorCount < 5,
      message: !this.initialized
        ? 'Not initialized'
        : this.errorCount > 0
          ? `${this.errorCount} recent errors`
          : 'Operational',
      lastSuccess: this.lastSuccess,
      lastError: this.lastError,
      errorCount: this.errorCount,
      avgLatencyMs: avgLatency,
    };
  }

  private assertInitialized(): void {
    if (!this.initialized) {
      throw new ProviderError('Provider not initialized. Call initialize() first.', 'voyage');
    }
  }

  private async request(path: string, body: Record<string, unknown>): Promise<any> {
    const baseUrl = this.config.endpoint || 'https://api.voyageai.com/v1';
    const response = await this.fetchImpl(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify(body),
    });

    const text = await response.text();
    const payload = safeJsonParse(text);

    if (!response.ok) {
      throw {
        status: response.status,
        message: payload?.error?.message || payload?.message || `Voyage API error (${response.status})`,
      };
    }

    return payload;
  }

  private trackTiming(startTime: number, success: boolean): void {
    const latency = Date.now() - startTime;
    this.latencies.push(latency);
    if (this.latencies.length > 100) {
      this.latencies.shift();
    }

    if (success) {
      this.lastSuccess = new Date();
      this.errorCount = 0;
    } else {
      this.lastError = new Date();
      this.errorCount++;
    }
  }

  private mapError(error: unknown): ProviderError {
    const status = (error as any)?.status;
    const message = (error as any)?.message || 'Voyage request failed';

    if (status === 400 || status === 422) {
      return new InvalidRequestError('voyage', message, toError(error));
    }
    if (status === 401 || status === 403) {
      return new AuthenticationError('voyage', message, toError(error));
    }
    if (status === 429) {
      return new RateLimitError('voyage', message, undefined, toError(error));
    }
    if (status >= 500) {
      return new NetworkError('voyage', message, toError(error));
    }

    return new ProviderError(message, 'voyage', toError(error));
  }
}

function resolveVoyageInputType(
  configInputType: VoyageProviderConfig['inputType'],
  optionInputType?: EmbedOptions['inputType']
): 'document' | 'query' {
  if (optionInputType === 'document' || optionInputType === 'query') {
    return optionInputType;
  }
  return configInputType || 'document';
}

function safeJsonParse(value: string): any {
  try {
    return JSON.parse(value);
  } catch {
    return { message: value };
  }
}

function toError(error: unknown): Error | undefined {
  return error instanceof Error ? error : undefined;
}

export async function createVoyageProvider(config: ProviderConfig): Promise<LLMProvider> {
  if (config.type !== 'voyage') {
    throw new Error(`Invalid config type '${config.type}' for Voyage provider`);
  }

  return new VoyageProvider(config as VoyageProviderConfig);
}
