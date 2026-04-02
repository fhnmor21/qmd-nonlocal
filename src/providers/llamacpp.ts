/**
 * LlamaCpp provider - wraps node-llama-cpp for local GGUF models
 * 
 * This provider maintains backward compatibility with the existing LlamaCpp class
 * while implementing the new LLMProvider interface.
 */

import type {
  LLMProvider,
  ProviderType,
  LlamaCppProviderConfig,
  ProviderConfig,
  EmbeddingResponse,
  GenerationResponse,
  RerankResponse,
  RerankItem,
  EmbedOptions,
  GenerateOptions,
  RerankOptions,
  ProviderCapabilities,
  ProviderHealth,
  UsageStats,
} from './base.js';
import {
  ProviderError,
  InitializationError,
  UnsupportedOperationError,
} from './base.js';

// Import the existing LlamaCpp class (we'll delegate to it)
import { LlamaCpp as LlamaCppImpl } from '../llm.js';
import type { 
  EmbedOptions as LlamaCppEmbedOptions,
  GenerateOptions as LlamaCppGenerateOptions,
  RerankOptions as LlamaCppRerankOptions,
  RerankDocument,
} from '../llm.js';

/**
 * LlamaCpp provider implementation
 * 
 * This is a thin wrapper around the existing LlamaCpp class to implement
 * the LLMProvider interface. We delegate most work to the existing implementation.
 */
export class LlamaCppProvider implements LLMProvider {
  readonly type: ProviderType = 'llamacpp';
  readonly config: LlamaCppProviderConfig;
  
  private impl: LlamaCppImpl;
  private initialized = false;
  private lastSuccess?: Date;
  private lastError?: Date;
  private errorCount = 0;
  private latencies: number[] = [];

  constructor(config: LlamaCppProviderConfig) {
    this.config = config;
    
    // Convert new config format to legacy LlamaCpp config
    this.impl = new LlamaCppImpl({
      embedModel: config.model, // Can be overridden per role
      modelCacheDir: process.env.QMD_MODEL_CACHE_DIR,
      expandContextSize: config.contextSize,
    });
  }

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    try {
      // The existing LlamaCpp class uses lazy initialization,
      // so we just mark as initialized. Models will be loaded on first use.
      this.initialized = true;
    } catch (error) {
      throw new InitializationError(
        'llamacpp',
        `Failed to initialize LlamaCpp provider: ${error}`,
        error instanceof Error ? error : undefined
      );
    }
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  async dispose(): Promise<void> {
    if (!this.initialized) {
      return;
    }

    try {
      await this.impl.dispose();
      this.initialized = false;
    } catch (error) {
      throw new ProviderError(
        `Failed to dispose LlamaCpp provider: ${error}`,
        'llamacpp',
        error instanceof Error ? error : undefined
      );
    }
  }

