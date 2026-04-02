# Google Gemini Provider - Implementation Plan

## Overview

This document outlines the detailed plan to add Google Gemini as a provider option for embeddings in QMD. Gemini will support **embedding operations only** (no generation or reranking), using the Google AI SDK.

**Gemini Embedding Models:**
- `text-embedding-004` - Latest text embedding model (768 dimensions)
- `embedding-001` - Previous generation embedding model (768 dimensions)

**API Documentation:** https://ai.google.dev/gemini-api/docs/embeddings

---

## Timeline and Effort

**Total Estimated Effort:** 8-10 hours  
**Priority:** Medium  
**Target Phase:** Post Phase 6 (Optional Enhancement)

---

## Task Breakdown

### Task G.1: Install Google AI SDK Dependencies

**Priority:** High  
**Estimated effort:** 0.5 hours  
**Files:**
- `package.json` (MODIFY)

**Actions:**

1. Install the Google AI SDK:
   ```bash
   bun add @google/generative-ai
   ```

2. Verify installation:
   ```bash
   bun run build
   ```

**Notes:**
- The `@google/generative-ai` package includes TypeScript types
- No separate `@types/*` package needed
- Package size: ~150KB (minimal impact)

**Acceptance Criteria:**
- [ ] `@google/generative-ai` package installed and in `package.json`
- [ ] TypeScript types available
- [ ] Build succeeds without errors

**Dependencies:** None

---

### Task G.2: Update Base Provider Types

**Priority:** High  
**Estimated effort:** 1 hour  
**Files:**
- `src/providers/base.ts` (MODIFY)

**Actions:**

1. Add `'gemini'` to the `ProviderType` union (line 13):
   ```typescript
   export type ProviderType = 
     | 'llamacpp'      // Local GGUF models via node-llama-cpp
     | 'openai'        // OpenAI API (embeddings, generation)
     | 'cohere'        // Cohere API (embeddings, generation, reranking)
     | 'anthropic'     // Anthropic API (generation only)
     | 'huggingface'   // HuggingFace Inference API
     | 'voyage'        // Voyage API (embeddings, reranking)
     | 'gemini';       // Google Gemini API (embeddings only)
   ```

2. Add `GeminiProviderConfig` interface after `VoyageProviderConfig` (around line 165):
   ```typescript
   /**
    * Google Gemini provider configuration
    */
   export interface GeminiProviderConfig extends BaseProviderConfig {
     type: 'gemini';
     
     /**
      * Model name (e.g., 'text-embedding-004', 'embedding-001')
      */
     model: string;

     /**
      * Output dimensionality (optional, model default if not specified)
      * Only supported on text-embedding-004 and newer models
      */
     outputDimensionality?: number;

     /**
      * Task type hint for embeddings (optional)
      * - 'RETRIEVAL_QUERY': Query in a search/retrieval setting
      * - 'RETRIEVAL_DOCUMENT': Document in a search/retrieval setting  
      * - 'SEMANTIC_SIMILARITY': Semantic text similarity
      * - 'CLASSIFICATION': Text classification
      * - 'CLUSTERING': Text clustering
      */
     taskType?: 'RETRIEVAL_QUERY' | 'RETRIEVAL_DOCUMENT' | 'SEMANTIC_SIMILARITY' | 'CLASSIFICATION' | 'CLUSTERING';
   }
   ```

3. Update the `ProviderConfig` union (around line 170):
   ```typescript
   export type ProviderConfig = 
     | LlamaCppProviderConfig
     | OpenAIProviderConfig
     | CohereProviderConfig
     | AnthropicProviderConfig
     | HuggingFaceProviderConfig
     | VoyageProviderConfig
     | GeminiProviderConfig;  // Add this line
   ```

**Notes:**
- Gemini's `taskType` parameter helps optimize embedding quality for specific use cases
- `outputDimensionality` allows reducing embedding dimensions (e.g., 256 instead of 768) for storage optimization
- Default `taskType` should be `'RETRIEVAL_DOCUMENT'` for QMD's primary use case

**Acceptance Criteria:**
- [ ] `GeminiProviderConfig` type defined with proper fields
- [ ] TypeScript strict mode passes
- [ ] JSDoc comments explain all config options
- [ ] Provider type added to union

