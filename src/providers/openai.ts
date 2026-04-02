/**
 * OpenAI provider implementation.
 */

import OpenAI from 'openai';
import type {
  EmbedOptions,
  EmbeddingResponse,
  GenerateOptions,
  GenerationResponse,
  LLMProvider,
  OpenAIProviderConfig,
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
  UnsupportedOperationError,
} from './base.js';
import {
  QUERY_EXPANSION_PROMPT,
  buildQueryExpansionPrompt,
  filterExpansionsByRelevance,
  parseQueryExpansion,
  type QueryExpansion,
} from './prompts/query-expansion.js';
import { CircuitBreaker, withRetry } from './resilience.js';
import { estimateCost, trackUsage } from './usage.js';

type OpenAIApiError = {
  status?: number;
  message?: string;
  headers?: Record<string, string | null | undefined>;
};

export class OpenAIProvider implements LLMProvider {
  readonly type = 'openai' as const;
  readonly config: OpenAIProviderConfig;

  private client: OpenAI;
  private initialized = false;
  private lastSuccess?: Date;
  private lastError?: Date;
  private errorCount = 0;
  private latencies: number[] = [];
  private breaker = new CircuitBreaker();

  constructor(config: OpenAIProviderConfig, client?: OpenAI) {
    if (!config.apiKey) {
      throw new AuthenticationError('openai', 'OpenAI provider requires an API key');
    }

    this.config = config;
    this.client =
      client ||
      new OpenAI({
        apiKey: config.apiKey,
        baseURL: config.endpoint,
        organization: config.organization,
        timeout: config.timeout ?? 30_000,
        maxRetries: config.maxRetries ?? 2,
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
    const model = (options as { model?: string } | undefined)?.model || this.config.model;

    try {
      const response = await this.breaker.execute(() =>
        withRetry(
          () => this.client.embeddings.create({
            model,
            input,
            encoding_format: 'float',
            dimensions: options?.dimensions,
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      const usage = this.buildUsage(
        startTime,
        response.usage?.prompt_tokens,
        undefined,
        this.estimateEmbeddingCost(model, response.usage?.prompt_tokens)
      );

      this.trackTiming(startTime, true);

      trackUsage({
        provider: 'openai',
        role: 'embedding',
        model,
        operation: 'embed',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimatedCostUsd: usage.estimatedCost,
      });

      return {
        embeddings: response.data.map((item) => item.embedding),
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
          () => this.client.chat.completions.create({
            model,
            messages: [
              ...(options?.systemPrompt
                ? [{ role: 'system' as const, content: options.systemPrompt }]
                : []),
              { role: 'user' as const, content: prompt },
            ],
            max_tokens: options?.maxTokens,
            temperature: options?.temperature,
            top_p: options?.topP,
            stop: options?.stopSequences,
            ...options?.extra,
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      const choice = response.choices[0];
      const content = choice?.message?.content;
      const text = typeof content === 'string' ? content : '';

      const usage = this.buildUsage(
        startTime,
        response.usage?.prompt_tokens,
        response.usage?.completion_tokens,
        this.estimateGenerationCost(
          model,
          response.usage?.prompt_tokens,
          response.usage?.completion_tokens
        )
      );

      this.trackTiming(startTime, true);

      trackUsage({
        provider: 'openai',
        role: 'generation',
        model,
        operation: 'generate',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimatedCostUsd: usage.estimatedCost,
      });

      return {
        text,
        model,
        usage,
        finishReason: choice?.finish_reason || undefined,
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  async rerank(
    _query: string,
    _items: RerankItem[],
    _options?: RerankOptions
  ): Promise<RerankResponse> {
    throw new UnsupportedOperationError(
      'openai',
      'reranking',
      'OpenAI provider does not support reranking. Use Cohere or LlamaCpp for reranking.'
    );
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

  getCapabilities(): ProviderCapabilities {
    return {
      embedding: true,
      generation: true,
      reranking: false,
      maxBatchSize: 2048,
      maxInputTokens: 128_000,
      maxOutputTokens: 16_384,
    };
  }

  /**
   * Provider-specific helper for query expansion.
   */
  async expandQuery(
    query: string,
    options?: {
      context?: string;
      intent?: string;
      model?: string;
      maxTokens?: number;
      temperature?: number;
    }
  ): Promise<QueryExpansion[]> {
    this.assertInitialized();

    const startTime = Date.now();
    const model = options?.model || this.config.model;

    try {
      const response = await this.breaker.execute(() =>
        withRetry(
          () => this.client.chat.completions.create({
            model,
            messages: [
              { role: 'system', content: QUERY_EXPANSION_PROMPT },
              {
                role: 'user',
                content: buildQueryExpansionPrompt(query, {
                  context: options?.context,
                  intent: options?.intent,
                }),
              },
            ],
            max_tokens: options?.maxTokens ?? 1024,
            temperature: options?.temperature ?? 0.4,
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      const content = response.choices[0]?.message?.content;
      const raw = typeof content === 'string' ? content : '';
      const parsed = parseQueryExpansion(raw);
      const filtered = filterExpansionsByRelevance(query, parsed);

      this.trackTiming(startTime, true);

      trackUsage({
        provider: 'openai',
        role: 'generation',
        model,
        operation: 'generate',
        inputTokens: response.usage?.prompt_tokens,
        outputTokens: response.usage?.completion_tokens,
        estimatedCostUsd: estimateCost(
          'openai',
          model,
          response.usage?.prompt_tokens || 0,
          response.usage?.completion_tokens || 0
        ),
      });

      return filtered;
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  private assertInitialized(): void {
    if (!this.initialized) {
      throw new ProviderError(
        'Provider not initialized. Call initialize() first.',
        'openai'
      );
    }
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

  private buildUsage(
    startTime: number,
    inputTokens?: number,
    outputTokens?: number,
    estimatedCost?: number
  ): UsageStats {
    return {
      inputTokens,
      outputTokens,
      estimatedCost,
      latencyMs: Date.now() - startTime,
    };
  }

  private mapError(error: unknown): ProviderError {
    const apiError = error as OpenAIApiError;
    const message = apiError?.message || 'OpenAI request failed';
    const status = apiError?.status;

    if (status === 400) {
      return new InvalidRequestError('openai', message, this.asError(error));
    }

    if (status === 401 || status === 403) {
      return new AuthenticationError('openai', message, this.asError(error));
    }

    if (status === 429) {
      const retryAfterRaw = apiError?.headers?.['retry-after'];
      const retryAfter = retryAfterRaw ? Number(retryAfterRaw) : undefined;
      return new RateLimitError('openai', message, retryAfter, this.asError(error));
    }

    if (status !== undefined && status >= 500) {
      return new NetworkError('openai', message, this.asError(error));
    }

    if (this.asError(error)?.name === 'AbortError') {
      return new NetworkError('openai', 'Request timed out', this.asError(error));
    }

    return new ProviderError(message, 'openai', this.asError(error));
  }

  private asError(error: unknown): Error | undefined {
    return error instanceof Error ? error : undefined;
  }

  private estimateEmbeddingCost(model: string, inputTokens?: number): number | undefined {
    if (!inputTokens) {
      return undefined;
    }

    const ratesPer1MTokens: Record<string, number> = {
      'text-embedding-3-small': 0.02,
      'text-embedding-3-large': 0.13,
    };

    const rate = ratesPer1MTokens[model];
    if (rate === undefined) {
      return undefined;
    }

    return (inputTokens / 1_000_000) * rate;
  }

  private estimateGenerationCost(
    model: string,
    inputTokens?: number,
    outputTokens?: number
  ): number | undefined {
    if (inputTokens === undefined && outputTokens === undefined) {
      return undefined;
    }

    const ratesPer1MTokens: Record<string, { input: number; output: number }> = {
      'gpt-4o-mini': { input: 0.15, output: 0.6 },
    };

    const rates = ratesPer1MTokens[model];
    if (!rates) {
      return undefined;
    }

    const inputCost = ((inputTokens || 0) / 1_000_000) * rates.input;
    const outputCost = ((outputTokens || 0) / 1_000_000) * rates.output;
    return inputCost + outputCost;
  }
}

export async function createOpenAIProvider(
  config: ProviderConfig
): Promise<LLMProvider> {
  if (config.type !== 'openai') {
    throw new Error(`Invalid config type '${config.type}' for OpenAI provider`);
  }

  return new OpenAIProvider(config as OpenAIProviderConfig);
}
