/**
 * Configuration loader for QMD providers
 * 
 * Handles loading, parsing, and resolving provider configurations from:
 * 1. YAML files (~/.config/qmd/providers.yaml, .qmd/providers.yaml)
 * 2. Environment variables
 * 3. Programmatic configuration (SDK)
 * 
 * Priority: Programmatic > Project YAML > User YAML > Defaults
 */

import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type {
  ProviderConfig,
  ProviderType,
} from './providers/base.js';
import {
  type ProviderConfigFile,
  type ProviderConfigYAML,
  type GlobalSettings,
  DEFAULT_PROVIDER_CONFIG,
  validateConfigFile,
  fillDefaultRoles,
  ConfigValidationError,
} from './config-schema.js';
import type { RoleBasedProviderConfig } from './providers/factory.js';

// Will import yaml dynamically to avoid hard dependency
let yaml: any = null;

/**
 * Lazy-load js-yaml (graceful degradation if not installed)
 */
async function getYaml(): Promise<any> {
  if (yaml !== null) {
    return yaml;
  }

  try {
    yaml = await import('js-yaml');
    return yaml;
  } catch (error) {
    throw new Error(
      'js-yaml is not installed. Run: bun add js-yaml @types/js-yaml'
    );
  }
}

// ============================================================================
// Configuration Paths
// ============================================================================

/**
 * Get user-level config directory (~/.config/qmd)
 */
export function getUserConfigDir(): string {
  const xdgConfigHome = process.env.XDG_CONFIG_HOME;
  if (xdgConfigHome) {
    return join(xdgConfigHome, 'qmd');
  }
  return join(homedir(), '.config', 'qmd');
}

/**
 * Get user-level provider config path
 */
export function getUserConfigPath(): string {
  return join(getUserConfigDir(), 'providers.yaml');
}

/**
 * Get project-level config directory (.qmd in current or parent directories)
 */
export function getProjectConfigDir(startDir?: string): string | null {
  let dir = startDir || process.cwd();

  // Walk up the directory tree looking for .qmd/
  while (true) {
    const configDir = join(dir, '.qmd');
    if (existsSync(configDir)) {
      return configDir;
    }

    const parent = resolve(dir, '..');
    if (parent === dir) {
      // Reached root
      return null;
    }
    dir = parent;
  }
}

/**
 * Get project-level provider config path
 */
export function getProjectConfigPath(startDir?: string): string | null {
  const configDir = getProjectConfigDir(startDir);
  return configDir ? join(configDir, 'providers.yaml') : null;
}

// ============================================================================
// Environment Variable Substitution
// ============================================================================

/**
 * Substitute environment variables in a string
 * 
 * Supports:
 * - ${VAR_NAME}
 * - ${VAR_NAME:-default}
 * - $VAR_NAME (simple)
 */
function substituteEnvVars(value: string): string {
  // Handle ${VAR_NAME:-default}
  value = value.replace(/\$\{([A-Z_][A-Z0-9_]*)(:-([^}]+))?\}/g, (_, varName, __, defaultValue) => {
    const envValue = process.env[varName];
    if (envValue !== undefined) {
      return envValue;
    }
    if (defaultValue !== undefined) {
      return defaultValue;
    }
    // Leave unresolved if no default and var not found
    return `\${${varName}}`;
  });

  // Handle simple $VAR_NAME
  value = value.replace(/\$([A-Z_][A-Z0-9_]*)/g, (_, varName) => {
    return process.env[varName] || `$${varName}`;
  });

  return value;
}

/**
 * Recursively substitute environment variables in an object
 */
function substituteEnvVarsInObject<T>(obj: T): T {
  if (typeof obj === 'string') {
    return substituteEnvVars(obj) as any;
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => substituteEnvVarsInObject(item)) as any;
  }

  if (typeof obj === 'object' && obj !== null) {
    const result: any = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = substituteEnvVarsInObject(value);
    }
    return result;
  }

  return obj;
}

// ============================================================================
// Configuration Loading
// ============================================================================

/**
 * Load and parse a YAML config file
 */
