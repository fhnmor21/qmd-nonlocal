# Cloud API Conversion Plan

## Executive Summary

This document outlines the plan to convert QMD from using local GGUF models (via node-llama-cpp) to cloud-based API models. The conversion will introduce a provider abstraction layer that supports multiple cloud APIs while maintaining backward compatibility with local models.

### Goals

1. **Flexibility**: Support multiple cloud providers (OpenAI, Anthropic, Cohere, etc.)
2. **Configurability**: Allow users to specify models per role (embedding, reranking, generation) via config
3. **Backward Compatibility**: Keep local model support as a fallback/option
4. **API Parity**: Maintain the existing LLM interface contract
5. **Cost Awareness**: Add usage tracking and optional rate limiting

### Non-Goals

- Streaming response support (not required for current use cases)
- Multi-modal support (text-only for now)
- Provider auto-selection/fallback chains (users pick one provider per role)

---

## 1. Architecture Overview

### Current Architecture

```
CLI/SDK/MCP
    ↓
store.ts (search orchestration)
    ↓
llm.ts (LlamaCpp class)
    ↓
node-llama-cpp
    ↓
Local GGUF models
```

### Target Architecture

```
CLI/SDK/MCP
    ↓
store.ts (search orchestration)
    ↓
llm.ts (LLMProvider factory)
    ↓
    ├─ LlamaCppProvider (local models)
    ├─ OpenAIProvider (OpenAI API)
    ├─ AnthropicProvider (Anthropic API)
    ├─ CohereProvider (Cohere API)
    └─ HuggingFaceProvider (HF Inference API)
```

### Key Architectural Changes

#### 1.1 Provider Abstraction

Create a new provider system that implements the existing `LLM` interface:

**File: `src/providers/base.ts`**
```typescript
// Base provider interface (matches existing LLM interface)
export interface LLMProvider {
  embed(text: string, options?: EmbedOptions): Promise<EmbeddingResult | null>;
  embedBatch(texts: string[]): Promise<(EmbeddingResult | null)[]>;
  generate(prompt: string, options?: GenerateOptions): Promise<GenerateResult | null>;
  expandQuery(query: string, options?: ExpandQueryOptions): Promise<Queryable[]>;
  rerank(query: string, documents: RerankDocument[], options?: RerankOptions): Promise<RerankResult>;
  modelExists(model: string): Promise<ModelInfo>;
  dispose(): Promise<void>;
}

// Provider-specific configuration
export type ProviderConfig = {
  type: 'llamacpp' | 'openai' | 'anthropic' | 'cohere' | 'huggingface';
  apiKey?: string;           // Cloud API key
  baseUrl?: string;          // Custom endpoint URL
  timeout?: number;          // Request timeout (ms)
  retries?: number;          // Max retry attempts
  rateLimit?: RateLimitConfig;
};

export type RateLimitConfig = {
  requestsPerMinute?: number;
  tokensPerMinute?: number;
};
```

#### 1.2 Provider Factory

**File: `src/providers/factory.ts`**
```typescript
export function createProvider(config: ProviderConfig): LLMProvider {
  switch (config.type) {
    case 'llamacpp':
      return new LlamaCppProvider(config);
    case 'openai':
      return new OpenAIProvider(config);
    case 'anthropic':
      return new AnthropicProvider(config);
    case 'cohere':
      return new CohereProvider(config);
    case 'huggingface':
      return new HuggingFaceProvider(config);
    default:
      throw new Error(`Unknown provider type: ${config.type}`);
  }
}
```

#### 1.3 Multi-Provider Configuration

Support independent provider/model selection for each role:

```typescript
export type ModelRoleConfig = {
  embedding: {
    provider: ProviderConfig;
    model: string;           // e.g. "text-embedding-3-small"
  };
  reranking: {
    provider: ProviderConfig;
    model: string;           // e.g. "rerank-english-v3.0"
  };
  generation: {
    provider: ProviderConfig;
    model: string;           // e.g. "gpt-4o-mini"
  };
};
```

---

## 2. Configuration Strategy

### 2.1 Configuration File

**File: `~/.config/qmd/providers.yaml` (or project-local `.qmd/providers.yaml`)**

