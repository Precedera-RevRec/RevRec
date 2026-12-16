// Builds provider instances from saved configuration. The host passes secret getters; the
// secrets themselves never live in settings or reach the renderer.

import { AnthropicProvider } from './anthropic';
import { ChatGPTPlanProvider, type PlanAuth } from './chatgpt-plan';
import { GeminiProvider } from './gemini';
import { OpenAIApiKeyProvider } from './openai-api-key';
import { OpenAICompatibleProvider } from './openai-compatible';
import type { ModelProvider, ProviderDeps, ProviderKind } from './types';

export * from './types';
export { COMPATIBLE_PRESETS, validateBaseUrl } from './openai-compatible';
export { sanitizePlanRequest, PLAN_OMITTED_FIELDS } from './plan-sanitizer';
export type { PlanAuth } from './chatgpt-plan';

/** A saved API-key provider. The key is stored separately in the credential store. */
export interface KeyProviderConfig {
  instanceId: string;
  kind: Exclude<ProviderKind, 'chatgpt-plan'>;
  label: string;
  /** OpenAI-compatible only. */
  baseUrl?: string;
  /** Last four characters of the key, for display. */
  keyHint?: string;
  /** Local servers may need no key. */
  hasKey: boolean;
}

export function createKeyProvider(cfg: KeyProviderConfig, getKey: () => Promise<string | undefined>, deps: ProviderDeps = {}): ModelProvider {
  const required = async () => {
    const k = await getKey();
    if (!k) throw new Error(`No key saved for ${cfg.label}.`);
    return k;
  };
  switch (cfg.kind) {
    case 'openai-api-key':
      return new OpenAIApiKeyProvider(cfg.instanceId, required, deps, cfg.label);
    case 'anthropic':
      return new AnthropicProvider(cfg.instanceId, required, deps, cfg.label);
    case 'gemini':
      return new GeminiProvider(cfg.instanceId, required, deps, cfg.label);
    case 'openai-compatible':
      return new OpenAICompatibleProvider(cfg.instanceId, cfg.baseUrl ?? '', getKey, deps, cfg.label);
  }
}

export function createPlanProvider(auth: PlanAuth, deps: ProviderDeps = {}): ModelProvider {
  return new ChatGPTPlanProvider('chatgpt-plan', auth, deps);
}

/** Shows only the last four characters of a key. */
export function keyHint(key: string): string {
  const k = key.trim();
  return k.length <= 4 ? '••••' : `••••${k.slice(-4)}`;
}
