/**
 * Provider initialization - wires configuration with factory
 * 
 * This module provides the main entry point for initializing the provider system.
 */

import {
  ProviderFactory,
  registerProvider,
  setDefaultProviderFactory,
  getDefaultProviderFactory,
  hasDefaultProviderFactory,
} from './providers/factory.js';
import { createLlamaCppProvider } from './providers/llamacpp.js';
import { createOpenAIProvider } from './providers/openai.js';
import { createCohereProvider } from './providers/cohere.js';
import { createAnthropicProvider } from './providers/anthropic.js';
import { createHuggingFaceProvider } from './providers/huggingface.js';
import { createVoyageProvider } from './providers/voyage.js';
import { createGeminiProvider } from './providers/gemini.js';
import {
  loadConfig,
  configFileToProviderConfigs,
  getConfigStatus,
  checkMissingApiKeys,
} from './config.js';
import type { ProviderConfigFile } from './config-schema.js';
import type { LLMProvider, ModelRole } from './providers/base.js';

// ============================================================================
// Provider Registration
// ============================================================================

/**
 * Register all available providers
 * This is called automatically during initialization
 */
function registerAllProviders(): void {
  // Register LlamaCpp provider
  registerProvider('llamacpp', createLlamaCppProvider);

  registerProvider('openai', createOpenAIProvider);

  registerProvider('cohere', createCohereProvider);

  registerProvider('anthropic', createAnthropicProvider);

  registerProvider('huggingface', createHuggingFaceProvider);

  registerProvider('voyage', createVoyageProvider);

  registerProvider('gemini', createGeminiProvider);
}

// ============================================================================
// Initialization
// ============================================================================

/**
 * Initialize the provider system
 * 
 * Loads configuration from files and environment, validates it,
 * creates the provider factory, and sets it as the default.
 * 
 * @param options - Initialization options
 * @returns The initialized provider factory
 */
export async function initializeProviders(options?: {
  /**
   * Programmatic configuration (overrides file-based config)
   */
  config?: Partial<ProviderConfigFile>;

  /**
   * Project directory for finding .qmd/providers.yaml
   */
  projectDir?: string;

  /**
   * Skip loading user-level config (~/.config/qmd/providers.yaml)
   */
  skipUserConfig?: boolean;

  /**
   * Skip loading project-level config (.qmd/providers.yaml)
   */
  skipProjectConfig?: boolean;

  /**
   * Throw error if API keys are missing (default: true)
   */
  requireApiKeys?: boolean;

  /**
   * Set as default factory (default: true)
   */
  setAsDefault?: boolean;
}): Promise<ProviderFactory> {
  // Register all available providers
  registerAllProviders();

  // Load configuration
  const config = await loadConfig(options?.config, {
    projectDir: options?.projectDir,
    skipUserConfig: options?.skipUserConfig,
    skipProjectConfig: options?.skipProjectConfig,
  });

  // Check for missing API keys
  if (options?.requireApiKeys !== false) {
    const { missing, warnings } = checkMissingApiKeys(config);
    
    if (missing.length > 0) {
      throw new Error(
        `Missing required API keys:\n${missing.map((k) => `  - ${k}`).join('\n')}\n\n` +
        `Set these environment variables or add them to your config file.`
      );
    }

    if (warnings.length > 0) {
      console.warn(
        `Warning: Unresolved environment variables:\n${warnings.map((w) => `  - ${w}`).join('\n')}`
      );
    }
  }

  // Convert config to provider configs
  const providerConfigs = configFileToProviderConfigs(config);

  // Create factory
  const factory = new ProviderFactory(providerConfigs);

  // Set as default if requested
  if (options?.setAsDefault !== false) {
    setDefaultProviderFactory(factory);
  }

  return factory;
}

/**
 * Initialize providers with defaults (for backward compatibility)
 * 
 * This is the simplest way to initialize - uses all defaults (local models).
 * Automatically called by CLI/SDK if no explicit initialization is done.
 */
export async function initializeDefaultProviders(): Promise<ProviderFactory> {
  if (hasDefaultProviderFactory()) {
    return getDefaultProviderFactory();
  }

  return initializeProviders({
    requireApiKeys: false, // Don't require API keys for default config
  });
}

/**
 * Get or initialize default provider factory
 * 
 * Safe wrapper that ensures the factory is initialized.
 * Used by CLI commands and SDK functions.
 */
export async function getOrInitializeFactory(): Promise<ProviderFactory> {
  if (hasDefaultProviderFactory()) {
    return getDefaultProviderFactory();
  }

  return initializeDefaultProviders();
}

/**
 * Get provider for a specific model role.
 */
export async function getProviderForRole(role: ModelRole): Promise<LLMProvider> {
  const factory = await getOrInitializeFactory();
  return factory.getProvider(role);
}

/**
 * Get configured model name for a role.
 */
export async function getModelForRole(role: ModelRole): Promise<string | undefined> {
  const factory = await getOrInitializeFactory();
  return factory.getConfigSummary()[role].model;
}

// ============================================================================
// Configuration Inspection
// ============================================================================

/**
 * Get current configuration status (for `qmd status` command)
 */
export async function getProviderConfigStatus(options?: {
  projectDir?: string;
}): Promise<{
  sources: {
    userConfigPath: string;
    userConfigExists: boolean;
    projectConfigPath: string | null;
    projectConfigExists: boolean;
  };
  config: ProviderConfigFile;
  providers: {
    embedding: { type: string; model?: string };
    reranking: { type: string; model?: string };
    generation: { type: string; model?: string };
  };
  apiKeys: {
    missing: string[];
    warnings: string[];
  };
}> {
  const status = await getConfigStatus(options);
  const apiKeys = checkMissingApiKeys(status.effectiveConfig);

  return {
    sources: {
      userConfigPath: status.userConfigPath,
      userConfigExists: status.userConfigExists,
      projectConfigPath: status.projectConfigPath,
      projectConfigExists: status.projectConfigExists,
    },
    config: status.effectiveConfig,
    providers: {
      embedding: {
        type: status.effectiveConfig.providers.embedding?.type || 'llamacpp',
        model: (status.effectiveConfig.providers.embedding as any)?.model,
      },
      reranking: {
        type: status.effectiveConfig.providers.reranking?.type || 'llamacpp',
        model: (status.effectiveConfig.providers.reranking as any)?.model,
      },
      generation: {
        type: status.effectiveConfig.providers.generation?.type || 'llamacpp',
        model: (status.effectiveConfig.providers.generation as any)?.model,
      },
    },
    apiKeys,
  };
}

// ============================================================================
// Exports
// ============================================================================

// Re-export key types for convenience
export type { ProviderFactory } from './providers/factory.js';
export type { LLMProvider, ProviderType, ModelRole } from './providers/base.js';
export type { ProviderConfigFile } from './config-schema.js';