```yaml
# Default provider for all roles (optional shorthand)
default:
  type: openai
  apiKey: ${OPENAI_API_KEY}  # Environment variable expansion
  timeout: 30000
  rateLimit:
    requestsPerMinute: 50
    tokensPerMinute: 100000

# Per-role configuration (overrides default)
embedding:
  provider:
    type: openai
    apiKey: ${OPENAI_API_KEY}
  model: text-embedding-3-small

reranking:
  provider:
    type: cohere
    apiKey: ${COHERE_API_KEY}
  model: rerank-english-v3.0

generation:
  provider:
    type: openai
    apiKey: ${OPENAI_API_KEY}
  model: gpt-4o-mini

# Optional: Local fallback
# embedding:
#   provider:
#     type: llamacpp
#     modelCacheDir: ~/.cache/qmd/models
#   model: hf:ggml-org/embeddinggemma-300M-GGUF/embeddinggemma-300M-Q8_0.gguf
```

### 2.2 Environment Variable Overrides

Allow runtime overrides without editing config files:

```bash
# Provider type per role
export QMD_EMBED_PROVIDER=openai
export QMD_RERANK_PROVIDER=cohere
export QMD_GENERATE_PROVIDER=openai

# Model per role
export QMD_EMBED_MODEL=text-embedding-3-small
export QMD_RERANK_MODEL=rerank-english-v3.0
export QMD_GENERATE_MODEL=gpt-4o-mini

# API keys
export OPENAI_API_KEY=sk-...
export COHERE_API_KEY=...
export ANTHROPIC_API_KEY=...
export HUGGINGFACE_API_KEY=...

# Provider-specific options
export QMD_OPENAI_BASE_URL=https://api.openai.com/v1
export QMD_TIMEOUT=30000
```

### 2.3 Configuration Resolution Order

1. Environment variables (highest priority)
2. Project-local config (`.qmd/providers.yaml`)
3. User config (`~/.config/qmd/providers.yaml`)
4. Default values (backward-compatible local models)

### 2.4 Validation

Add config validation on startup:

- Check required fields (apiKey for cloud providers)
- Verify model names are valid for the provider
- Warn about missing/invalid credentials
- Test connectivity with a health check

---

## 3. API Provider Support

### 3.1 Phase 1: Essential Providers

#### OpenAI Provider

**Capabilities:**
- Embeddings: `text-embedding-3-small`, `text-embedding-3-large`, `text-embedding-ada-002`
- Generation: `gpt-4o-mini`, `gpt-4o`, `gpt-3.5-turbo`
- Reranking: ❌ Not supported (use local or Cohere)

**Implementation notes:**
- Use `openai` npm package
- Batch embeddings via `createEmbedding({ input: string[] })`
- Generation uses chat completions endpoint
- No native reranking → keep local or route to Cohere

**File: `src/providers/openai.ts`**

#### Cohere Provider

**Capabilities:**
- Embeddings: `embed-english-v3.0`, `embed-multilingual-v3.0`
- Generation: `command-r`, `command-r-plus`
- Reranking: ✅ `rerank-english-v3.0`, `rerank-multilingual-v3.0`

**Implementation notes:**
- Use `cohere-ai` npm package
- Embeddings support batch input natively
- Reranking is their core feature → best cloud option
- Generation available but not optimized for query expansion

**File: `src/providers/cohere.ts`**

#### Anthropic Provider

**Capabilities:**
- Embeddings: ❌ Not supported (use OpenAI or local)
- Generation: `claude-3-5-sonnet`, `claude-3-haiku`, `claude-3-opus`
- Reranking: ❌ Not supported (use Cohere or local)

**Implementation notes:**
- Use `@anthropic-ai/sdk` npm package
- Generation uses messages API
- No embeddings/reranking → partial provider (generation only)

**File: `src/providers/anthropic.ts`**

### 3.2 Phase 2: Extended Providers

#### HuggingFace Inference API

**Capabilities:**
- Embeddings: ✅ Various models via `feature-extraction` task
- Generation: ✅ Various models via `text-generation` task
- Reranking: ⚠️ Limited (some models via `sentence-similarity`)

**Implementation notes:**
- Use `@huggingface/inference` npm package
- Allows using open-weight models without local hosting
- Good for non-English embeddings (multilingual models)
- Rate limits on free tier

