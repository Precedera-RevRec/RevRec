// Request sanitizer for ChatGPT plan usage (Sign in with ChatGPT). The plan route accepts the
// public Responses API but rejects many fields the API-key route accepts. Each rule below is
// unit-tested. Source: OpenAI "Preview limitations" page, read December 1, 2026.

/** Top-level fields the plan route does not accept. */
export const PLAN_OMITTED_FIELDS = [
  'background',
  'conversation',
  'max_output_tokens',
  'max_tool_calls',
  'metadata',
  'moderation',
  'multi_agent',
  'prompt',
  'prompt_cache_retention',
  'safety_identifier',
  'temperature',
  'top_logprobs',
  'top_p',
  'truncation',
  'user',
  // Conversation state is not supported over HTTP: history is resent in `input`.
  'previous_response_id',
] as const;

/** Hosted tools the plan route does not support. Client-side execution does not change that. */
export const PLAN_UNSUPPORTED_TOOL_TYPES = [
  'image_generation',
  'file_search',
  'code_interpreter',
  'computer_use',
  'computer_use_preview',
  'computer',
  'mcp',
  'tool_search',
  'programmatic_tool_calling',
] as const;

export interface SanitizeResult {
  body: Record<string, unknown>;
  /** Fields and items removed or rewritten, for diagnostics (never the values). */
  changes: string[];
}

export class PlanRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanRequestError';
  }
}

/**
 * Makes a Responses API body acceptable to the plan route:
 * - forces store: false and stream: true
 * - strips the omitted fields
 * - rewrites system-role input items to developer role (system items are rejected)
 * - drops unsupported hosted tools; requires function tools to be grouped in namespaces
 * - drops file and audio inputs the route cannot take (Files upload API, audio/video)
 */
export function sanitizePlanRequest(input: Record<string, unknown>): SanitizeResult {
  const body: Record<string, unknown> = structuredClone(input);
  const changes: string[] = [];

  for (const f of PLAN_OMITTED_FIELDS) {
    if (f in body) {
      delete body[f];
      changes.push(`removed ${f}`);
    }
  }
  if (body.store !== false) changes.push('set store=false');
  if (body.stream !== true) changes.push('set stream=true');
  body.store = false;
  body.stream = true;

  if (Array.isArray(body.input)) {
    body.input = (body.input as unknown[]).flatMap((item) => {
      if (!item || typeof item !== 'object') return [item];
      const it = { ...(item as Record<string, unknown>) };
      if (it.role === 'system') {
        it.role = 'developer';
        changes.push('rewrote system message to developer');
      }
      if (Array.isArray(it.content)) {
        const before = (it.content as unknown[]).length;
        it.content = (it.content as Record<string, unknown>[]).filter((c) => {
          const t = String(c?.type ?? '');
          if (t === 'input_audio' || t === 'input_video') return false;
          if (t === 'input_file' && typeof c.file_id === 'string') return false; // Files upload API is unavailable
          return true;
        });
        if ((it.content as unknown[]).length !== before) changes.push('removed unsupported content parts');
      }
      return [it];
    });
  } else if (typeof body.input === 'string') {
    // A bare string is a user message; fine as is.
  }

  if (Array.isArray(body.tools)) {
    const kept: unknown[] = [];
    for (const t of body.tools as Record<string, unknown>[]) {
      const type = String(t?.type ?? '');
      if ((PLAN_UNSUPPORTED_TOOL_TYPES as readonly string[]).some((u) => type === u || type.startsWith(`${u}_`))) {
        changes.push(`removed tool ${type}`);
        continue;
      }
      if (type === 'function') {
        throw new PlanRequestError('Function tools must be grouped in a namespace (or sent as additional_tools) on the ChatGPT plan route.');
      }
      kept.push(t);
    }
    if (kept.length) body.tools = kept;
    else {
      delete body.tools;
      delete body.tool_choice;
    }
  }
  return { body, changes };
}
