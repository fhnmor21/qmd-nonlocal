/**
 * Base types and interfaces for LLM provider abstraction.
 * Supports local (LlamaCpp) and cloud-based providers (OpenAI, Cohere, etc.)
 */

// ============================================================================
// Provider Types
// ============================================================================

/**
 * Supported provider types
 */
export type ProviderType = 
  | 'llamacpp'      // Local GGUF models via node-llama-cpp
  | 'openai'        // OpenAI API (embeddings, generation)
  | 'cohere'        // Cohere API (embeddings, generation, reranking)
  | 'anthropic'     // Anthropic API (generation only)
  | 'huggingface'   // HuggingFace Inference API
  | 'voyage'        // Voyage API (embeddings, reranking)
  | 'gemini';       // Google Gemini API (embeddings)

/**
 * Model roles in the QMD pipeline
 */
export type ModelRole = 'embedding' | 'reranking' | 'generation';

// ============================================================================
// Configuration Types
// ============================================================================

/**
 * Base provider configuration (common fields)
 */
export interface BaseProviderConfig {
  /**
   * Provider type (e.g., 'openai', 'llamacpp')
   */
  type: ProviderType;

  /**
   * Optional API key (can also be set via environment variable)
   */
  apiKey?: string;

  /**
   * Optional custom API endpoint
   */
  endpoint?: string;

  /**
   * Request timeout in milliseconds (default: 30000)
   */
  timeout?: number;

  /**
   * Maximum retries on failure (default: 3)
   */
  maxRetries?: number;

  /**
   * Enable debug logging
   */
  debug?: boolean;
}

/**
 * LlamaCpp (local) provider configuration
 */
export interface LlamaCppProviderConfig extends BaseProviderConfig {
  type: 'llamacpp';
  
  /**
   * Model file path or model ID
   */
  model?: string;

  /**
   * GPU layers to offload (default: auto-detect)
   */
  gpuLayers?: number;

  /**
   * Context size (default: 2048)
   */
  contextSize?: number;

  /**
   * Batch size (default: 512)
   */
  batchSize?: number;
}

/**
 * OpenAI provider configuration
 */
export interface OpenAIProviderConfig extends BaseProviderConfig {
  type: 'openai';
  
  /**
   * Model name (e.g., 'text-embedding-3-small', 'gpt-4o-mini')
   */
  model: string;

  /**
   * Organization ID (optional)
   */
  organization?: string;
}

/**
 * Cohere provider configuration
 */
export interface CohereProviderConfig extends BaseProviderConfig {
  type: 'cohere';
  
  /**
   * Model name (e.g., 'embed-english-v3.0', 'rerank-english-v3.0')
   */
  model: string;

  /**
   * Input type for embeddings: 'search_document' or 'search_query'
   */
  inputType?: 'search_document' | 'search_query';
}

/**
 * Anthropic provider configuration
 */
export interface AnthropicProviderConfig extends BaseProviderConfig {
  type: 'anthropic';
  
  /**
   * Model name (e.g., 'claude-3-5-sonnet-20241022')
   */
  model: string;
}

/**
 * HuggingFace provider configuration
 */
export interface HuggingFaceProviderConfig extends BaseProviderConfig {
  type: 'huggingface';
  
  /**
   * Model name or repo ID (e.g., 'sentence-transformers/all-MiniLM-L6-v2')
   */
  model: string;
}

/**
 * Voyage provider configuration
 */
export interface VoyageProviderConfig extends BaseProviderConfig {
  type: 'voyage';
  
  /**
   * Model name (e.g., 'voyage-large-2-instruct')
   */
  model: string;

  /**
   * Input type for embeddings: 'document' or 'query'
   */
  inputType?: 'document' | 'query';
}

/**
 * Gemini provider configuration
 */
export interface GeminiProviderConfig extends BaseProviderConfig {
  type: 'gemini';

  /**
   * Model name (e.g., 'text-embedding-004')
   */
  model: string;

  /**
   * Task type hint for embedding behavior
   */
  taskType?:
    | 'RETRIEVAL_QUERY'
    | 'RETRIEVAL_DOCUMENT'
    | 'SEMANTIC_SIMILARITY'
    | 'CLASSIFICATION'
    | 'CLUSTERING';