**File: `src/providers/huggingface.ts`**

#### Voyage AI Provider

**Capabilities:**
- Embeddings: ✅ `voyage-3`, `voyage-3-lite`, `voyage-code-3`
- Generation: ❌ Not supported
- Reranking: ✅ `rerank-2`, `rerank-2-lite`

**Implementation notes:**
- Specialized embedding/reranking provider
- High-quality embeddings, competitive with OpenAI
- Native batch support
- Good reranking alternative to Cohere

**File: `src/providers/voyage.ts`**

### 3.3 Provider Capability Matrix

| Provider | Embeddings | Reranking | Generation | Notes |
|----------|------------|-----------|------------|-------|
| LlamaCpp | ✅ | ✅ | ✅ | Local, no API costs |
| OpenAI | ✅ | ❌ | ✅ | Best generation quality |
| Cohere | ✅ | ✅ | ⚠️ | Best reranking |
| Anthropic | ❌ | ❌ | ✅ | Generation only |
| HuggingFace | ✅ | ⚠️ | ✅ | Open models, rate limits |
| Voyage | ✅ | ✅ | ❌ | Specialized embed/rerank |

**Recommended combinations:**

1. **All-cloud, cost-optimized:**
   - Embedding: OpenAI `text-embedding-3-small`
   - Reranking: Cohere `rerank-english-v3.0`
   - Generation: OpenAI `gpt-4o-mini`

2. **Hybrid (local embed, cloud reasoning):**
   - Embedding: Local `embeddinggemma-300M`
   - Reranking: Cohere `rerank-english-v3.0`
   - Generation: OpenAI `gpt-4o-mini`

3. **Full local (current default):**
   - Embedding: Local `embeddinggemma-300M`
   - Reranking: Local `Qwen3-Reranker-0.6B`
   - Generation: Local `qmd-query-expansion-1.7B`

---

## 4. Implementation Tasks

### 4.1 Phase 1: Foundation (Week 1)

#### Task 1.1: Create Provider Abstraction
- **File:** `src/providers/base.ts`
- **Actions:**
  - Define `LLMProvider` interface (reuse existing `LLM` interface)
  - Define `ProviderConfig` type
  - Define role-specific config types (`ModelRoleConfig`)
  - Add JSDoc for all public types

#### Task 1.2: Refactor LlamaCpp into Provider
- **File:** `src/providers/llamacpp.ts`
- **Actions:**
  - Move `LlamaCpp` class from `src/llm.ts` to new file
  - Rename to `LlamaCppProvider`
  - Implement `LLMProvider` interface
  - Keep all existing local model logic unchanged
  - Update imports in `src/llm.ts`

#### Task 1.3: Configuration System
- **Files:** `src/config.ts`, `src/config-schema.ts`
- **Actions:**
  - Add `providers.yaml` config loader
  - Implement YAML parsing with environment variable expansion (`${VAR}`)
  - Add config resolution (env > local > user > defaults)
  - Validate config schema on load
  - Add type-safe config accessors
  - Support `QMD_CONFIG_DIR` override

#### Task 1.4: Provider Factory
- **File:** `src/providers/factory.ts`
- **Actions:**
  - Implement `createProvider(config: ProviderConfig)`
  - Add role-based provider creation: `createEmbeddingProvider()`, `createRerankProvider()`, `createGenerationProvider()`
  - Add provider singleton caching (one instance per role)
  - Add lazy initialization (load on first use)

### 4.2 Phase 2: OpenAI Provider (Week 1-2)

#### Task 2.1: OpenAI Provider Implementation
- **File:** `src/providers/openai.ts`
- **Dependencies:** `npm install openai`
- **Actions:**
  - Implement `OpenAIProvider` class
  - `embed()`: Map to `embeddings.create()`
  - `embedBatch()`: Use native batch support in `embeddings.create({ input: string[] })`
  - `generate()`: Map to `chat.completions.create()`
  - `expandQuery()`: Generate lex/vec/hyde via prompt engineering
  - `rerank()`: Throw "not supported" error (fallback to local or Cohere)
  - Add error handling (rate limits, network errors, invalid API key)
  - Add retry logic with exponential backoff

