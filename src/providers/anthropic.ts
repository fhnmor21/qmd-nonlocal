import Anthropic, {
  APIConnectionError,
  APIConnectionTimeoutError,
  AuthenticationError as AnthropicAuthenticationError,
  BadRequestError,
  RateLimitError as AnthropicRateLimitError,
} from '@anthropic-ai/sdk';
import type {
  AnthropicProviderConfig,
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

type AnthropicLikeClient = {
  messages: {
    create: (...args: any[]) => Promise<any>;
  };
};

export class AnthropicProvider implements LLMProvider {
  readonly type = 'anthropic' as const;
  readonly config: AnthropicProviderConfig;

  private client: AnthropicLikeClient;
  private initialized = false;
  private lastSuccess?: Date;
  private lastError?: Date;
  private errorCount = 0;
  private latencies: number[] = [];
  private breaker = new CircuitBreaker();

  constructor(config: AnthropicProviderConfig, client?: AnthropicLikeClient) {
    if (!config.apiKey) {
      throw new AuthenticationError('anthropic', 'Anthropic provider requires an API key');
    }

    this.config = config;
    this.client =
      client ||
      new Anthropic({
        apiKey: config.apiKey,
        baseURL: config.endpoint,
        timeout: config.timeout,
        maxRetries: config.maxRetries,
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

  async embed(_texts: string | string[], _options?: EmbedOptions): Promise<EmbeddingResponse> {
    throw new UnsupportedOperationError(
      'anthropic',
      'embedding',
      'Anthropic does not support embeddings. Use OpenAI, Cohere, Voyage, or LlamaCpp.'
    );
  }

  async generate(prompt: string, options?: GenerateOptions): Promise<GenerationResponse> {
    this.assertInitialized();

    const startTime = Date.now();
    const model = (options?.extra?.model as string | undefined) || this.config.model;

    try {
      const response = await this.breaker.execute(() =>
        withRetry(
          () => this.client.messages.create({
            model,
            max_tokens: options?.maxTokens ?? 1024,
            temperature: options?.temperature,
            top_p: options?.topP,
            stop_sequences: options?.stopSequences,
            system: options?.systemPrompt,
            messages: [{ role: 'user', content: prompt }],
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      const text = (response.content || [])
        .filter((block: any) => block?.type === 'text')
        .map((block: any) => block.text)
        .join('\n');

      this.trackTiming(startTime, true);

      trackUsage({
        provider: 'anthropic',
        role: 'generation',
        model,
        operation: 'generate',
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
        estimatedCostUsd: estimateCost(
          'anthropic',
          model,
          response.usage?.input_tokens || 0,
          response.usage?.output_tokens || 0
        ),
      });

      return {
        text,
        model,
        usage: {
          inputTokens: response.usage?.input_tokens,
          outputTokens: response.usage?.output_tokens,
          latencyMs: Date.now() - startTime,
        },
        finishReason: response.stop_reason || undefined,
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  async rerank(_query: string, _items: RerankItem[], _options?: RerankOptions): Promise<RerankResponse> {
    throw new UnsupportedOperationError(
      'anthropic',
      'reranking',
      'Anthropic does not support reranking. Use Cohere, Voyage, or LlamaCpp for reranking.'
    );
  }

  getCapabilities(): ProviderCapabilities {
    return {
      embedding: false,
      generation: true,
      reranking: false,
      maxInputTokens: 200_000,
      maxOutputTokens: 8_192,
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
      throw new ProviderError('Provider not initialized. Call initialize() first.', 'anthropic');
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

  private mapError(error: unknown): ProviderError {
    if (error instanceof AnthropicAuthenticationError) {
      return new AuthenticationError('anthropic', error.message, error);
    }

    if (error instanceof AnthropicRateLimitError) {
      return new RateLimitError('anthropic', error.message, undefined, error);
    }

    if (error instanceof BadRequestError) {
      return new InvalidRequestError('anthropic', error.message, error);
    }

    if (error instanceof APIConnectionError || error instanceof APIConnectionTimeoutError) {
      return new NetworkError('anthropic', error.message, error);
    }

    return new ProviderError(
      error instanceof Error ? error.message : 'Anthropic request failed',
      'anthropic',
      error instanceof Error ? error : undefined
    );
  }
}

export async function createAnthropicProvider(config: ProviderConfig): Promise<LLMProvider> {
  if (config.type !== 'anthropic') {
    throw new Error(`Invalid config type '${config.type}' for Anthropic provider`);
  }

  return new AnthropicProvider(config as AnthropicProviderConfig);
}
