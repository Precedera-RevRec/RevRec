// The engine's port to a language model. Providers (providers/) implement it;
// the engine never knows which vendor, key or token sits behind a client.

export type JsonSchema = Record<string, unknown>;

export interface ModelRequest {
  /** System instruction. Providers place it where their API expects it. */
  system: string;
  /** The (usually long) user message. */
  user: string;
  /**
   * When set, the step expects JSON back. `structured: true` lets the provider use its
   * structured-output feature; either way the engine validates the result in code.
   */
  json?: { name: string; schema: JsonSchema; structured: boolean };
  /** Hints only. A provider drops any it cannot send (the ChatGPT plan route drops all). */
  temperature?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  maxOutputTokens?: number;
  signal?: AbortSignal;
  /** Called with each streamed text fragment. */
  onDelta?: (text: string) => void;
}

export interface ModelUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface ModelResult {
  text: string;
  usage?: ModelUsage;
  /**
   * How the provider had to adapt the request, in plain words (for example, a setting the route did
   * not accept). The runner records them as step notes, so they show on the run.
   */
  notes?: string[];
}

export interface ModelClient {
  /** Stable provider id, e.g. "openai-api-key", "chatgpt-plan", "anthropic". */
  readonly providerId: string;
  /** Name shown to the user, e.g. "OpenAI (API key)". */
  readonly providerLabel: string;
  readonly model: string;
  complete(request: ModelRequest): Promise<ModelResult>;
  /** The model's input limit in tokens, when the provider reports one. */
  contextLimit(): Promise<number | undefined>;
}

/** Rough token estimate for the pre-send context check. Deliberately conservative. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}