  /**
   * Track operation timing for health metrics
   */
  private trackTiming(startTime: number, success: boolean): void {
    const latency = Date.now() - startTime;
    this.latencies.push(latency);
    
    // Keep only last 100 latencies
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

  async embed(
    texts: string | string[],
    options?: EmbedOptions
  ): Promise<EmbeddingResponse> {
    if (!this.initialized) {
      throw new ProviderError(
        'Provider not initialized. Call initialize() first.',
        'llamacpp'
      );
    }

    const startTime = Date.now();
    const textsArray = Array.isArray(texts) ? texts : [texts];

    try {
      // Use batch embedding for efficiency
      const results = await this.impl.embedBatch(textsArray);
      
      // Convert results to our format
      const embeddings: number[][] = [];
      for (const result of results) {
        if (result === null) {
          throw new ProviderError(
            'Embedding failed for one or more texts',
            'llamacpp'
          );
        }
        embeddings.push(result.embedding);
      }

      this.trackTiming(startTime, true);

      return {
        embeddings,
        model: this.config.model || 'default',
        usage: {
          latencyMs: Date.now() - startTime,
          estimatedCost: 0, // Local models are free
        },
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw new ProviderError(
        `Embedding failed: ${error}`,
        'llamacpp',
        error instanceof Error ? error : undefined
      );
    }
  }

  async generate(
    prompt: string,
    options?: GenerateOptions
  ): Promise<GenerationResponse> {
    if (!this.initialized) {
      throw new ProviderError(
        'Provider not initialized. Call initialize() first.',
        'llamacpp'
      );
    }

    const startTime = Date.now();

    try {
      // Convert options to legacy format
      const legacyOptions: LlamaCppGenerateOptions = {
        maxTokens: options?.maxTokens,
        temperature: options?.temperature,
        // topP and topK are handled internally by LlamaCpp
      };

      const result = await this.impl.generate(prompt, legacyOptions);

      if (result === null) {
        throw new ProviderError('Generation failed', 'llamacpp');
      }

      this.trackTiming(startTime, true);

      return {
        text: result.text,
        model: this.config.model || result.model || 'default',
        usage: {
          latencyMs: Date.now() - startTime,
          estimatedCost: 0, // Local models are free
        },
        finishReason: result.done ? 'stop' : 'length',
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw new ProviderError(
        `Generation failed: ${error}`,
        'llamacpp',
        error instanceof Error ? error : undefined
      );
    }
  }

  async rerank(
    query: string,
    items: RerankItem[],
    options?: RerankOptions
  ): Promise<RerankResponse> {
    if (!this.initialized) {
      throw new ProviderError(
        'Provider not initialized. Call initialize() first.',
        'llamacpp'
      );
    }

    const startTime = Date.now();

    try {
      // Convert items to legacy RerankDocument format
      const documents: RerankDocument[] = items.map((item) => ({
        id: item.id,
        text: item.text,
      }));

      // Convert options to legacy format
      const legacyOptions: LlamaCppRerankOptions = {
        topK: options?.topK,
      };

      const result = await this.impl.rerank(query, documents, legacyOptions);

      this.trackTiming(startTime, true);

      // Convert result to new format
      return {
        results: result.ranked.map((item, index) => ({
          id: item.id,
          score: item.score,
          index: items.findIndex((i) => i.id === item.id),
        })),
        model: this.config.model || result.model || 'default',
        usage: {
          latencyMs: Date.now() - startTime,
          estimatedCost: 0, // Local models are free
        },
      };
    } catch (error) {
      this.trackTiming(startTime, false);
      throw new ProviderError(
        `Reranking failed: ${error}`,
        'llamacpp',
        error instanceof Error ? error : undefined
      );
    }
  }

  getCapabilities(): ProviderCapabilities {
    return {
      embedding: true,
      generation: true,
      reranking: true,
      maxBatchSize: null, // No hard limit
      maxInputTokens: this.config.contextSize || 2048,
      maxOutputTokens: 4096,
      embeddingDimensions: undefined, // Model-dependent
    };
  }

  async getHealth(): Promise<ProviderHealth> {
    const avgLatency =
      this.latencies.length > 0
        ? this.latencies.reduce((a, b) => a + b, 0) / this.latencies.length
        : undefined;

    return {
      healthy: this.initialized && this.errorCount === 0,
      message:
        this.errorCount > 0
          ? `${this.errorCount} recent errors`
          : 'Operational',
      lastSuccess: this.lastSuccess,
      lastError: this.lastError,
      errorCount: this.errorCount,
      avgLatencyMs: avgLatency,
    };
  }

  /**
   * Get access to the underlying LlamaCpp implementation
   * (for backward compatibility with existing code)
   */
  getImplementation(): LlamaCppImpl {
    return this.impl;
  }
}

/**
 * Factory function for creating LlamaCpp provider instances
 * This is registered with the provider factory.
 */
export async function createLlamaCppProvider(
  config: ProviderConfig
): Promise<LLMProvider> {
  if (config.type !== 'llamacpp') {
    throw new Error(
      `Invalid config type '${config.type}' for LlamaCpp provider`
    );
  }

  return new LlamaCppProvider(config as LlamaCppProviderConfig);
}
