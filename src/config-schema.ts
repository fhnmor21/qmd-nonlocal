/**
 * Configuration schema for QMD providers
 * 
 * Defines the structure of the YAML configuration file and validates it.
 */

import type {
  ProviderType,
  ModelRole,
} from './providers/base.js';

// ============================================================================
// YAML Configuration Schema
// ============================================================================

/**
 * Top-level configuration file structure
 * 
 * Example YAML:
 * ```yaml
 * version: 1
 * 
 * providers:
 *   embedding:
 *     type: openai
 *     model: text-embedding-3-small
 *     apiKey: ${OPENAI_API_KEY}
 *   
 *   reranking:
 *     type: cohere
 *     model: rerank-english-v3.0
 *     apiKey: ${COHERE_API_KEY}
 *   
 *   generation:
 *     type: openai
 *     model: gpt-4o-mini
 *     apiKey: ${OPENAI_API_KEY}
 * ```
 */
export interface ProviderConfigFile {
  /**
   * Config file version (for future migrations)
   */
  version: number;

  /**
   * Provider configurations for each model role
   */
  providers: {
    embedding?: ProviderConfigYAML;
    reranking?: ProviderConfigYAML;
    generation?: ProviderConfigYAML;
  };

  /**
   * Global settings
   */
  settings?: GlobalSettings;
}

/**
 * Provider configuration as it appears in YAML
 * (before environment variable substitution)
 */
export type ProviderConfigYAML =
  | LlamaCppConfigYAML
  | OpenAIConfigYAML
  | CohereConfigYAML
  | AnthropicConfigYAML
  | HuggingFaceConfigYAML
  | VoyageConfigYAML
  | GeminiConfigYAML;

/**
 * Base YAML config (common fields)
 */
interface BaseConfigYAML {
  type: ProviderType;
  apiKey?: string;
  endpoint?: string;
  timeout?: number;
  maxRetries?: number;
  debug?: boolean;
}

/**
 * LlamaCpp config in YAML
 */
export interface LlamaCppConfigYAML extends BaseConfigYAML {
  type: 'llamacpp';
  model?: string;
  gpuLayers?: number;
  contextSize?: number;
  batchSize?: number;
}

/**
 * OpenAI config in YAML
 */
export interface OpenAIConfigYAML extends BaseConfigYAML {
  type: 'openai';
  model: string;
  organization?: string;
}

/**
 * Cohere config in YAML
 */
export interface CohereConfigYAML extends BaseConfigYAML {
  type: 'cohere';
  model: string;
  inputType?: 'search_document' | 'search_query';
}

/**
 * Anthropic config in YAML
 */
export interface AnthropicConfigYAML extends BaseConfigYAML {
  type: 'anthropic';
  model: string;
}

/**
 * HuggingFace config in YAML
 */
export interface HuggingFaceConfigYAML extends BaseConfigYAML {
  type: 'huggingface';
  model: string;
}

/**
 * Voyage config in YAML
 */
export interface VoyageConfigYAML extends BaseConfigYAML {
  type: 'voyage';
  model: string;
  inputType?: 'document' | 'query';
}

/**
 * Gemini config in YAML
 */
export interface GeminiConfigYAML extends BaseConfigYAML {
  type: 'gemini';
  model: string;
  taskType?:
    | 'RETRIEVAL_QUERY'
    | 'RETRIEVAL_DOCUMENT'
    | 'SEMANTIC_SIMILARITY'
    | 'CLASSIFICATION'
    | 'CLUSTERING';
  outputDimensionality?: number;
}

/**
 * Global settings
 */
export interface GlobalSettings {
  /**
   * Enable cost tracking
   */
  trackCosts?: boolean;

  /**
   * Cost tracking database path
   */
  costDbPath?: string;

  /**
   * Retry configuration
   */
  retry?: {
    enabled?: boolean;
    maxAttempts?: number;
    backoffMs?: number;
  };

  /**
   * Circuit breaker configuration
   */
  circuitBreaker?: {
    enabled?: boolean;
    failureThreshold?: number;
    resetTimeoutMs?: number;
  };
}

// ============================================================================
// Default Configurations
// ============================================================================

/**
 * Default provider configuration (backward compatible - all local models)
 */