  /**
   * Optional output dimensions. If set, embeddings are truncated to this size.
   */
  outputDimensionality?: number;
}

/**
 * Union of all provider configurations
 */
export type ProviderConfig = 
  | LlamaCppProviderConfig
  | OpenAIProviderConfig
  | CohereProviderConfig
  | AnthropicProviderConfig
  | HuggingFaceProviderConfig
  | VoyageProviderConfig
  | GeminiProviderConfig;

// ============================================================================
// Provider Interface
// ============================================================================

/**
 * Response from embedding operations
 */
export interface EmbeddingResponse {
  /**
   * Vector embeddings (one per input text)
   */
  embeddings: number[][];

  /**
   * Model used for embedding
   */
  model: string;

  /**
   * Usage statistics (tokens, cost, etc.)
   */
  usage?: UsageStats;
}

/**
 * Response from generation operations
 */
export interface GenerationResponse {
  /**
   * Generated text
   */
  text: string;

  /**
   * Model used for generation
   */
  model: string;

  /**
   * Usage statistics (tokens, cost, etc.)
   */
  usage?: UsageStats;

  /**
   * Finish reason (e.g., 'stop', 'length', 'content_filter')
   */
  finishReason?: string;
}

/**
 * Item to be reranked
 */
export interface RerankItem {
  /**
   * Unique identifier for the item
   */
  id: string;

  /**
   * Text content to rank
   */
  text: string;

  /**
   * Optional metadata
   */
  metadata?: Record<string, any>;
}

/**
 * Response from reranking operations
 */
export interface RerankResponse {
  /**
   * Reranked items with scores (sorted by relevance, highest first)
   */
  results: Array<{
    id: string;
    score: number;
    index: number; // Original index in input array
  }>;

  /**
   * Model used for reranking
   */
  model: string;

  /**
   * Usage statistics (tokens, cost, etc.)
   */
  usage?: UsageStats;
}

/**
 * Usage statistics for tracking costs and token consumption
 */
export interface UsageStats {
  /**
   * Total tokens used
   */
  totalTokens?: number;

  /**
   * Input/prompt tokens
   */
  inputTokens?: number;

  /**
   * Output/completion tokens
   */
  outputTokens?: number;

  /**
   * Estimated cost in USD
   */
  estimatedCost?: number;

  /**
   * API latency in milliseconds
   */
  latencyMs?: number;
}

/**
 * Base interface that all LLM providers must implement
 */
export interface LLMProvider {
  /**
   * Provider type
   */
  readonly type: ProviderType;

  /**
   * Provider configuration
   */
  readonly config: ProviderConfig;

  /**
   * Initialize the provider (load models, authenticate, etc.)
   * Must be called before using other methods.
   */
  initialize(): Promise<void>;

  /**
   * Check if the provider is initialized and ready
   */
  isInitialized(): boolean;

  /**
   * Cleanup resources (close connections, unload models, etc.)
   */
  dispose(): Promise<void>;

  /**
   * Generate embeddings for one or more texts
   * @param texts - Text(s) to embed
   * @param options - Optional parameters (batch size, etc.)
   * @returns Vector embeddings
   */
  embed(
    texts: string | string[],
    options?: EmbedOptions
  ): Promise<EmbeddingResponse>;

  /**
   * Generate text completion
   * @param prompt - Input prompt
   * @param options - Generation parameters
   * @returns Generated text
   */
  generate(
    prompt: string,
    options?: GenerateOptions
  ): Promise<GenerationResponse>;

  /**
   * Rerank items by relevance to a query
   * @param query - Search query
   * @param items - Items to rerank
   * @param options - Reranking parameters
   * @returns Reranked items with scores
   */
  rerank(
    query: string,
    items: RerankItem[],
    options?: RerankOptions
  ): Promise<RerankResponse>;

  /**
   * Get provider capabilities (which operations are supported)
   */
  getCapabilities(): ProviderCapabilities;

  /**
   * Get provider health/status
   */
  getHealth(): Promise<ProviderHealth>;
}

/**
 * Options for embedding operations
 */
export interface EmbedOptions {
  /**
   * Batch size for processing multiple texts (provider-specific)
   */
  batchSize?: number;

