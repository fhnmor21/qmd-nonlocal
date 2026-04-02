/**
 * Provider factory - creates and caches LLM provider instances
 */

import type {
  LLMProvider,
  ProviderConfig,
  ProviderType,
  ModelRole,
} from './base.js';
import { ProviderError, UnsupportedOperationError } from './base.js';

// ============================================================================
// Provider Registry
// ============================================================================

/**
 * Provider constructor/loader function
 */
type ProviderLoader = (config: ProviderConfig) => Promise<LLMProvider>;

/**
 * Registry of available providers (lazy-loaded)
 */
const providerLoaders = new Map<ProviderType, ProviderLoader>();

/**
 * Register a provider loader
 */
export function registerProvider(
  type: ProviderType,
  loader: ProviderLoader
): void {
  providerLoaders.set(type, loader);
}

/**
 * Get all registered provider types
 */
export function getRegisteredProviders(): ProviderType[] {
  return Array.from(providerLoaders.keys());
}

// ============================================================================
// Provider Cache
// ============================================================================

/**
 * Cache key for provider instances
 */
interface ProviderCacheKey {
  type: ProviderType;
  role: ModelRole;
  configHash: string; // Hash of config for cache key
}

/**
 * Provider instance cache (avoid recreating providers)
 */
const providerCache = new Map<string, LLMProvider>();

/**
 * Generate cache key from provider config
 */