**Dependencies:** Task G.1

---

### Task G.3: Implement Gemini Provider

**Priority:** High  
**Estimated effort:** 4 hours  
**Files:**
- `src/providers/gemini.ts` (NEW)

**Actions:**

1. Create `src/providers/gemini.ts` with full provider implementation:

```typescript
/**
 * Google Gemini provider implementation.
 * Supports embeddings only (no generation or reranking).
 */

import { GoogleGenerativeAI, TaskType } from '@google/generative-ai';
import type {
  EmbedOptions,
  EmbeddingResponse,
  GenerateOptions,
  GenerationResponse,
  GeminiProviderConfig,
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

type GeminiApiError = {
  status?: number;
  message?: string;
  statusText?: string;
};

export class GeminiProvider implements LLMProvider {
  readonly type = 'gemini' as const;
  readonly config: GeminiProviderConfig;

  private client: GoogleGenerativeAI;
  private initialized = false;
  private lastSuccess?: Date;
  private lastError?: Date;
  private errorCount = 0;
  private latencies: number[] = [];
  private breaker = new CircuitBreaker();

  constructor(config: GeminiProviderConfig) {
    if (!config.apiKey) {
      throw new AuthenticationError('gemini', 'Gemini provider requires an API key');
    }

    this.config = config;
    this.client = new GoogleGenerativeAI(config.apiKey);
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
      const embeddingModel = this.client.getGenerativeModel({ 
        model,
      });

      const taskType = this.resolveTaskType(options?.inputType);
      const outputDimensionality = this.config.outputDimensionality;

      const response = await this.breaker.execute(() =>
        withRetry(
          async () => {
            // Gemini supports batch embedding via batchEmbedContents
            const result = await embeddingModel.batchEmbedContents({
              requests: input.map(text => ({
                content: { parts: [{ text }], role: 'user' },
                taskType,
                ...(outputDimensionality ? { outputDimensionality } : {}),
              })),
            });
            return result;
          },
          {
            maxRetries: this.config.maxRetries,
          }
        )
      );

      const embeddings = response.embeddings.map((emb) => emb.values);

      // Gemini API doesn't return token counts for embeddings
      // Estimate based on input text length (rough: ~4 chars per token)
      const estimatedTokens = input.reduce((sum, text) => sum + Math.ceil(text.length / 4), 0);

      const usage = this.buildUsage(
        startTime,
        estimatedTokens,
        undefined,
        this.estimateEmbeddingCost(model, estimatedTokens)
      );

      this.trackTiming(startTime, true);

      trackUsage({
        provider: 'gemini',
        role: 'embedding',
        model,
        operation: 'embed',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimatedCostUsd: usage.estimatedCost,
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
    _prompt: string,
    _options?: GenerateOptions
  ): Promise<GenerationResponse> {
    throw new UnsupportedOperationError(
      'gemini',
      'generation',
      'Gemini provider does not support text generation in QMD. Use OpenAI, Anthropic, or Cohere for generation.'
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
      generation: false,
      reranking: false,
      maxBatchSize: 100, // Gemini supports up to 100 items per batch
      maxInputTokens: 2048, // Per text item
    };
  }

  private assertInitialized(): void {
    if (!this.initialized) {
      throw new ProviderError(
        'Provider not initialized. Call initialize() first.',
        'gemini'
      );
    }
  }

  private resolveTaskType(inputType?: EmbedOptions['inputType']): TaskType | undefined {
    // Map QMD's inputType to Gemini's TaskType
    if (inputType === 'query') {
      return TaskType.RETRIEVAL_QUERY;
    }
    if (inputType === 'document') {
      return TaskType.RETRIEVAL_DOCUMENT;
    }
    
    // Use config default or Gemini's default
    if (this.config.taskType) {
      return TaskType[this.config.taskType];
    }
    
    return TaskType.RETRIEVAL_DOCUMENT; // Default for QMD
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
    const apiError = error as GeminiApiError;
    const message = apiError?.message || 'Gemini request failed';
    const status = apiError?.status;

    if (status === 400) {
      return new InvalidRequestError('gemini', message, this.asError(error));
    }

    if (status === 401 || status === 403) {
      return new AuthenticationError('gemini', message, this.asError(error));
    }

    if (status === 429) {
      return new RateLimitError('gemini', message, undefined, this.asError(error));
    }

    if (status !== undefined && status >= 500) {
      return new NetworkError('gemini', message, this.asError(error));
    }

    if (this.asError(error)?.name === 'AbortError') {
      return new NetworkError('gemini', 'Request timed out', this.asError(error));
    }

    return new ProviderError(message, 'gemini', this.asError(error));
  }

  private asError(error: unknown): Error | undefined {
    return error instanceof Error ? error : undefined;
  }

  private estimateEmbeddingCost(model: string, inputTokens?: number): number | undefined {
    if (!inputTokens) {
      return undefined;
    }

    // Gemini pricing (as of 2024):
    // - text-embedding-004: Free tier available, paid tier pricing TBD
    // For now, return 0 for free tier models, but track usage
    const ratesPer1MTokens: Record<string, number> = {
      'text-embedding-004': 0.0, // Free tier (up to quota limits)
      'embedding-001': 0.0,       // Free tier (up to quota limits)
    };

    const rate = ratesPer1MTokens[model];
    if (rate === undefined) {
      return undefined;
    }

    return (inputTokens / 1_000_000) * rate;
  }
}

export async function createGeminiProvider(
  config: ProviderConfig
): Promise<LLMProvider> {
  if (config.type !== 'gemini') {
    throw new Error(`Invalid config type '${config.type}' for Gemini provider`);
  }

  return new GeminiProvider(config as GeminiProviderConfig);
}
```