#### Task 2.2: OpenAI Prompt Templates
- **File:** `src/providers/prompts/query-expansion.ts`
- **Actions:**
  - Port existing query expansion prompt from local model
  - Add JSON schema for structured output (lex/vec/hyde types)
  - Validate output format and fallback gracefully

#### Task 2.3: OpenAI Testing
- **Files:** `test/providers/openai.test.ts`
- **Actions:**
  - Unit tests with mocked API responses
  - Integration tests with real API (gated by `OPENAI_API_KEY` env var)
  - Test error handling (invalid key, rate limit, network failure)
  - Test batch embedding (verify single API call)

### 4.3 Phase 3: Cohere Provider (Week 2)

#### Task 3.1: Cohere Provider Implementation
- **File:** `src/providers/cohere.ts`
- **Dependencies:** `npm install cohere-ai`
- **Actions:**
  - Implement `CohereProvider` class
  - `embed()`: Map to `embed({ texts: [text] })`
  - `embedBatch()`: Map to `embed({ texts })`
  - `generate()`: Map to `generate()` endpoint
  - `expandQuery()`: Generate lex/vec/hyde via `generate()`
  - `rerank()`: Map to `rerank()` endpoint (native support!)
  - Add error handling and retries

#### Task 3.2: Cohere Testing
- **Files:** `test/providers/cohere.test.ts`
- **Actions:**
  - Unit tests with mocked API
  - Integration tests gated by `COHERE_API_KEY`
  - Test reranking (main use case)
  - Verify batch embedding works correctly

### 4.4 Phase 4: Integration (Week 2-3)

#### Task 4.1: Update llm.ts
- **File:** `src/llm.ts`
- **Actions:**
  - Remove `LlamaCpp` class (moved to `providers/llamacpp.ts`)
  - Keep helper functions (`formatQueryForEmbedding`, etc.)
  - Add new function: `getProviderForRole(role: 'embedding' | 'reranking' | 'generation')`
  - Update `getDefaultLlamaCpp()` → `getDefaultProvider()` (backward compat wrapper)
  - Update session manager to use role-based providers

#### Task 4.2: Update store.ts
- **File:** `src/store.ts`
- **Actions:**
  - Update `generateEmbeddings()` to use `getProviderForRole('embedding')`
  - Update `expandQuery()` to use `getProviderForRole('generation')`
  - Update `rerank()` to use `getProviderForRole('reranking')`
  - Keep all caching logic unchanged (works with any provider)
  - Add provider type to cache keys (e.g. `expandQuery:openai:gpt-4o:query-text`)

#### Task 4.3: Update CLI
- **File:** `src/cli/qmd.ts`
- **Actions:**
  - Add `qmd config` command:
    - `qmd config show` - Display current provider config
    - `qmd config validate` - Validate config without running
    - `qmd config test` - Test connectivity to all providers
  - Update `qmd status` to show active providers and models
  - Update `qmd pull` to no-op for cloud providers (or download local cache)
  - Add `qmd providers list` - Show supported providers

#### Task 4.4: Update SDK
- **File:** `src/index.ts`
- **Actions:**
  - Add `createStore({ providers?: ModelRoleConfig })` option
  - Expose provider config in returned store object
  - Keep existing API surface unchanged (backward compatible)

#### Task 4.5: Update MCP Server
- **File:** `src/mcp/server.ts`
- **Actions:**
  - Load provider config on server start
  - Add `providers` tool to expose active configuration
  - Update existing tools to work with any provider transparently

### 4.5 Phase 5: Additional Providers (Week 3-4)

#### Task 5.1: Anthropic Provider
- **File:** `src/providers/anthropic.ts`
- **Dependencies:** `npm install @anthropic-ai/sdk`
- **Actions:**
  - Implement generation only
  - `embed()`, `rerank()`: Throw "not supported"
  - `generate()`: Map to `messages.create()`
  - `expandQuery()`: Use messages API with JSON schema

#### Task 5.2: HuggingFace Provider
- **File:** `src/providers/huggingface.ts`
- **Dependencies:** `npm install @huggingface/inference`
- **Actions:**
  - Implement `embed()` via `featureExtraction()`
  - Implement `generate()` via `textGeneration()`
  - `rerank()`: Fallback to similarity scoring or throw "not supported"