function getCacheKey(
  type: ProviderType,
  role: ModelRole,
  config: ProviderConfig
): string {
  // Create a deterministic hash of the config
  const configStr = JSON.stringify({
    ...config,
    // Exclude fields that don't affect provider behavior
    debug: undefined,
  });
  
  // Simple hash function (could use crypto.createHash in production)
  let hash = 0;
  for (let i = 0; i < configStr.length; i++) {
    const char = configStr.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  
  return `${type}:${role}:${hash.toString(36)}`;
}

/**
 * Get provider from cache or create new instance
 */
async function getOrCreateProvider(
  type: ProviderType,
  role: ModelRole,
  config: ProviderConfig
): Promise<LLMProvider> {
  const cacheKey = getCacheKey(type, role, config);
  
  // Check cache first
  let provider = providerCache.get(cacheKey);
  if (provider) {
    return provider;
  }
  
  // Create new provider
  const loader = providerLoaders.get(type);
  if (!loader) {
    throw new ProviderError(
      `Provider '${type}' is not registered. Available providers: ${Array.from(providerLoaders.keys()).join(', ')}`,
      type
    );
  }
  
  provider = await loader(config);
  
  // Verify capabilities
  const capabilities = provider.getCapabilities();
  const requiredCapability = getRequiredCapability(role);
  
  if (!capabilities[requiredCapability]) {
    throw new UnsupportedOperationError(
      type,
      role,
      `Provider '${type}' does not support '${role}' (${requiredCapability} capability missing)`
    );
  }
  
  // Initialize provider
  await provider.initialize();
  
  // Cache it
  providerCache.set(cacheKey, provider);
  
  return provider;
}

/**
 * Map model role to capability field
 */
function getRequiredCapability(
  role: ModelRole
): 'embedding' | 'generation' | 'reranking' {
  switch (role) {
    case 'embedding':
      return 'embedding';
    case 'generation':
      return 'generation';
    case 'reranking':
      return 'reranking';
  }
}

/**
 * Clear provider cache (useful for tests or config reload)
 */
export async function clearProviderCache(): Promise<void> {
  // Dispose all cached providers
  const providers = Array.from(providerCache.values());
  await Promise.allSettled(providers.map((p) => p.dispose()));
  
  providerCache.clear();
}

/**
 * Get cache statistics
 */
export function getProviderCacheStats(): {
  size: number;
  providers: Array<{ type: ProviderType; role: ModelRole }>;
} {
  const providers: Array<{ type: ProviderType; role: ModelRole }> = [];
  
  for (const [key, provider] of providerCache.entries()) {
    const [type, role] = key.split(':') as [ProviderType, ModelRole];
    providers.push({ type, role });
  }
  
  return {
    size: providerCache.size,
    providers,
  };
}

// ============================================================================
// Provider Factory
// ============================================================================

/**
 * Configuration for all model roles
 */
export interface RoleBasedProviderConfig {
  /**
   * Provider config for embedding model
   */
  embedding: ProviderConfig;

  /**
   * Provider config for reranking model
   */
  reranking: ProviderConfig;

  /**
   * Provider config for generation model (query expansion, etc.)
   */
  generation: ProviderConfig;
}

/**
 * Provider factory - creates providers for different roles
 */
export class ProviderFactory {
  private roleConfigs: RoleBasedProviderConfig;

  constructor(roleConfigs: RoleBasedProviderConfig) {
    this.roleConfigs = roleConfigs;
  }

  /**
   * Get provider for embedding operations
   */
  async getEmbeddingProvider(): Promise<LLMProvider> {
    return getOrCreateProvider(
      this.roleConfigs.embedding.type,
      'embedding',
      this.roleConfigs.embedding
    );
  }

  /**
   * Get provider for reranking operations
   */
  async getRerankingProvider(): Promise<LLMProvider> {
    return getOrCreateProvider(
      this.roleConfigs.reranking.type,
      'reranking',
      this.roleConfigs.reranking
    );
  }

  /**
   * Get provider for generation operations (query expansion)
   */
  async getGenerationProvider(): Promise<LLMProvider> {
    return getOrCreateProvider(
      this.roleConfigs.generation.type,
      'generation',
      this.roleConfigs.generation
    );
  }

  /**
   * Get provider for a specific role
   */
  async getProvider(role: ModelRole): Promise<LLMProvider> {
    switch (role) {
      case 'embedding':
        return this.getEmbeddingProvider();
      case 'reranking':
        return this.getRerankingProvider();
      case 'generation':
        return this.getGenerationProvider();
    }
  }

  /**
   * Get all active providers (for health checks, etc.)
   */
  async getAllProviders(): Promise<{
    embedding: LLMProvider;
    reranking: LLMProvider;
    generation: LLMProvider;
  }> {
    const [embedding, reranking, generation] = await Promise.all([
      this.getEmbeddingProvider(),
      this.getRerankingProvider(),
      this.getGenerationProvider(),
    ]);

    return { embedding, reranking, generation };
  }

  /**
   * Check health of all providers
   */
  async checkHealth(): Promise<{
    embedding: { healthy: boolean; message?: string };
    reranking: { healthy: boolean; message?: string };
    generation: { healthy: boolean; message?: string };
  }> {
    const providers = await this.getAllProviders();

    const [embeddingHealth, rerankingHealth, generationHealth] =
      await Promise.allSettled([
        providers.embedding.getHealth(),
        providers.reranking.getHealth(),
        providers.generation.getHealth(),
      ]);

    return {
      embedding:
        embeddingHealth.status === 'fulfilled'
          ? embeddingHealth.value
          : { healthy: false, message: embeddingHealth.reason?.message },
      reranking:
        rerankingHealth.status === 'fulfilled'
          ? rerankingHealth.value
          : { healthy: false, message: rerankingHealth.reason?.message },
      generation:
        generationHealth.status === 'fulfilled'
          ? generationHealth.value
          : { healthy: false, message: generationHealth.reason?.message },
    };
  }

  /**
   * Get provider configuration summary
   */
  getConfigSummary(): {
    embedding: { type: ProviderType; model?: string };
    reranking: { type: ProviderType; model?: string };
    generation: { type: ProviderType; model?: string };
  } {
    return {
      embedding: {
        type: this.roleConfigs.embedding.type,
        model: (this.roleConfigs.embedding as any).model,
      },
      reranking: {
        type: this.roleConfigs.reranking.type,
        model: (this.roleConfigs.reranking as any).model,
      },
      generation: {
        type: this.roleConfigs.generation.type,
        model: (this.roleConfigs.generation as any).model,
      },
    };
  }

  /**
   * Update configuration for a specific role (clears cache for that role)
   */
  async updateRoleConfig(
    role: ModelRole,
    config: ProviderConfig
  ): Promise<void> {
    this.roleConfigs[role] = config;
    
    // Clear cached provider for this role
    const cacheKey = getCacheKey(config.type, role, config);
    const provider = providerCache.get(cacheKey);
    if (provider) {
      await provider.dispose();
      providerCache.delete(cacheKey);
    }
  }

  /**
   * Dispose all providers and clear cache
   */
  async dispose(): Promise<void> {
    await clearProviderCache();
  }
}

// ============================================================================
// Default Provider Factory (singleton)
// ============================================================================

let defaultFactory: ProviderFactory | null = null;

/**
 * Set the default provider factory (used by CLI, SDK, MCP)
 */
export function setDefaultProviderFactory(factory: ProviderFactory): void {
  defaultFactory = factory;
}

/**
 * Get the default provider factory
 * Throws if not initialized (caller must set it first via config)
 */
export function getDefaultProviderFactory(): ProviderFactory {
  if (!defaultFactory) {
    throw new Error(
      'Default provider factory not initialized. Call setDefaultProviderFactory() first or load configuration.'
    );
  }
  return defaultFactory;
}

/**
 * Check if default factory is set
 */
export function hasDefaultProviderFactory(): boolean {
  return defaultFactory !== null;
}

/**
 * Clear the default factory (useful for tests)
 */
export async function clearDefaultProviderFactory(): Promise<void> {
  if (defaultFactory) {
    await defaultFactory.dispose();
    defaultFactory = null;
  }
}