**Key Implementation Details:**

1. **Batch Embedding Support:** Uses Gemini's `batchEmbedContents` API for efficient batch processing
2. **Task Type Mapping:** Maps QMD's `inputType` ('query' | 'document') to Gemini's `TaskType`
3. **Token Estimation:** Since Gemini doesn't return token counts for embeddings, estimate based on text length
4. **Cost Tracking:** Currently free tier, but infrastructure tracks usage for future pricing changes
5. **Error Handling:** Comprehensive error mapping with circuit breaker and retry logic
6. **Health Monitoring:** Tracks latency, success/failure rates

**Acceptance Criteria:**
- [ ] All interface methods implemented
- [ ] Embedding works for single and batch inputs
- [ ] Generation and reranking throw clear unsupported errors
- [ ] Error mapping handles all Gemini API error codes
- [ ] Health monitoring tracks metrics correctly
- [ ] TypeScript strict mode passes

**Dependencies:** Task G.2

---

### Task G.4: Register Gemini Provider in Factory

**Priority:** High  
**Estimated effort:** 0.5 hours  
**Files:**
- `src/provider-init.ts` (MODIFY)

**Actions:**

1. Add Gemini import at top of file:
   ```typescript
   import { createGeminiProvider } from './providers/gemini.js';
   ```

2. Register Gemini provider in `registerAllProviders()` function (around line 30):
   ```typescript
   export function registerAllProviders(): void {
     registerProvider('llamacpp', createLlamaCppProvider);
     registerProvider('openai', createOpenAIProvider);
     registerProvider('cohere', createCohereProvider);
     registerProvider('anthropic', createAnthropicProvider);
     registerProvider('huggingface', createHuggingFaceProvider);
     registerProvider('voyage', createVoyageProvider);
     registerProvider('gemini', createGeminiProvider);  // Add this line
   }
   ```

**Acceptance Criteria:**
- [ ] Gemini provider registered in factory
- [ ] Build succeeds
- [ ] Factory can create Gemini provider instances

**Dependencies:** Task G.3

---

### Task G.5: Update Cost Estimation Utility

**Priority:** Medium  
**Estimated effort:** 0.5 hours  
**Files:**
- `src/providers/usage.ts` (MODIFY)

**Actions:**

1. Add Gemini cost estimation to `estimateCost()` function (around line 200):
   ```typescript
   export function estimateCost(
     provider: string,
     model: string,
     inputTokens: number,
     outputTokens: number
   ): number {
     // ... existing provider cases ...
     
     if (provider === 'gemini') {
       // Gemini embeddings are currently free (up to quota)
       // text-embedding-004: Free tier
       // Future: Add paid tier pricing when available
       return 0;
     }
     
     return 0;
   }
   ```