export const DEFAULT_PROVIDER_CONFIG: ProviderConfigFile = {
  version: 1,
  providers: {
    embedding: {
      type: 'llamacpp',
      model: 'hf:nomic-ai/nomic-embed-text-v1.5-GGUF/nomic-embed-text-v1.5.Q8_0.gguf',
    },
    reranking: {
      type: 'llamacpp',
      model: 'hf:Qwen/Qwen2.5-Reranker-0.6B-GGUF/qwen3-reranker-0.6b-q8_0.gguf',
    },
    generation: {
      type: 'llamacpp',
      model: 'hf:unsloth/Qwen3-Instruct-1.7B-1-rank-GGUF/Qwen3-Instruct-1.7B-1-rank-Q8_0.gguf',
    },
  },
  settings: {
    trackCosts: true,
    retry: {
      enabled: true,
      maxAttempts: 3,
      backoffMs: 1000,
    },
    circuitBreaker: {
      enabled: true,
      failureThreshold: 5,
      resetTimeoutMs: 60000,
    },
  },
};

/**
 * Recommended cloud configuration (for users who want to use cloud APIs)
 */
export const RECOMMENDED_CLOUD_CONFIG: ProviderConfigFile = {
  version: 1,
  providers: {
    embedding: {
      type: 'openai',
      model: 'text-embedding-3-small',
      apiKey: '${OPENAI_API_KEY}',
    },
    reranking: {
      type: 'cohere',
      model: 'rerank-english-v3.0',
      apiKey: '${COHERE_API_KEY}',
    },
    generation: {
      type: 'openai',
      model: 'gpt-4o-mini',
      apiKey: '${OPENAI_API_KEY}',
    },
  },
  settings: {
    trackCosts: true,
    retry: {
      enabled: true,
      maxAttempts: 3,
      backoffMs: 1000,
    },
  },
};

// ============================================================================
// Validation
// ============================================================================

/**
 * Validation error
 */
export class ConfigValidationError extends Error {
  constructor(message: string, public readonly path?: string) {
    super(path ? `${path}: ${message}` : message);
    this.name = 'ConfigValidationError';
  }
}

/**
 * Validate provider configuration
 */
export function validateProviderConfig(
  config: unknown,
  role: ModelRole
): ProviderConfigYAML {
  if (typeof config !== 'object' || config === null) {
    throw new ConfigValidationError(
      `Provider config for '${role}' must be an object`
    );
  }

  const obj = config as Record<string, unknown>;

  // Validate type
  if (!obj.type || typeof obj.type !== 'string') {
    throw new ConfigValidationError(
      `Provider config for '${role}' must have a 'type' field`,
      'type'
    );
  }

  const validTypes: ProviderType[] = [
    'llamacpp',
    'openai',
    'cohere',
    'anthropic',
    'huggingface',
    'voyage',
    'gemini',
  ];
  if (!validTypes.includes(obj.type as ProviderType)) {
    throw new ConfigValidationError(
      `Invalid provider type '${obj.type}'. Valid types: ${validTypes.join(', ')}`,
      'type'
    );
  }

  // Type-specific validation
  switch (obj.type) {
    case 'openai':
      if (!obj.model || typeof obj.model !== 'string') {
        throw new ConfigValidationError(
          `OpenAI provider requires 'model' field`,
          'model'
        );
      }
      break;

    case 'cohere':
      if (!obj.model || typeof obj.model !== 'string') {
        throw new ConfigValidationError(
          `Cohere provider requires 'model' field`,
          'model'
        );
      }
      break;

    case 'anthropic':
      if (!obj.model || typeof obj.model !== 'string') {
        throw new ConfigValidationError(
          `Anthropic provider requires 'model' field`,
          'model'
        );
      }
      break;

    case 'huggingface':
      if (!obj.model || typeof obj.model !== 'string') {
        throw new ConfigValidationError(
          `HuggingFace provider requires 'model' field`,
          'model'
        );
      }
      break;

    case 'voyage':
      if (!obj.model || typeof obj.model !== 'string') {
        throw new ConfigValidationError(
          `Voyage provider requires 'model' field`,
          'model'
        );
      }
      break;

    case 'llamacpp':
      // Model is optional for llamacpp (uses defaults)
      break;

    case 'gemini': {
      if (!obj.model || typeof obj.model !== 'string') {
        throw new ConfigValidationError(
          `Gemini provider requires 'model' field`,
          'model'
        );
      }

      if (obj.outputDimensionality !== undefined) {
        if (
          typeof obj.outputDimensionality !== 'number'
          || !Number.isInteger(obj.outputDimensionality)
          || obj.outputDimensionality <= 0
        ) {
          throw new ConfigValidationError(
            `Gemini 'outputDimensionality' must be a positive integer`,
            'outputDimensionality'
          );
        }
      }

      if (obj.taskType !== undefined) {
        const validTaskTypes = [
          'RETRIEVAL_QUERY',
          'RETRIEVAL_DOCUMENT',
          'SEMANTIC_SIMILARITY',
          'CLASSIFICATION',
          'CLUSTERING',
        ];

        if (
          typeof obj.taskType !== 'string'
          || !validTaskTypes.includes(obj.taskType)
        ) {
          throw new ConfigValidationError(
            `Gemini 'taskType' must be one of: ${validTaskTypes.join(', ')}`,
            'taskType'
          );
        }
      }

      break;
    }
  }

  return config as ProviderConfigYAML;
}