#### Task 5.3: Voyage Provider
- **File:** `src/providers/voyage.ts`
- **Dependencies:** Manual fetch implementation (no official SDK yet)
- **Actions:**
  - Implement `embed()` via Voyage API
  - Implement `rerank()` via Voyage rerank API
  - `generate()`: Throw "not supported"

### 4.6 Phase 6: Quality & Documentation (Week 4)

#### Task 6.1: Cost Tracking
- **File:** `src/providers/usage.ts`
- **Actions:**
  - Track API calls per provider
  - Estimate token counts (input + output)
  - Store usage in SQLite (`api_usage` table)
  - Add `qmd usage` CLI command to show costs
  - Support cost limits (warn/block on threshold)

#### Task 6.2: Error Handling & Resilience
- **File:** `src/providers/resilience.ts`
- **Actions:**
  - Centralized retry logic with exponential backoff
  - Circuit breaker for failing providers
  - Fallback to local models on cloud failure (optional flag)
  - Better error messages (API key missing, quota exceeded, etc.)

#### Task 6.3: Documentation
- **Files:** `README.md`, `docs/PROVIDERS.md`, `docs/MIGRATION.md`
- **Actions:**
  - Document all supported providers and their capabilities
  - Add configuration examples for common setups
  - Write migration guide from local to cloud models
  - Document cost implications
  - Add troubleshooting section (API key issues, rate limits, etc.)

#### Task 6.4: Testing
- **Files:** `test/providers/*.test.ts`, `test/e2e/*.test.ts`
- **Actions:**
  - Unit tests for all providers (mocked APIs)
  - Integration tests (gated by API keys)
  - E2E tests for search pipeline with different provider combos
  - Performance tests (latency, throughput)
  - Cost regression tests (flag unexpected token spikes)

---

## 5. Migration Strategy

### 5.1 Backward Compatibility

**Principle:** Existing users should experience zero breaking changes.

**Implementation:**
1. **Default to local models:** If no provider config exists, use current local GGUF defaults
2. **No required config:** App works out-of-box as before
3. **Opt-in cloud:** Users explicitly create `providers.yaml` to enable cloud
4. **Deprecation warnings:** Warn if using deprecated env vars (graceful migration)

### 5.2 Migration Path

#### Option 1: Gradual Migration (Recommended)

1. **Start with reranking:**
   ```yaml
   reranking:
     provider:
       type: cohere
       apiKey: ${COHERE_API_KEY}
     model: rerank-english-v3.0
   ```
   - Reranking is infrequent (only on `qmd query`, not indexing)
   - Cohere reranking is superior to local models
   - Low API cost (~$1/million docs reranked)

2. **Add generation:**
   ```yaml
   generation:
     provider:
       type: openai
       apiKey: ${OPENAI_API_KEY}
     model: gpt-4o-mini
   ```
   - Query expansion runs once per search
   - gpt-4o-mini is cheap and fast
   - Fallback to local if API unavailable

3. **Optionally migrate embedding:**
   ```yaml
   embedding:
     provider:
       type: openai
       apiKey: ${OPENAI_API_KEY}
     model: text-embedding-3-small
   ```
   - **Requires re-indexing all collections** (vector incompatibility)
   - Most expensive (embeddings run on every document chunk)
   - Recommend keeping local unless you need better quality

#### Option 2: All-at-Once Migration

Create full `providers.yaml` and run `qmd update && qmd embed --force` to rebuild index.

**Cost estimate:**
- 10k documents × 5 chunks/doc × 300 tokens/chunk = 15M tokens
- OpenAI embeddings: ~$0.13 per 1M tokens → ~$2 to index
- Reranking: ~$0.002 per 1k docs → ~$0.02 per search
- Generation: ~$0.15 per 1M tokens → ~$0.0001 per search

### 5.3 Rollback Plan

If cloud migration causes issues:

1. Remove `providers.yaml` (or comment out sections)
2. Restart qmd (auto-detects local models)
3. For embeddings: If you deleted local vectors, run `qmd embed` to rebuild

---

## 6. Testing & Validation

### 6.1 Test Pyramid

```
        E2E Tests (10%)
       /           \
  Integration Tests (30%)
     /               \
   Unit Tests (60%)
```

### 6.2 Unit Tests