**Notes:**
- Gemini embeddings are currently free within quota limits
- Infrastructure tracks usage even for free services for future accounting
- Will need update when Gemini announces paid tiers

**Acceptance Criteria:**
- [ ] Gemini cost estimation returns 0 for free tier
- [ ] Function handles unknown Gemini models gracefully
- [ ] Usage tracking still logs requests even with 0 cost

**Dependencies:** Task G.3

---

### Task G.6: Add Gemini Provider Tests

**Priority:** High  
**Estimated effort:** 3 hours  
**Files:**
- `test/providers/gemini.test.ts` (NEW)

**Actions:**

1. Create comprehensive test suite following the pattern of `openai.test.ts` and `voyage.test.ts`:

```typescript
import { beforeEach, describe, expect, it } from 'bun:test';
import { GeminiProvider } from '../../src/providers/gemini.js';
import type { GeminiProviderConfig } from '../../src/providers/base.js';

describe('GeminiProvider', () => {
  describe('constructor', () => {
    it('throws error if API key missing', () => {
      expect(() => new GeminiProvider({ type: 'gemini', model: 'text-embedding-004' })).toThrow(
        'API key'
      );
    });

    it('accepts valid config', () => {
      const config: GeminiProviderConfig = {
        type: 'gemini',
        model: 'text-embedding-004',
        apiKey: 'test-key',
      };
      expect(() => new GeminiProvider(config)).not.toThrow();
    });

    it('accepts optional taskType config', () => {
      const config: GeminiProviderConfig = {
        type: 'gemini',
        model: 'text-embedding-004',
        apiKey: 'test-key',
        taskType: 'SEMANTIC_SIMILARITY',
      };
      expect(() => new GeminiProvider(config)).not.toThrow();
    });

    it('accepts optional outputDimensionality config', () => {
      const config: GeminiProviderConfig = {
        type: 'gemini',
        model: 'text-embedding-004',
        apiKey: 'test-key',
        outputDimensionality: 256,
      };
      expect(() => new GeminiProvider(config)).not.toThrow();
    });
  });

  describe('capabilities', () => {
    it('reports correct capabilities', async () => {
      const provider = new GeminiProvider({
        type: 'gemini',
        model: 'text-embedding-004',
        apiKey: 'test-key',
      });

      const caps = provider.getCapabilities();
      expect(caps.embedding).toBe(true);
      expect(caps.generation).toBe(false);
      expect(caps.reranking).toBe(false);
      expect(caps.maxBatchSize).toBe(100);
    });
  });

  describe('unsupported operations', () => {
    let provider: GeminiProvider;

    beforeEach(() => {
      provider = new GeminiProvider({
        type: 'gemini',
        model: 'text-embedding-004',
        apiKey: 'test-key',
      });
    });

    it('throws on generate', async () => {
      await expect(provider.generate('test')).rejects.toThrow('does not support');
    });

    it('throws on rerank', async () => {
      await expect(provider.rerank('query', [])).rejects.toThrow('does not support');
    });
  });

  describe('health', () => {
    it('reports not initialized before initialize()', async () => {
      const provider = new GeminiProvider({
        type: 'gemini',
        model: 'text-embedding-004',
        apiKey: 'test-key',
      });

      const health = await provider.getHealth();
      expect(health.healthy).toBe(false);
      expect(health.message).toContain('Not initialized');
    });

    it('reports healthy after initialize()', async () => {
      const provider = new GeminiProvider({
        type: 'gemini',
        model: 'text-embedding-004',
        apiKey: 'test-key',
      });

      await provider.initialize();

      const health = await provider.getHealth();
      expect(health.healthy).toBe(true);
      expect(health.message).toContain('Operational');
    });
  });
});

// Integration tests (gated by API key)
describe('GeminiProvider (integration)', () => {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY;

  if (!apiKey) {
    console.log('Skipping Gemini integration tests (no GEMINI_API_KEY or GOOGLE_AI_API_KEY)');
    return;
  }

  let provider: GeminiProvider;

  beforeEach(async () => {
    provider = new GeminiProvider({
      type: 'gemini',
      model: 'text-embedding-004',
      apiKey,
    });
    await provider.initialize();
  });

  it('embeds single text successfully', async () => {
    const result = await provider.embed('Hello, world!');
    expect(result).toBeDefined();
    expect(result.embeddings).toHaveLength(1);
    expect(result.embeddings[0]).toBeInstanceOf(Array);
    expect(result.embeddings[0].length).toBe(768); // Default dimension
    expect(result.model).toBe('text-embedding-004');
    expect(result.usage?.latencyMs).toBeGreaterThan(0);
  });

  it('embeds batch of texts successfully', async () => {
    const texts = ['First text', 'Second text', 'Third text'];
    const result = await provider.embed(texts);

    expect(result.embeddings).toHaveLength(3);
    expect(result.embeddings[0]).toBeInstanceOf(Array);
    expect(result.embeddings[0].length).toBe(768);
    expect(result.usage?.inputTokens).toBeGreaterThan(0);
  });

  it('respects outputDimensionality config', async () => {
    const customProvider = new GeminiProvider({
      type: 'gemini',
      model: 'text-embedding-004',
      apiKey,
      outputDimensionality: 256,
    });
    await customProvider.initialize();

    const result = await customProvider.embed('Test text');
    expect(result.embeddings[0].length).toBe(256);
  });

  it('handles query vs document input types', async () => {
    const queryResult = await provider.embed('What is machine learning?', {
      inputType: 'query',
    });
    const docResult = await provider.embed('Machine learning is...', {
      inputType: 'document',
    });

    expect(queryResult.embeddings).toHaveLength(1);
    expect(docResult.embeddings).toHaveLength(1);
    // Embeddings should be different due to different task types
    expect(queryResult.embeddings[0]).not.toEqual(docResult.embeddings[0]);
  });

  it('handles errors gracefully', async () => {
    const badProvider = new GeminiProvider({
      type: 'gemini',
      model: 'text-embedding-004',
      apiKey: 'invalid-key-12345',
    });
    await badProvider.initialize();

    await expect(badProvider.embed('test')).rejects.toThrow();
  });

  it('tracks usage metrics', async () => {
    const result = await provider.embed(['Test 1', 'Test 2']);

    expect(result.usage).toBeDefined();
    expect(result.usage?.inputTokens).toBeGreaterThan(0);
    expect(result.usage?.latencyMs).toBeGreaterThan(0);
    expect(result.usage?.estimatedCost).toBe(0); // Free tier
  });
});
```