async function loadYamlFile(path: string): Promise<ProviderConfigFile | null> {
  if (!existsSync(path)) {
    return null;
  }

  try {
    const yamlLib = await getYaml();
    const content = readFileSync(path, 'utf-8');
    const data = yamlLib.load(content);

    // Substitute environment variables
    const substituted = substituteEnvVarsInObject(data);

    // Validate
    return validateConfigFile(substituted);
  } catch (error) {
    if (error instanceof ConfigValidationError) {
      throw error;
    }
    throw new ConfigValidationError(
      `Failed to load config from ${path}: ${error}`
    );
  }
}

/**
 * Merge two config files (later config overrides earlier)
 */
function mergeConfigs(
  base: ProviderConfigFile,
  override: ProviderConfigFile
): ProviderConfigFile {
  return {
    version: override.version || base.version,
    providers: {
      embedding: override.providers.embedding || base.providers.embedding,
      reranking: override.providers.reranking || base.providers.reranking,
      generation: override.providers.generation || base.providers.generation,
    },
    settings: {
      ...base.settings,
      ...override.settings,
    },
  };
}

/**
 * Load configuration from all sources and merge
 * 
 * Priority (highest to lowest):
 * 1. Programmatic config (passed as parameter)
 * 2. Project-level YAML (.qmd/providers.yaml)
 * 3. User-level YAML (~/.config/qmd/providers.yaml)
 * 4. Defaults (all local models)
 */
export async function loadConfig(
  programmaticConfig?: Partial<ProviderConfigFile>,
  options?: {
    projectDir?: string;
    skipUserConfig?: boolean;
    skipProjectConfig?: boolean;
  }
): Promise<ProviderConfigFile> {
  let config = DEFAULT_PROVIDER_CONFIG;

  // Load user-level config
  if (!options?.skipUserConfig) {
    const userConfigPath = getUserConfigPath();
    const userConfig = await loadYamlFile(userConfigPath);
    if (userConfig) {
      config = mergeConfigs(config, userConfig);
    }
  }

  // Load project-level config
  if (!options?.skipProjectConfig) {
    const projectConfigPath = getProjectConfigPath(options?.projectDir);
    if (projectConfigPath) {
      const projectConfig = await loadYamlFile(projectConfigPath);
      if (projectConfig) {
        config = mergeConfigs(config, projectConfig);
      }
    }
  }

  // Apply programmatic config
  if (programmaticConfig) {
    config = mergeConfigs(config, programmaticConfig as ProviderConfigFile);
  }

  // Fill in missing roles with defaults
  return fillDefaultRoles(config);
}

/**
 * Convert YAML config to ProviderConfig (resolve API keys from env)
 */
function yamlToProviderConfig(
  yaml: ProviderConfigYAML,
  type: ProviderType
): ProviderConfig {
  // Base fields
  const base = {
    type: yaml.type,
    apiKey: yaml.apiKey,
    endpoint: yaml.endpoint,
    timeout: yaml.timeout,
    maxRetries: yaml.maxRetries,
    debug: yaml.debug,
  };

  // Type-specific fields
  switch (yaml.type) {
    case 'llamacpp':
      return {
        ...base,
        type: 'llamacpp',
        model: yaml.model,
        gpuLayers: (yaml as any).gpuLayers,
        contextSize: (yaml as any).contextSize,
        batchSize: (yaml as any).batchSize,
      };

    case 'openai':
      return {
        ...base,
        type: 'openai',
        model: (yaml as any).model,
        organization: (yaml as any).organization,
      };

    case 'cohere':
      return {
        ...base,
        type: 'cohere',
        model: (yaml as any).model,
        inputType: (yaml as any).inputType,
      };

    case 'anthropic':
      return {
        ...base,
        type: 'anthropic',
        model: (yaml as any).model,
      };

    case 'huggingface':
      return {
        ...base,
        type: 'huggingface',
        model: (yaml as any).model,
      };

    case 'voyage':
      return {
        ...base,
        type: 'voyage',
        model: (yaml as any).model,
        inputType: (yaml as any).inputType,
      };

    case 'gemini':
      return {
        ...base,
        type: 'gemini',
        model: (yaml as any).model,
        taskType: (yaml as any).taskType,
        outputDimensionality: (yaml as any).outputDimensionality,
      };

    default:
      throw new ConfigValidationError(`Unknown provider type: ${type}`);
  }
}