**Coverage targets:**
- Provider implementations: 90%+
- Config loading: 100%
- Error handling: 90%+

**Test scenarios:**
- Mocked API responses (success, errors, edge cases)
- Config parsing (valid, invalid, missing fields)
- Provider factory (all provider types)
- Batch operations (embeddings, reranking)

### 6.3 Integration Tests

**Requirements:**
- Gated by API keys (skip if not available)
- Use dedicated test accounts with low rate limits
- Clean up resources after each test

**Test scenarios:**
- Real API calls (embedding, generation, reranking)
- Rate limiting behavior
- Error handling (invalid key, network timeout)
- Batch vs single call performance

### 6.4 E2E Tests

**Scenarios:**
1. **Index + search with cloud providers:**
   - `qmd collection add test-data`
   - `qmd update` (with OpenAI embeddings)
   - `qmd embed` (verify vectors written)
   - `qmd query "test query"` (with Cohere reranking)
   - Verify results match expected quality

2. **Hybrid setup:**
   - Local embeddings + cloud reranking
   - Verify search quality vs all-local baseline

3. **Provider failover:**
   - Start with cloud provider
   - Simulate API failure (invalid key)
   - Verify graceful degradation or clear error

---

## 7. Risks & Mitigations

### Risk 1: Breaking Changes for Existing Users

**Severity:** High  
**Mitigation:**
- Default to local models (zero config required)
- Extensive backward compatibility testing
- Clear migration guide with rollback instructions

### Risk 2: API Cost Surprises

**Severity:** Medium  
**Mitigation:**
- Document cost estimates clearly
- Add usage tracking and cost alerts
- Recommend starting with reranking only (lowest cost)
- Support local fallback for embeddings

### Risk 3: API Reliability

**Severity:** Medium  
**Mitigation:**
- Implement retry logic with exponential backoff
- Add circuit breaker for repeated failures
- Allow hybrid setups (critical components local)
- Clear error messages for API issues

### Risk 4: Vector Incompatibility

**Severity:** Medium  
**Mitigation:**
- Warn users that changing embedding models requires re-indexing
- Store embedding model name in DB metadata
- Detect mismatches on search and show clear error
- Consider supporting multiple vector indexes (future)

### Risk 5: Prompt Engineering Fragility

**Severity:** Low  
**Mitigation:**
- Use structured output (JSON schema) for query expansion
- Validate LLM outputs and fallback gracefully
- Add regression tests for common queries
- Document prompt templates for user customization

### Risk 6: Provider Lock-In

**Severity:** Low  
**Mitigation:**
- Abstraction layer prevents direct provider coupling
- Support multiple providers for each role
- Easy to switch providers via config
- Local models always available as fallback

---

## 8. Timeline & Milestones

### Week 1: Foundation
- ✅ Provider abstraction (`base.ts`, `factory.ts`)
- ✅ Refactor `LlamaCpp` → `LlamaCppProvider`
- ✅ Configuration system (`config.ts`, YAML loader)
- ✅ Environment variable resolution

### Week 2: Core Providers
- ✅ OpenAI provider (embeddings, generation)
- ✅ Cohere provider (embeddings, reranking)
- ✅ Integration with `store.ts`, `llm.ts`
- ✅ CLI updates (`qmd config`, `qmd status`)

### Week 3: Extended Support
- ✅ Anthropic provider (generation)
- ✅ HuggingFace provider (embeddings, generation)
- ✅ Voyage provider (embeddings, reranking)
- ✅ SDK and MCP updates

### Week 4: Polish & Ship
- ✅ Cost tracking and usage reporting
- ✅ Comprehensive testing (unit, integration, E2E)
- ✅ Documentation (README, PROVIDERS.md, MIGRATION.md)
- ✅ Release v2.0.0 with cloud provider support

---

## 9. Success Metrics

### Functional Metrics
- [ ] All providers implement `LLMProvider` interface correctly
- [ ] Backward compatibility: existing users see no changes without config
- [ ] Search quality parity or improvement with cloud providers
- [ ] Config validation catches 100% of invalid configurations

### Performance Metrics
- [ ] Cloud embedding latency < 500ms for batch of 10 chunks
- [ ] Cloud reranking latency < 1s for 40 candidates
- [ ] Local model performance unchanged (no regression)