**Test Coverage:**

1. **Unit Tests:**
   - Constructor validation (API key required)
   - Configuration options (taskType, outputDimensionality)
   - Capabilities reporting
   - Unsupported operations (generate, rerank)
   - Health monitoring

2. **Integration Tests (API key gated):**
   - Single text embedding
   - Batch text embedding
   - Custom output dimensions
   - Query vs document input types
   - Error handling with invalid API key
   - Usage tracking

**Acceptance Criteria:**
- [ ] All unit tests pass without API key
- [ ] Integration tests pass with valid `GEMINI_API_KEY`
- [ ] Integration tests skip gracefully without API key
- [ ] Test coverage > 80% for gemini.ts
- [ ] Tests follow same pattern as other provider tests

**Dependencies:** Task G.3

---

### Task G.7: Update Documentation

**Priority:** Medium  
**Estimated effort:** 1 hour  
**Files:**
- `docs/PROVIDERS.md` (MODIFY)
- `README.md` (MODIFY)
- `docs/tasks.md` (MODIFY - add this plan as Phase 7)

**Actions:**

1. Update `docs/PROVIDERS.md`:
   ```markdown
   ## Supported Providers
   
   - `llamacpp` (local GGUF): embedding, reranking, generation
   - `openai`: embedding, generation
   - `cohere`: embedding, reranking, generation
   - `anthropic`: generation
   - `huggingface`: embedding, generation
   - `voyage`: embedding, reranking
   - `gemini`: embedding (Google AI)
   ```

