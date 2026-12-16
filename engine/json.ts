import type { z } from 'zod';
import { ModelError } from './errors';
import type { JsonSchema, ModelClient, ModelRequest } from './model';

/**
 * Parses a model's JSON answer the way the Contracts flow's code nodes do: strip a
 * code fence, try the whole text, then the outermost {...} span.
 */
export function parseModelJson(text: string): unknown {
  let t = (text ?? '').trim();
  if (!t) return undefined;
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(t);
  } catch {
    // fall through
  }
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(t.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Formats zod issues as "$.path: message" lines, like the flow's validator. */
export function formatIssues(error: z.ZodError, max = 40): string[] {
  return error.issues.slice(0, max).map((issue) => {
    let path = '$';
    for (const p of issue.path) path += typeof p === 'number' ? `[${p}]` : `.${String(p)}`;
    return `${path}: ${issue.message}`;
  });
}

export type Validation<T> = { ok: true; value: T } | { ok: false; errors: string[] };

export function validateJson<T>(text: string, schema: z.ZodType<T>): Validation<T> {
  const parsed = parseModelJson(text);
  if (parsed === undefined) return { ok: false, errors: ['$: candidate is not parseable JSON'] };
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, errors: ['$: top level must be an object'] };
  }
  const result = schema.safeParse(parsed);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, errors: formatIssues(result.error) };
}

export interface JsonCall<T> {
  client: ModelClient;
  system: string;
  user: string;
  name: string;
  schema: z.ZodType<T>;
  jsonSchema: JsonSchema;
  /** Allow the provider's structured-output feature. */
  structured: boolean;
  request?: Omit<ModelRequest, 'system' | 'user' | 'json'>;
}

/** One model call returning JSON, validated in code, retried once on failure. */
export async function callJson<T>(call: JsonCall<T>): Promise<{ value: T; text: string; attempts: number }> {
  let lastErrors: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await call.client.complete({
      ...call.request,
      system: call.system,
      user: call.user,
      json: { name: call.name, schema: call.jsonSchema, structured: call.structured },
    });
    const v = validateJson(res.text, call.schema);
    if (v.ok) return { value: v.value, text: res.text, attempts: attempt };
    lastErrors = v.errors;
  }
  throw new ModelError(
    'invalid_output',
    `The ${call.name} answer did not match the required format after one retry: ${lastErrors.slice(0, 3).join('; ')}`,
    { providerId: call.client.providerId, detail: lastErrors.join('\n') },
  );
}