/**
 * Validate entire config file
 */
export function validateConfigFile(data: unknown): ProviderConfigFile {
  if (typeof data !== 'object' || data === null) {
    throw new ConfigValidationError('Config file must be an object');
  }

  const obj = data as Record<string, unknown>;

  // Validate version
  if (typeof obj.version !== 'number' || obj.version !== 1) {
    throw new ConfigValidationError(
      'Config file must have version: 1',
      'version'
    );
  }

  // Validate providers
  if (!obj.providers || typeof obj.providers !== 'object') {
    throw new ConfigValidationError(
      'Config file must have a "providers" section',
      'providers'
    );
  }

  const providers = obj.providers as Record<string, unknown>;

  // Validate each role
  const validatedProviders: ProviderConfigFile['providers'] = {};

  if (providers.embedding) {
    validatedProviders.embedding = validateProviderConfig(
      providers.embedding,
      'embedding'
    );
  }

  if (providers.reranking) {
    validatedProviders.reranking = validateProviderConfig(
      providers.reranking,
      'reranking'
    );
  }

  if (providers.generation) {
    validatedProviders.generation = validateProviderConfig(
      providers.generation,
      'generation'
    );
  }

  // At least one provider must be configured
  if (
    !validatedProviders.embedding &&
    !validatedProviders.reranking &&
    !validatedProviders.generation
  ) {
    throw new ConfigValidationError(
      'At least one provider (embedding, reranking, or generation) must be configured',
      'providers'
    );
  }

  return {
    version: 1,
    providers: validatedProviders,
    settings: obj.settings as GlobalSettings | undefined,
  };
}

/**
 * Fill in missing roles with defaults (backward compatibility)
 */
export function fillDefaultRoles(
  config: ProviderConfigFile
): Required<Pick<ProviderConfigFile, 'version' | 'providers'>> & {
  settings?: GlobalSettings;
} {
  return {
    version: config.version,
    providers: {
      embedding:
        config.providers.embedding || DEFAULT_PROVIDER_CONFIG.providers.embedding!,
      reranking:
        config.providers.reranking || DEFAULT_PROVIDER_CONFIG.providers.reranking!,
      generation:
        config.providers.generation ||
        DEFAULT_PROVIDER_CONFIG.providers.generation!,
    },
    settings: config.settings || DEFAULT_PROVIDER_CONFIG.settings,
  };
}

/**
 * Check if a config uses all local models (no API keys needed)
 */
export function isLocalOnlyConfig(config: ProviderConfigFile): boolean {
  const providers = [
    config.providers.embedding,
    config.providers.reranking,
    config.providers.generation,
  ];

  return providers.every(
    (provider) => !provider || provider.type === 'llamacpp'
  );
}

/**
 * Get list of required API keys for a config
 */
export function getRequiredApiKeys(config: ProviderConfigFile): string[] {
  const keys = new Set<string>();

  for (const provider of Object.values(config.providers)) {
    if (!provider || provider.type === 'llamacpp') {
      continue;
    }

    // Map provider type to env var name
    switch (provider.type) {
      case 'openai':
        keys.add('OPENAI_API_KEY');
        break;
      case 'cohere':
        keys.add('COHERE_API_KEY');
        break;
      case 'anthropic':
        keys.add('ANTHROPIC_API_KEY');
        break;
      case 'huggingface':
        keys.add('HUGGINGFACE_API_KEY');
        break;
      case 'voyage':
        keys.add('VOYAGE_API_KEY');
        break;
      case 'gemini':
        keys.add('GEMINI_API_KEY (or GOOGLE_AI_API_KEY)');
        break;
    }
  }

  return Array.from(keys);
}