  /**
   * Input type hint ('document' or 'query' for some providers)
   */
  inputType?: 'document' | 'query';

  /**
   * Truncate inputs that exceed max length
   */
  truncate?: boolean;

  /**
   * Embedding dimensions (for providers that support it)
   */
  dimensions?: number;
}

/**
 * Options for generation operations
 */
export interface GenerateOptions {
  /**
   * Maximum tokens to generate
   */
  maxTokens?: number;

  /**
   * Temperature (0.0 = deterministic, higher = more random)
   */
  temperature?: number;

  /**
   * Top-p nucleus sampling
   */
  topP?: number;

  /**
   * Top-k sampling
   */
  topK?: number;

  /**
   * Stop sequences
   */
  stopSequences?: string[];

  /**
   * System prompt (for chat models)
   */
  systemPrompt?: string;

  /**
   * Additional model-specific parameters
   */
  extra?: Record<string, any>;
}

/**
 * Options for reranking operations
 */
export interface RerankOptions {
  /**
   * Maximum number of results to return (top-k)
   */
  topK?: number;

  /**
   * Minimum score threshold (filter out low scores)
   */
  minScore?: number;

  /**
   * Return raw scores vs normalized scores
   */
  returnRawScores?: boolean;
}

/**
 * Provider capabilities (which operations are supported)
 */
export interface ProviderCapabilities {
  /**
   * Supports embedding generation
   */
  embedding: boolean;

  /**
   * Supports text generation
   */
  generation: boolean;

  /**
   * Supports reranking
   */
  reranking: boolean;

  /**
   * Maximum batch size for embeddings (null = no limit)
   */
  maxBatchSize?: number;

  /**
   * Maximum input tokens
   */
  maxInputTokens?: number;

  /**
   * Maximum output tokens
   */
  maxOutputTokens?: number;

  /**
   * Embedding dimensions
   */
  embeddingDimensions?: number;
}

/**
 * Provider health status
 */
export interface ProviderHealth {
  /**
   * Is the provider healthy and operational?
   */
  healthy: boolean;

  /**
   * Status message
   */
  message?: string;

  /**
   * Last successful operation timestamp
   */
  lastSuccess?: Date;

  /**
   * Last error timestamp
   */
  lastError?: Date;

  /**
   * Error count in current window
   */
  errorCount?: number;

  /**
   * Average latency in milliseconds
   */
  avgLatencyMs?: number;
}

// ============================================================================
// Error Types
// ============================================================================

/**
 * Base error for all provider errors
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly provider: ProviderType,
    public readonly originalCause?: Error
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/**
 * Provider initialization error
 */
export class InitializationError extends ProviderError {
  constructor(provider: ProviderType, message: string, cause?: Error) {
    super(message, provider, cause);
    this.name = 'InitializationError';
  }
}

/**
 * API authentication error
 */
export class AuthenticationError extends ProviderError {
  constructor(provider: ProviderType, message: string, cause?: Error) {
    super(message, provider, cause);
    this.name = 'AuthenticationError';
  }
}

/**
 * Rate limit error
 */
export class RateLimitError extends ProviderError {
  constructor(
    provider: ProviderType,
    message: string,
    public readonly retryAfter?: number, // seconds
    cause?: Error
  ) {
    super(message, provider, cause);
    this.name = 'RateLimitError';
  }
}

/**
 * Invalid request error (bad parameters, etc.)
 */
export class InvalidRequestError extends ProviderError {
  constructor(provider: ProviderType, message: string, cause?: Error) {
    super(message, provider, cause);
    this.name = 'InvalidRequestError';
  }
}

/**
 * Unsupported operation error
 */
export class UnsupportedOperationError extends ProviderError {
  constructor(
    provider: ProviderType,
    operation: ModelRole,
    message?: string
  ) {
    super(
      message || `Provider '${provider}' does not support '${operation}'`,
      provider
    );
    this.name = 'UnsupportedOperationError';
  }
}

/**
 * Network/timeout error
 */
export class NetworkError extends ProviderError {
  constructor(provider: ProviderType, message: string, cause?: Error) {
    super(message, provider, cause);
    this.name = 'NetworkError';
  }
}