### Adoption Metrics
- [ ] Documentation covers all common migration scenarios
- [ ] User feedback: migration process is clear and low-friction
- [ ] Cost estimates are accurate within 20%

---

## 10. Open Questions

### Q1: Should we support model auto-download for cloud providers?

**Context:** OpenAI/Cohere models don't need local files, but HuggingFace Inference API might benefit from local model metadata.

**Options:**
1. No-op for cloud providers (current plan)
2. Download model metadata/schemas for validation

**Decision:** Start with no-op, add metadata download if needed.

---

### Q2: How should we handle vector format incompatibilities?

**Context:** Different embedding models produce different vector dimensions. Changing providers requires re-indexing.

**Options:**
1. Error on mismatch, require manual re-index (current plan)
2. Auto-migrate vectors (complex, lossy)
3. Support multiple vector indexes (future feature)

**Decision:** Detect and error clearly, document migration path.

---

### Q3: Should we support provider fallback chains?

**Context:** If primary provider fails, automatically fall back to secondary.

**Options:**
1. No fallback, fail fast (current plan)
2. Optional fallback to local models
3. Full fallback chain (OpenAI → Cohere → Local)

**Decision:** Start with fail-fast, add optional local fallback in Phase 2.

---

### Q4: How should we handle rate limiting?

**Context:** Cloud APIs have rate limits. We need graceful degradation.

**Options:**
1. Retry with exponential backoff (current plan)
2. Queue requests and throttle proactively
3. Pause indexing/search and prompt user

**Decision:** Exponential backoff + clear error messages. Add proactive throttling if users hit limits frequently.

---

## 11. Related Work

### Similar Projects

1. **LangChain**
   - Multi-provider abstraction for LLMs
   - Lessons: Over-abstraction can hurt performance; keep it simple

2. **LlamaIndex**
   - Vector store with pluggable embeddings
   - Lessons: Provider metadata tracking is critical for debugging

3. **Weaviate**
   - Supports both local and cloud vectorizers
   - Lessons: Clear migration guides reduce support burden

### Relevant RFCs

- OpenAI Embeddings API: https://platform.openai.com/docs/api-reference/embeddings
- Cohere Rerank API: https://docs.cohere.com/reference/rerank
- HuggingFace Inference API: https://huggingface.co/docs/api-inference

---

## 12. Appendix: File Changes Summary

### New Files (18)

```
src/providers/
├── base.ts              # LLMProvider interface
├── factory.ts           # Provider factory
├── llamacpp.ts          # Refactored local provider
├── openai.ts            # OpenAI provider
├── cohere.ts            # Cohere provider
├── anthropic.ts         # Anthropic provider
├── huggingface.ts       # HuggingFace provider
├── voyage.ts            # Voyage provider
├── usage.ts             # Cost tracking
├── resilience.ts        # Retry/circuit breaker
└── prompts/
    └── query-expansion.ts  # Prompt templates

src/config.ts            # Config loading/validation
src/config-schema.ts     # YAML schema types

docs/
├── PROVIDERS.md         # Provider documentation
└── MIGRATION.md         # Migration guide

test/providers/          # Provider unit tests
test/e2e/               # E2E integration tests
```

### Modified Files (6)

```
src/llm.ts              # Remove LlamaCpp, add provider factory
src/store.ts            # Use role-based providers
src/cli/qmd.ts          # Add config commands, update status
src/index.ts            # Add provider config option
src/mcp/server.ts       # Load provider config
README.md               # Document cloud provider support
```

### Configuration Files (2)

```
~/.config/qmd/providers.yaml      # User provider config
.qmd/providers.yaml               # Project-local config
```

---

## 13. Conclusion

This conversion plan provides a clear path to migrate QMD from local-only GGUF models to a flexible, multi-provider system supporting cloud APIs. The phased approach ensures backward compatibility while delivering immediate value through superior reranking and generation quality.

**Key takeaways:**
- Abstraction layer keeps changes localized
- Configuration-driven (no code changes for users)
- Backward compatible (local models still default)
- Cost-aware (tracking + recommendations)
- Extensible (easy to add new providers)

**Next steps:**
1. Review and approve this plan
2. Set up cloud provider test accounts
3. Begin Phase 1 implementation
4. Iterate based on early feedback