2. Add Gemini configuration example:
   ```yaml
   version: 1
   providers:
     embedding:
       type: gemini
       model: text-embedding-004
       apiKey: ${GEMINI_API_KEY}
       # Optional: reduce embedding dimensions for storage efficiency
       # outputDimensionality: 256
       # Optional: specify task type
       # taskType: RETRIEVAL_DOCUMENT
   
     reranking:
       type: cohere
       model: rerank-english-v3.0
       apiKey: ${COHERE_API_KEY}
   
     generation:
       type: anthropic
       model: claude-3-5-sonnet-latest
       apiKey: ${ANTHROPIC_API_KEY}
   ```

3. Add notes section about Gemini:
   ```markdown
   ### Gemini Notes
   
   - **Free Tier:** Gemini embeddings are currently free within quota limits
   - **Models:** Supports `text-embedding-004` (latest, 768d) and `embedding-001` (768d)
   - **Dimensions:** Use `outputDimensionality` to reduce to 256d for storage savings
   - **Task Types:** Set `taskType` to optimize for your use case:
     - `RETRIEVAL_DOCUMENT` (default for QMD)
     - `RETRIEVAL_QUERY` (for search queries)
     - `SEMANTIC_SIMILARITY`
     - `CLASSIFICATION`
     - `CLUSTERING`
   - **API Key:** Set `GEMINI_API_KEY` or `GOOGLE_AI_API_KEY` environment variable
   - **Quotas:** Free tier has rate limits - see https://ai.google.dev/pricing
   ```

4. Update `README.md` to mention Gemini as a supported provider in the features section

**Acceptance Criteria:**
- [ ] PROVIDERS.md updated with Gemini info
- [ ] Configuration examples include Gemini
- [ ] README mentions Gemini support
- [ ] All links and examples are accurate

**Dependencies:** Task G.6 (so tests pass before documenting)

---

### Task G.8: Add Configuration Schema Validation

**Priority:** Medium  
**Estimated effort:** 0.5 hours  
**Files:**
- `src/config-schema.ts` (MODIFY)

**Actions:**

1. Add Gemini config validation to support YAML configuration:
   ```typescript
   export type GeminiYamlConfig = {
     type: 'gemini';
     model: string;
     apiKey?: string;
     endpoint?: string;
     timeout?: number;
     maxRetries?: number;
     outputDimensionality?: number;
     taskType?: 'RETRIEVAL_QUERY' | 'RETRIEVAL_DOCUMENT' | 'SEMANTIC_SIMILARITY' | 'CLASSIFICATION' | 'CLUSTERING';
   };
   ```

2. Update config validation to handle Gemini-specific fields

3. Update `getRequiredApiKeys()` to include Gemini:
   ```typescript
   if (config.embedding?.type === 'gemini' && !config.embedding.apiKey) {
     keys.push('GEMINI_API_KEY or GOOGLE_AI_API_KEY');
   }
   ```

**Acceptance Criteria:**
- [ ] Gemini configs validate correctly
- [ ] Invalid taskType values are rejected
- [ ] outputDimensionality validated (must be positive integer if present)
- [ ] Missing API key detected

**Dependencies:** Task G.3

---

## Testing Strategy

### Unit Testing
- All methods mocked (no real API calls)
- Error handling paths
- Configuration validation
- Health monitoring logic

### Integration Testing
- Gated by `GEMINI_API_KEY` or `GOOGLE_AI_API_KEY` environment variable
- Test with real Gemini API
- Verify embedding dimensions
- Test batch processing
- Validate task type behavior

### Manual Testing Checklist
```bash
# 1. Configure Gemini as embedding provider
cat > .qmd/providers.yaml <<EOF
version: 1
providers:
  embedding:
    type: gemini
    model: text-embedding-004
    apiKey: \${GEMINI_API_KEY}
EOF

# 2. Set API key
export GEMINI_API_KEY="your-api-key-here"

# 3. Run validation
qmd config validate

# 4. Test health check
qmd config test

# 5. Generate embeddings for test collection
qmd collection add test-docs --name test
qmd embed

# 6. Run search queries
qmd search "test query"
qmd query "test query with expansion"

# 7. Check usage tracking
qmd usage

# 8. Verify cost is $0 (free tier)
qmd usage --json | grep estimatedCostUsd
```

