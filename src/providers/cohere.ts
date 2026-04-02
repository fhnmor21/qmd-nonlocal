/**
 * Cohere provider implementation.
 */

import { CohereClient, CohereError, CohereTimeoutError } from 'cohere-ai';
import type {
  CohereProviderConfig,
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
  UsageStats,
} from './base.js';
import {
  AuthenticationError,
  InvalidRequestError,
  NetworkError,
  ProviderError,
  RateLimitError,
} from './base.js';
import { CircuitBreaker, withRetry } from './resilience.js';
import { estimateCost, trackUsage } from './usage.js';

type CohereLikeClient = {
  embed: (...args: any[]) => Promise<any>;
  chat: (...args: any[]) => Promise<any>;
  rerank: (...args: any[]) => Promise<any>;
};

export class CohereProvider implements LLMProvider {
  readonly type = 'cohere' as const;
  readonly config: CohereProviderConfig;

  private client: CohereLikeClient;
  private initialized = false;
  private lastSuccess?: Date;
  private lastError?: Date;
  private errorCount = 0;
  private latencies: number[] = [];
  private breaker = new CircuitBreaker();

  constructor(config: CohereProviderConfig, client?: CohereLikeClient) {
    if (!config.apiKey) {
      throw new AuthenticationError('cohere', 'Cohere provider requires an API key');
    }

    this.config = config;
    this.client =
      client ||
      new CohereClient({
        token: config.apiKey,
      });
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

  async embed(
    texts: string | string[],
    options?: EmbedOptions
  ): Promise<EmbeddingResponse> {
    this.assertInitialized();

    const startTime = Date.now();
    const input = Array.isArray(texts) ? texts : [texts];
    const inputType = this.resolveEmbedInputType(options?.inputType);
    const model = (options as { model?: string } | undefined)?.model || this.config.model;

    try {
      const response = await this.breaker.execute(() =>
        withRetry(
          () => this.client.embed({
            texts: input,
            model,
            inputType,
            embeddingTypes: ['float'],
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      const embeddings = this.extractEmbeddings(response);
      if (embeddings.length !== input.length) {
        throw new ProviderError(
          `Cohere returned ${embeddings.length} embeddings for ${input.length} inputs`,
          'cohere'
        );
      }

      this.trackTiming(startTime, true);

      const usage = this.buildUsage(startTime, response);
      trackUsage({
        provider: 'cohere',
        role: 'embedding',
        model,
        operation: 'embed',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimatedCostUsd: estimateCost('cohere', model, usage.inputTokens || 0, usage.outputTokens || 0),
      });

      return {
        embeddings,
        model,
        usage,
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  async generate(
    prompt: string,
    options?: GenerateOptions
  ): Promise<GenerationResponse> {
    this.assertInitialized();

    const startTime = Date.now();
    const model = (options?.extra?.model as string | undefined) || this.config.model;

    try {
      const response = await this.breaker.execute(() =>
        withRetry(
          () => this.client.chat({
            model,
            message: prompt,
            maxTokens: options?.maxTokens,
            temperature: options?.temperature,
            p: options?.topP,
            stopSequences: options?.stopSequences,
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      this.trackTiming(startTime, true);

      const usage = this.buildUsage(startTime, response);
      trackUsage({
        provider: 'cohere',
        role: 'generation',
        model,
        operation: 'generate',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimatedCostUsd: estimateCost('cohere', model, usage.inputTokens || 0, usage.outputTokens || 0),
      });

      return {
        text: response.text || '',
        model,
        usage,
        finishReason: response.finishReason,
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  async rerank(
    query: string,
    items: RerankItem[],
    options?: RerankOptions
  ): Promise<RerankResponse> {
    this.assertInitialized();

    const startTime = Date.now();
    const model = (options as { model?: string } | undefined)?.model || this.config.model;
    const topN = options?.topK || items.length;

    try {
      const response = await this.breaker.execute(() =>
        withRetry(
          () => this.client.rerank({
            query,
            documents: items.map((item) => ({ text: item.text })),
            model,
            topN,
            returnDocuments: false,
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      let results = (response.results || []).map((result: any) => {
        const source = items[result.index] || { id: '', text: '' };
        return {
          id: source.id,
          score: result.relevanceScore,
          index: result.index,
        };
      });

      if (options?.minScore !== undefined) {
        results = results.filter((item) => item.score >= options.minScore!);
      }

      if (options?.topK !== undefined) {
        results = results.slice(0, options.topK);
      }

      this.trackTiming(startTime, true);

      const usage = this.buildUsage(startTime, response);
      trackUsage({
        provider: 'cohere',
        role: 'reranking',
        model,
        operation: 'rerank',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimatedCostUsd: estimateCost('cohere', model, usage.inputTokens || 0, usage.outputTokens || 0),
      });

      return {
        results,
        model,
        usage,
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  getCapabilities(): ProviderCapabilities {
    return {
      embedding: true,
      generation: true,
      reranking: true,
      maxBatchSize: 96,
      maxInputTokens: 128_000,
      maxOutputTokens: 4_096,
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
      throw new ProviderError(
        'Provider not initialized. Call initialize() first.',
        'cohere'
      );
    }
  }

  private resolveEmbedInputType(inputType?: 'document' | 'query'): string {
    if (inputType === 'query') {
      return 'search_query';
    }
    if (inputType === 'document') {
      return 'search_document';
    }
    return this.config.inputType || 'search_document';
  }

  private extractEmbeddings(response: any): number[][] {
    if (Array.isArray(response.embeddings)) {
      return response.embeddings;
    }

    if (response.embeddings && Array.isArray(response.embeddings.float)) {
      return response.embeddings.float;
    }

    return [];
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

  private buildUsage(startTime: number, response: any): UsageStats {
    const inputTokens = response?.meta?.tokens?.inputTokens;
    const outputTokens = response?.meta?.tokens?.outputTokens;

    return {
      inputTokens,
      outputTokens,
      latencyMs: Date.now() - startTime,
    };
  }

  private mapError(error: unknown): ProviderError {
    if (error instanceof CohereTimeoutError) {
      return new NetworkError('cohere', error.message, error);
    }

    if (error instanceof CohereError) {
      const status = error.statusCode;
      const message = error.message || 'Cohere request failed';

      if (status === 400 || status === 422) {
        return new InvalidRequestError('cohere', message, error);
      }

      if (status === 401 || status === 403) {
        return new AuthenticationError('cohere', message, error);
      }

      if (status === 429) {
        return new RateLimitError('cohere', message, undefined, error);
      }

      if (status !== undefined && status >= 500) {
        return new NetworkError('cohere', message, error);
      }

      return new ProviderError(message, 'cohere', error);
    }

    return new ProviderError(
      error instanceof Error ? error.message : 'Cohere request failed',
      'cohere',
      error instanceof Error ? error : undefined
    );
  }
}

export async function createCohereProvider(
  config: ProviderConfig
): Promise<LLMProvider> {
  if (config.type !== 'cohere') {
    throw new Error(`Invalid config type '${config.type}' for Cohere provider`);
  }

  return new CohereProvider(config as CohereProviderConfig);
}
