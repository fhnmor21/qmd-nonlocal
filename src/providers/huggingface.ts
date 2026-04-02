import {
  InferenceClient,
  InferenceClientInputError,
  InferenceClientProviderApiError,
} from '@huggingface/inference';
import type {
  EmbedOptions,
  EmbeddingResponse,
  GenerateOptions,
  GenerationResponse,
  HuggingFaceProviderConfig,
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

type HuggingFaceLikeClient = {
  featureExtraction: (...args: any[]) => Promise<any>;
  chatCompletion: (...args: any[]) => Promise<any>;
};

export class HuggingFaceProvider implements LLMProvider {
  readonly type = 'huggingface' as const;
  readonly config: HuggingFaceProviderConfig;

  private client: HuggingFaceLikeClient;
  private initialized = false;
  private lastSuccess?: Date;
  private lastError?: Date;
  private errorCount = 0;
  private latencies: number[] = [];
  private breaker = new CircuitBreaker();

  constructor(config: HuggingFaceProviderConfig, client?: HuggingFaceLikeClient) {
    if (!config.apiKey) {
      throw new AuthenticationError('huggingface', 'HuggingFace provider requires an API key');
    }

    this.config = config;
    this.client =
      client ||
      new InferenceClient(config.apiKey, {
        endpointUrl: config.endpoint,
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

  async embed(texts: string | string[], options?: EmbedOptions): Promise<EmbeddingResponse> {
    this.assertInitialized();

    const startTime = Date.now();
    const input = Array.isArray(texts) ? texts : [texts];
    const model = (options as { model?: string } | undefined)?.model || this.config.model;

    try {
      const response = await this.breaker.execute(() =>
        withRetry(
          () => this.client.featureExtraction({
            model,
            inputs: input,
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      const embeddings = normalizeEmbeddings(response, input.length);
      this.trackTiming(startTime, true);

      trackUsage({
        provider: 'huggingface',
        role: 'embedding',
        model,
        operation: 'embed',
      });

      return {
        embeddings,
        model,
        usage: {
          latencyMs: Date.now() - startTime,
        },
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  async generate(prompt: string, options?: GenerateOptions): Promise<GenerationResponse> {
    this.assertInitialized();

    const startTime = Date.now();
    const model = (options?.extra?.model as string | undefined) || this.config.model;

    try {
      const response = await this.breaker.execute(() =>
        withRetry(
          () => this.client.chatCompletion({
            model,
            messages: [
              ...(options?.systemPrompt ? [{ role: 'system' as const, content: options.systemPrompt }] : []),
              { role: 'user' as const, content: prompt },
            ],
            max_tokens: options?.maxTokens,
            temperature: options?.temperature,
            top_p: options?.topP,
          }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      const text = response?.choices?.[0]?.message?.content || '';
      this.trackTiming(startTime, true);

      trackUsage({
        provider: 'huggingface',
        role: 'generation',
        model,
        operation: 'generate',
        inputTokens: response?.usage?.prompt_tokens,
        outputTokens: response?.usage?.completion_tokens,
        estimatedCostUsd: estimateCost(
          'huggingface',
          model,
          response?.usage?.prompt_tokens || 0,
          response?.usage?.completion_tokens || 0
        ),
      });

      return {
        text,
        model,
        usage: {
          inputTokens: response?.usage?.prompt_tokens,
          outputTokens: response?.usage?.completion_tokens,
          latencyMs: Date.now() - startTime,
        },
        finishReason: response?.choices?.[0]?.finish_reason || undefined,
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  async rerank(_query: string, _items: RerankItem[], _options?: RerankOptions): Promise<RerankResponse> {
    throw new UnsupportedOperationError(
      'huggingface',
      'reranking',
      'HuggingFace provider does not provide reranking in this integration.'
    );
  }

  getCapabilities(): ProviderCapabilities {
    return {
      embedding: true,
      generation: true,
      reranking: false,
      maxInputTokens: 32_000,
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
      throw new ProviderError('Provider not initialized. Call initialize() first.', 'huggingface');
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
    if (error instanceof InferenceClientInputError) {
      return new InvalidRequestError('huggingface', error.message, error);
    }

    if (error instanceof InferenceClientProviderApiError) {
      const status = error.httpResponse?.status;
      if (status === 401 || status === 403) {
        return new AuthenticationError('huggingface', error.message, error);
      }
      if (status === 429) {
        return new RateLimitError('huggingface', error.message, undefined, error);
      }
      if (status && status >= 500) {
        return new NetworkError('huggingface', error.message, error);
      }
      return new ProviderError(error.message, 'huggingface', error);
    }

    return new ProviderError(
      error instanceof Error ? error.message : 'HuggingFace request failed',
      'huggingface',
      error instanceof Error ? error : undefined
    );
  }
}

function normalizeEmbeddings(raw: any, expectedCount: number): number[][] {
  if (!Array.isArray(raw)) {
    throw new ProviderError('Invalid HuggingFace embedding response shape', 'huggingface');
  }

  if (raw.length === 0) {
    return [];
  }

  if (typeof raw[0] === 'number') {
    return [raw as number[]];
  }

  if (Array.isArray(raw[0]) && typeof raw[0][0] === 'number') {
    if (raw.length === expectedCount) {
      return raw as number[][];
    }

    return (raw as number[][]).slice(0, expectedCount);
  }

  if (Array.isArray(raw[0]) && Array.isArray(raw[0][0])) {
    return (raw as number[][][]).map((item) => item[0] || []).slice(0, expectedCount);
  }

  throw new ProviderError('Unsupported HuggingFace embedding output format', 'huggingface');
}

export async function createHuggingFaceProvider(config: ProviderConfig): Promise<LLMProvider> {
  if (config.type !== 'huggingface') {
    throw new Error(`Invalid config type '${config.type}' for HuggingFace provider`);
  }

  return new HuggingFaceProvider(config as HuggingFaceProviderConfig);
}