---

## Migration Guide (for users)

### Switching from OpenAI to Gemini for Embeddings

**Before (OpenAI):**
```yaml
providers:
  embedding:
    type: openai
    model: text-embedding-3-small
    apiKey: ${OPENAI_API_KEY}
```

**After (Gemini):**
```yaml
providers:
  embedding:
    type: gemini
    model: text-embedding-004
    apiKey: ${GEMINI_API_KEY}
```

**Important Notes:**
1. **Re-index Required:** Embeddings from different providers are not compatible
   ```bash
   qmd update  # Re-generate all embeddings with Gemini
   ```

2. **Dimension Mismatch:** Ensure your vector store schema matches:
   - OpenAI `text-embedding-3-small`: 1536 dimensions
   - Gemini `text-embedding-004`: 768 dimensions (default)
   
3. **Cost Savings:** Gemini is currently free (within quotas) vs OpenAI's paid tier

---

## Future Enhancements

### Potential Future Tasks (Not in Initial Implementation)

1. **Gemini Generation Support (Phase 7+)**
   - Add Gemini 1.5 Pro / Flash for text generation
   - Implement streaming support
   - Add function calling capabilities

2. **Advanced Features**
   - Support for multimodal embeddings (text + images)
   - Title + content embedding optimization
   - Custom embedding prefixes for domain adaptation

3. **Performance Optimizations**
   - Implement request batching with configurable batch size
   - Add caching for frequently embedded texts
   - Parallel batch processing for large corpora

4. **Cost Optimization**
   - Automatic dimension reduction based on storage constraints
   - Quota monitoring and alerting
   - Fallback to other providers when quota exceeded

---

## Risk Assessment

### Low Risk
- ✅ Simple embeddings-only implementation (no complex generation logic)
- ✅ SDK is well-maintained by Google
- ✅ Similar patterns to existing providers (OpenAI, Voyage)

### Medium Risk
- ⚠️ Gemini API pricing may change (currently free tier)
  - **Mitigation:** Cost tracking infrastructure already in place
- ⚠️ API quotas/rate limits on free tier
  - **Mitigation:** Circuit breaker and retry logic handle rate limits

### Known Limitations
- No token count returned by API (must estimate)
- Free tier has quota limits (need monitoring)
- 768-dimensional embeddings (vs OpenAI's 1536d) - may affect retrieval quality
  - **Note:** Can be an advantage for storage efficiency

---

## Success Criteria

### Must Have (MVP)
- [x] Gemini provider implementation complete
- [x] Unit tests pass
- [x] Integration tests pass with API key
- [x] Provider registered in factory
- [x] Documentation updated
- [x] Can generate embeddings via CLI/SDK/MCP

### Should Have
- [x] Cost tracking (even if $0)
- [x] Usage monitoring
- [x] Health checks
- [x] Error handling with retries

### Nice to Have
- [ ] Performance comparison vs other embedding providers
- [ ] Dimension reduction benchmarks
- [ ] Task type optimization guide

---

## Timeline

**Estimated Total: 8-10 hours**

| Task | Effort | Cumulative |
|------|--------|-----------|
| G.1: Install SDK | 0.5h | 0.5h |
| G.2: Update Types | 1h | 1.5h |
| G.3: Implement Provider | 4h | 5.5h |
| G.4: Register in Factory | 0.5h | 6h |
| G.5: Cost Estimation | 0.5h | 6.5h |
| G.6: Tests | 3h | 9.5h |
| G.7: Documentation | 1h | 10.5h |
| G.8: Config Schema | 0.5h | 11h |

**Note:** Times are estimates and may vary based on complexity discovered during implementation.

---

## References

- [Gemini API Documentation](https://ai.google.dev/gemini-api/docs)
- [Gemini Embeddings Guide](https://ai.google.dev/gemini-api/docs/embeddings)
- [Google AI SDK for JavaScript](https://github.com/google/generative-ai-js)
- [Gemini API Pricing](https://ai.google.dev/pricing)
- [Task Types Reference](https://ai.google.dev/gemini-api/docs/embeddings#task-types)
