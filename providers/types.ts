// The common provider interface. Feature code never sees which provider is behind it.

import type { ModelClient, ModelRequest, ModelResult } from '../engine/model';

export type ProviderKind = 'openai-api-key' | 'chatgpt-plan' | 'anthropic' | 'gemini' | 'openai-compatible';

export interface ModelInfo {
  id: string;
  label: string;
  /** Input limit in tokens, when the provider reports one. */
  contextLimit?: number;
  /** Output limit in tokens, when the provider reports one. */
  outputLimit?: number;
}

export interface ProviderRequest extends ModelRequest {
  model: string;
}

export interface ModelProvider {
  readonly kind: ProviderKind;
  /** Instance id; a user can save several keys, each its own provider instance. */
  readonly instanceId: string;
  /** Name shown to the user and in the disclosure before each run. */
  readonly label: string;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  streamResponse(request: ProviderRequest): Promise<ModelResult>;
  contextLimit(model: string): Promise<number | undefined>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ProviderDeps {
  fetch?: FetchLike;
  /** Waits between retries; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** Adapts a provider and a chosen model to the engine's ModelClient port. */
export function asModelClient(provider: ModelProvider, model: string): ModelClient {
  return {
    providerId: provider.kind,
    providerLabel: provider.label,
    model,
    complete: (req) => provider.streamResponse({ ...req, model }),
    contextLimit: () => provider.contextLimit(model),
  };
}

export const PROVIDER_LABELS: Record<ProviderKind, string> = {
  'openai-api-key': 'OpenAI (API key)',
  'chatgpt-plan': 'ChatGPT plan',
  anthropic: 'Anthropic (API key)',
  gemini: 'Google Gemini (API key)',
  'openai-compatible': 'OpenAI-compatible endpoint',
};
