import {
  GoogleGenerativeAI,
  GoogleGenerativeAIAbortError,
  GoogleGenerativeAIFetchError,
  TaskType,
} from '@google/generative-ai';
import type {
  EmbedOptions,
  EmbeddingResponse,
  GeminiProviderConfig,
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
  UnsupportedOperationError,
} from './base.js';
import { CircuitBreaker, withRetry } from './resilience.js';
import { estimateCost, trackUsage } from './usage.js';

type GeminiClient = Pick<GoogleGenerativeAI, 'getGenerativeModel'>;

const TASK_TYPE_MAP: Record<
  NonNullable<GeminiProviderConfig['taskType']>,
  TaskType
> = {
  RETRIEVAL_QUERY: TaskType.RETRIEVAL_QUERY,
  RETRIEVAL_DOCUMENT: TaskType.RETRIEVAL_DOCUMENT,
  SEMANTIC_SIMILARITY: TaskType.SEMANTIC_SIMILARITY,
  CLASSIFICATION: TaskType.CLASSIFICATION,
  CLUSTERING: TaskType.CLUSTERING,
};

export class GeminiProvider implements LLMProvider {
  readonly type = 'gemini' as const;
  readonly config: GeminiProviderConfig;

  private client: GeminiClient;
  private initialized = false;
  private lastSuccess?: Date;
  private lastError?: Date;
  private errorCount = 0;
  private latencies: number[] = [];
  private breaker = new CircuitBreaker();

  constructor(config: GeminiProviderConfig, client?: GeminiClient) {
    if (!config.apiKey) {
      throw new AuthenticationError('gemini', 'Gemini provider requires an API key');
    }

    this.config = config;
    this.client = client || new GoogleGenerativeAI(config.apiKey);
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
    const taskType = this.resolveTaskType(options?.inputType);
    const dimensions = options?.dimensions ?? this.config.outputDimensionality;

    try {
      const embeddingModel = this.client.getGenerativeModel({
        model,
      });

      const response = await this.breaker.execute(() =>
        withRetry(
          () =>
            embeddingModel.batchEmbedContents({
              requests: input.map((text) => ({
                content: {
                  role: 'user',
                  parts: [{ text }],
                },
                taskType,
              })),
            }),
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      const embeddings = response.embeddings.map((item) =>
        this.applyDimensions(item.values, dimensions)
      );
      const estimatedInputTokens = estimateTokens(input);

      this.trackTiming(startTime, true);

      trackUsage({
        provider: 'gemini',
        role: 'embedding',
        model,
        operation: 'embed',
        inputTokens: estimatedInputTokens,
        estimatedCostUsd: estimateCost('gemini', model, estimatedInputTokens, 0),
      });

      return {
        embeddings,
        model,
        usage: this.buildUsage(
          startTime,
          estimatedInputTokens,
          undefined,
          estimateCost('gemini', model, estimatedInputTokens, 0)
        ),
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw this.mapError(error);
    }
  }

  async generate(
    _prompt: string,
    _options?: GenerateOptions
  ): Promise<GenerationResponse> {
    throw new UnsupportedOperationError(
      'gemini',
      'generation',
      'Gemini provider does not support generation in QMD. Use OpenAI, Anthropic, Cohere, or LlamaCpp for generation.'
    );
  }

  async rerank(
    _query: string,
    _items: RerankItem[],
    _options?: RerankOptions
  ): Promise<RerankResponse> {
    throw new UnsupportedOperationError(
      'gemini',
      'reranking',
      'Gemini provider does not support reranking. Use Cohere, Voyage, or LlamaCpp for reranking.'
    );
  }

  getCapabilities(): ProviderCapabilities {
    return {
      embedding: true,
      generation: false,
      reranking: false,
      maxBatchSize: 100,
      maxInputTokens: 2_048,
      embeddingDimensions: this.config.outputDimensionality,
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

  private resolveTaskType(inputType?: EmbedOptions['inputType']): TaskType {
    if (inputType === 'query') {
      return TaskType.RETRIEVAL_QUERY;
    }

    if (inputType === 'document') {
      return TaskType.RETRIEVAL_DOCUMENT;
    }

    if (this.config.taskType) {
      return TASK_TYPE_MAP[this.config.taskType];
    }

    return TaskType.RETRIEVAL_DOCUMENT;
  }

  private applyDimensions(values: number[], dimensions?: number): number[] {
    if (!dimensions) {
      return values;
    }

    if (dimensions <= 0) {
      throw new InvalidRequestError(
        'gemini',
        `Invalid output dimensionality '${dimensions}'. Must be a positive integer.`
      );
    }

    if (!Number.isInteger(dimensions)) {
      throw new InvalidRequestError(
        'gemini',
        `Invalid output dimensionality '${dimensions}'. Must be an integer.`
      );
    }

    if (dimensions > values.length) {
      throw new InvalidRequestError(
        'gemini',
        `Requested dimensionality ${dimensions} exceeds model output size ${values.length}.`
      );
    }

    return values.slice(0, dimensions);
  }

  private assertInitialized(): void {
    if (!this.initialized) {
      throw new ProviderError('Provider not initialized. Call initialize() first.', 'gemini');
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
    if (error instanceof GoogleGenerativeAIFetchError) {
      if (error.status === 400) {
        return new InvalidRequestError('gemini', error.message, error);
      }

      if (error.status === 401 || error.status === 403) {
        return new AuthenticationError('gemini', error.message, error);
      }

      if (error.status === 429) {
        return new RateLimitError('gemini', error.message, undefined, error);
      }

      if (error.status !== undefined && error.status >= 500) {
        return new NetworkError('gemini', error.message, error);
      }

      return new ProviderError(error.message, 'gemini', error);
    }

    if (error instanceof GoogleGenerativeAIAbortError) {
      return new NetworkError('gemini', 'Request timed out', error);
    }

    if (error instanceof Error) {
      return new ProviderError(error.message, 'gemini', error);
    }

    return new ProviderError('Gemini request failed', 'gemini');
  }
}

function estimateTokens(input: string[]): number {
  return input.reduce((sum, text) => sum + Math.ceil(text.length / 4), 0);
}

export async function createGeminiProvider(config: ProviderConfig): Promise<LLMProvider> {
  if (config.type !== 'gemini') {
    throw new Error(`Invalid config type '${config.type}' for Gemini provider`);
  }

  return new GeminiProvider(config as GeminiProviderConfig);
}
