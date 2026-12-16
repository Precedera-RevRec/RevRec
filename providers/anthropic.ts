// Anthropic with the user's own API key: the Messages API, streamed.
// Structured output uses output_config.format (no beta header), per Anthropic's docs read
// December 1, 2026. Schemas that exceed its limits fall back to JSON in the prompt.

import { ModelError } from '../engine/errors';
import type { JsonSchema, ModelResult } from '../engine/model';
import { errorFrom, fetchOf, networkError, readError, readSse, withRetries, type ErrorInfo } from './http';
import { systemWithSchema } from './json-fallback';
import type { ModelInfo, ModelProvider, ProviderDeps, ProviderRequest } from './types';

const ID = 'anthropic';
const BASE = 'https://api.anthropic.com/v1';
const VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 32_000;
const MAX_UNION_TYPES = 16;
const DROP_KEYWORDS = ['minItems', 'maxItems', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'format', 'const'];

export function mapAnthropicError(info: Partial<ErrorInfo> & { message: string }, label: string): ModelError {
  const type = info.type ?? info.code ?? '';
  const msg = info.message.toLowerCase();
  if (info.status === 401 || type === 'authentication_error') return errorFrom('bad_key', ID, label, info);
  if (info.status === 403 || type === 'permission_error') return errorFrom('bad_key', ID, label, info, `${label} refused the request for this key.`);
  if (msg.includes('credit balance') || msg.includes('billing')) return errorFrom('quota', ID, label, info);
  if (info.status === 429 || type === 'rate_limit_error') return errorFrom('rate_limit', ID, label, info);
  if (msg.includes('prompt is too long') || msg.includes('context window') || msg.includes('too many tokens')) return errorFrom('context_length', ID, label, info);
  if (info.status === 404 || type === 'not_found_error') return errorFrom('unsupported', ID, label, info, `${label} does not offer that model to this key.`);
  if (info.status === 529 || type === 'overloaded_error' || (info.status && info.status >= 500)) return errorFrom('unavailable', ID, label, info);
  if (info.status === 400) return errorFrom('unsupported', ID, label, info);
  return errorFrom('unknown', ID, label, info);
}

/** Adapts a JSON Schema to the structured-output subset, or returns undefined when it cannot. */
export function anthropicSchema(schema: JsonSchema): JsonSchema | undefined {
  let unions = 0;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== 'object') return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (DROP_KEYWORDS.includes(k)) continue;
      out[k] = k === 'properties' && v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, walk(pv)])) : walk(v);
    }
    if (Array.isArray(out.type) || Array.isArray(out.anyOf)) unions++;
    if (out.type === 'object') out.additionalProperties = false;
    return out;
  };
  const adapted = walk(schema) as JsonSchema;
  return unions > MAX_UNION_TYPES ? undefined : adapted;
}

export class AnthropicProvider implements ModelProvider {
  readonly kind = ID;
  readonly label: string;
  private models = new Map<string, ModelInfo>();

  constructor(
    readonly instanceId: string,
    private getKey: () => Promise<string>,
    private deps: ProviderDeps = {},
    label = 'Anthropic (API key)',
  ) {
    this.label = label;
  }