/**
 * Convert config file to role-based provider configs (ready for factory)
 */
export function configFileToProviderConfigs(
  configFile: ProviderConfigFile
): RoleBasedProviderConfig {
  const filled = fillDefaultRoles(configFile);

  return {
    embedding: yamlToProviderConfig(
      filled.providers.embedding!,
      filled.providers.embedding!.type
    ),
    reranking: yamlToProviderConfig(
      filled.providers.reranking!,
      filled.providers.reranking!.type
    ),
    generation: yamlToProviderConfig(
      filled.providers.generation!,
      filled.providers.generation!.type
    ),
  };
}

/**
 * Get global settings from config
 */
export function getGlobalSettings(
  configFile: ProviderConfigFile
): GlobalSettings {
  return configFile.settings || DEFAULT_PROVIDER_CONFIG.settings || {};
}

// ============================================================================
// Configuration Status
// ============================================================================

/**
 * Configuration source information
 */
export interface ConfigSource {
  userConfigPath: string;
  userConfigExists: boolean;
  projectConfigPath: string | null;
  projectConfigExists: boolean;
  effectiveConfig: ProviderConfigFile;
}

/**
 * Get current configuration status
 */
export async function getConfigStatus(
  options?: {
    projectDir?: string;
  }
): Promise<ConfigSource> {
  const userConfigPath = getUserConfigPath();
  const projectConfigPath = getProjectConfigPath(options?.projectDir);

  const config = await loadConfig(undefined, options);

  return {
    userConfigPath,
    userConfigExists: existsSync(userConfigPath),
    projectConfigPath,
    projectConfigExists: projectConfigPath ? existsSync(projectConfigPath) : false,
    effectiveConfig: config,
  };
}

/**
 * Check if API keys are missing for the current config
 */
export function checkMissingApiKeys(
  config: ProviderConfigFile
): { missing: string[]; warnings: string[] } {
  const missing: string[] = [];
  const warnings: string[] = [];

  for (const [role, providerConfig] of Object.entries(config.providers)) {
    if (!providerConfig) continue;

    // Skip local providers
    if (providerConfig.type === 'llamacpp') {
      continue;
    }

    // Check if API key is set
    const apiKey = providerConfig.apiKey;
    if (!apiKey) {
      if (providerConfig.type === 'gemini') {
        const geminiApiKey = process.env.GEMINI_API_KEY;
        const googleAiApiKey = process.env.GOOGLE_AI_API_KEY;
        if (!geminiApiKey && !googleAiApiKey) {
          missing.push(`GEMINI_API_KEY or GOOGLE_AI_API_KEY (for ${role})`);
        }
      } else {
        // Try to find it in environment
        const envVarName = getEnvVarNameForProvider(providerConfig.type);
        const envValue = process.env[envVarName];

        if (!envValue) {
          missing.push(`${envVarName} (for ${role})`);
        }
      }
    } else if (apiKey.startsWith('${') && apiKey.endsWith('}')) {
      // Unresolved environment variable
      const varName = apiKey.slice(2, -1);
      warnings.push(`${varName} is not set (for ${role})`);
    }
  }

  return { missing, warnings };
}

/**
 * Get environment variable name for a provider type
 */
function getEnvVarNameForProvider(type: ProviderType): string {
  switch (type) {
    case 'openai':
      return 'OPENAI_API_KEY';
    case 'cohere':
      return 'COHERE_API_KEY';
    case 'anthropic':
      return 'ANTHROPIC_API_KEY';
    case 'huggingface':
      return 'HUGGINGFACE_API_KEY';
    case 'voyage':
      return 'VOYAGE_API_KEY';
    case 'gemini':
      return 'GEMINI_API_KEY';
    default:
      return '';
  }
}