  private async headers(): Promise<Record<string, string>> {
    return { 'x-api-key': await this.getKey(), 'anthropic-version': VERSION, 'content-type': 'application/json' };
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    let res: Response;
    try {
      res = await fetchOf(this.deps)(`${BASE}/models?limit=1000`, { headers: await this.headers(), signal });
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
    if (!res.ok) throw mapAnthropicError(await readError(res), this.label);
    const j = (await res.json()) as { data?: { id: string; display_name?: string; max_input_tokens?: number; max_tokens?: number }[] };
    const list = (j.data ?? []).map((m) => ({
      id: m.id,
      label: m.display_name ?? m.id,
      contextLimit: typeof m.max_input_tokens === 'number' ? m.max_input_tokens : undefined,
      outputLimit: typeof m.max_tokens === 'number' ? m.max_tokens : undefined,
    }));
    for (const m of list) this.models.set(m.id, m);
    return list;
  }

  async contextLimit(model: string): Promise<number | undefined> {
    if (!this.models.size) await this.listModels().catch(() => undefined);
    return this.models.get(model)?.contextLimit;
  }

  async streamResponse(req: ProviderRequest): Promise<ModelResult> {
    const known = this.models.get(req.model)?.outputLimit;
    let maxTokens = Math.min(req.maxOutputTokens ?? DEFAULT_MAX_TOKENS, known ?? 64_000);
    let schema = req.json?.structured ? anthropicSchema(req.json.schema) : undefined;
    let temperature = req.temperature;
    return withRetries(
      async () => {
        for (let attempt = 0; attempt < 5; attempt++) {
          try {
            return await this.send(req, { maxTokens, schema, temperature });
          } catch (e) {
            const err = e as ModelError;
            if (err.kind !== 'unsupported') throw e;
            const d = (err.detail ?? '').toLowerCase();
            const allowed = /max_tokens[^0-9]*\d+\s*>\s*(\d+)/.exec(d)?.[1];
            if (d.includes('max_tokens') && maxTokens > 4096) maxTokens = allowed ? Number(allowed) : Math.floor(maxTokens / 2);
            else if (schema && (d.includes('output_config') || d.includes('schema') || d.includes('json'))) schema = undefined;
            else if (temperature !== undefined && d.includes('temperature')) temperature = undefined;
            else throw e;
          }
        }
        throw new ModelError('unsupported', `${this.label} did not accept the request.`, { providerId: ID });
      },
      { retryKinds: ['rate_limit', 'unavailable', 'network'], sleep: this.deps.sleep, signal: req.signal },
    );
  }

  private async send(req: ProviderRequest, o: { maxTokens: number; schema?: JsonSchema; temperature?: number }): Promise<ModelResult> {
    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: o.maxTokens,
      system: systemWithSchema(req, !!o.schema),
      messages: [{ role: 'user', content: req.user }],
      stream: true,
    };
    if (o.temperature !== undefined) body.temperature = o.temperature;
    if (o.schema) body.output_config = { format: { type: 'json_schema', schema: o.schema } };
    let res: Response;
    try {
      res = await fetchOf(this.deps)(`${BASE}/messages`, { method: 'POST', headers: await this.headers(), body: JSON.stringify(body), signal: req.signal });
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
    if (!res.ok || !res.body) throw mapAnthropicError(await readError(res), this.label);
    let text = '';
    let stop: string | undefined;
    let usage: ModelResult['usage'] = {};
    try {
      for await (const ev of readSse(res.body, req.signal)) {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(ev.data);
        } catch {
          continue;
        }
        const type = String(data.type ?? ev.event ?? '');
        if (type === 'content_block_delta') {
          const delta = data.delta as { type?: string; text?: string } | undefined;
          if (delta?.type === 'text_delta' && delta.text) {
            text += delta.text;
            req.onDelta?.(delta.text);
          }
        } else if (type === 'message_start') {
          const u = (data.message as { usage?: { input_tokens?: number } } | undefined)?.usage;
          usage = { ...usage, inputTokens: u?.input_tokens };
        } else if (type === 'message_delta') {
          stop = (data.delta as { stop_reason?: string } | undefined)?.stop_reason ?? stop;
          const u = data.usage as { output_tokens?: number } | undefined;
          if (u?.output_tokens) usage = { ...usage, outputTokens: u.output_tokens };
        } else if (type === 'error') {
          const err = data.error as { type?: string; message?: string } | undefined;
          throw mapAnthropicError({ type: err?.type, message: err?.message ?? 'Stream error.' }, this.label);
        }
      }
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
    if (stop === 'max_tokens') throw new ModelError('incomplete', `${this.label} reached its output limit before finishing.`, { providerId: ID, detail: stop });
    if (stop === 'refusal') throw new ModelError('incomplete', `${this.label} declined to answer.`, { providerId: ID, detail: stop });
    if (!stop) throw new ModelError('incomplete', 'The response stream ended before it completed.', { providerId: ID });
    return { text, usage };
  }
}
