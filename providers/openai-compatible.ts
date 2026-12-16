// Any OpenAI-compatible Chat Completions endpoint with a base URL and key the user sets:
// xAI (preset), other hosted services, and local model servers on 127.0.0.1 or localhost.

import { ModelError } from '../engine/errors';
import type { ModelResult } from '../engine/model';
import { errorFrom, fetchOf, joinUrl, networkError, readError, readSse, withRetries, type ErrorInfo } from './http';
import { systemWithSchema } from './json-fallback';
import type { ModelInfo, ModelProvider, ProviderDeps, ProviderRequest } from './types';

const ID = 'openai-compatible';

export const COMPATIBLE_PRESETS = [{ id: 'xai', label: 'xAI (Grok)', baseUrl: 'https://api.x.ai/v1' }] as const;

/** https anywhere; plain http only to a local model server on this machine. */
export function validateBaseUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('Enter a full base URL, such as https://api.x.ai/v1 or http://127.0.0.1:11434/v1.');
  }
  if (u.username || u.password) throw new Error('Put the key in the key field, not in the URL.');
  if (u.protocol === 'https:') return u.toString().replace(/\/+$/, '');
  if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]')) {
    return u.toString().replace(/\/+$/, '');
  }
  throw new Error('Use https, or http only for a local server at 127.0.0.1 or localhost.');
}

export function mapCompatibleError(info: Partial<ErrorInfo> & { message: string }, label: string): ModelError {
  const msg = info.message.toLowerCase();
  const code = info.code ?? '';
  if (info.status === 401 || info.status === 403 || code === 'invalid_api_key') return errorFrom('bad_key', ID, label, info);
  if (code === 'insufficient_quota' || msg.includes('credits') || msg.includes('quota') || msg.includes('billing') || info.status === 402) return errorFrom('quota', ID, label, info);
  if (info.status === 429) return errorFrom('rate_limit', ID, label, info);
  if (code === 'context_length_exceeded' || msg.includes('context length') || msg.includes('maximum context') || msg.includes('prompt is too long') || msg.includes('too many tokens')) {
    return errorFrom('context_length', ID, label, info);
  }
  if (info.status === 404) return errorFrom('unsupported', ID, label, info, `${label} does not offer that model, or the base URL is wrong.`);
  if (info.status && info.status >= 500) return errorFrom('unavailable', ID, label, info);
  if (info.status === 400 || info.status === 422) return errorFrom('unsupported', ID, label, info);
  return errorFrom('unknown', ID, label, info);
}

export class OpenAICompatibleProvider implements ModelProvider {
  readonly kind = ID;
  readonly label: string;
  private baseUrl: string;

  constructor(
    readonly instanceId: string,
    baseUrl: string,
    private getKey: () => Promise<string | undefined>,
    private deps: ProviderDeps = {},
    label = 'OpenAI-compatible endpoint',
  ) {
    this.baseUrl = validateBaseUrl(baseUrl);
    this.label = label;
  }

  private async headers(): Promise<Record<string, string>> {
    const key = await this.getKey();
    return { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) };
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    let res: Response;
    try {
      res = await fetchOf(this.deps)(joinUrl(this.baseUrl, 'models'), { headers: await this.headers(), signal });
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
    if (!res.ok) throw mapCompatibleError(await readError(res), this.label);
    const j = (await res.json()) as { data?: { id: string; context_length?: number; context_window?: number }[] };
    return (j.data ?? []).map((m) => ({ id: m.id, label: m.id, contextLimit: m.context_length ?? m.context_window }));
  }

  async contextLimit(model: string): Promise<number | undefined> {
    const list = await this.listModels().catch(() => [] as ModelInfo[]);
    return list.find((m) => m.id === model)?.contextLimit;
  }

  async streamResponse(req: ProviderRequest): Promise<ModelResult> {
    let format: 'schema' | 'object' | 'none' = req.json?.structured ? 'schema' : 'none';
    let temperature = req.temperature;
    return withRetries(
      async () => {
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            return await this.send(req, format, temperature);
          } catch (e) {
            const err = e as ModelError;
            const d = (err.detail ?? '').toLowerCase();
            if (err.kind === 'unsupported' && format !== 'none' && d.includes('response_format')) {
              format = format === 'schema' ? 'object' : 'none';
              continue;
            }
            if (err.kind === 'unsupported' && temperature !== undefined && d.includes('temperature')) {
              temperature = undefined;
              continue;
            }
            throw e;
          }
        }
        throw new ModelError('unsupported', `${this.label} did not accept the request.`, { providerId: ID });
      },
      { retryKinds: ['rate_limit', 'unavailable', 'network'], sleep: this.deps.sleep, signal: req.signal },
    );
  }

  private async send(req: ProviderRequest, format: 'schema' | 'object' | 'none', temperature?: number): Promise<ModelResult> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: [
        { role: 'system', content: systemWithSchema(req, format === 'schema') },
        { role: 'user', content: req.user },
      ],
      stream: true,
    };
    if (temperature !== undefined) body.temperature = temperature;
    if (format === 'schema' && req.json) body.response_format = { type: 'json_schema', json_schema: { name: req.json.name, schema: req.json.schema, strict: false } };
    if (format === 'object') body.response_format = { type: 'json_object' };
    let res: Response;
    try {
      res = await fetchOf(this.deps)(joinUrl(this.baseUrl, 'chat/completions'), { method: 'POST', headers: await this.headers(), body: JSON.stringify(body), signal: req.signal });
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
    if (!res.ok || !res.body) throw mapCompatibleError(await readError(res), this.label);
    let text = '';
    let finish: string | undefined;
    let usage: ModelResult['usage'];
    try {
      for await (const ev of readSse(res.body, req.signal)) {
        if (ev.data === '[DONE]') break;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(ev.data);
        } catch {
          continue;
        }
        if (data.error) {
          const e = data.error as { code?: string; message?: string };
          throw mapCompatibleError({ code: e.code, message: e.message ?? 'Stream error.' }, this.label);
        }
        const choice = (data.choices as { delta?: { content?: string }; finish_reason?: string | null }[] | undefined)?.[0];
        const piece = choice?.delta?.content;
        if (piece) {
          text += piece;
          req.onDelta?.(piece);
        }
        if (choice?.finish_reason) finish = choice.finish_reason;
        const u = data.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
        if (u) usage = { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens };
      }
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
    if (finish === 'length') throw new ModelError('incomplete', `${this.label} reached its output limit before finishing.`, { providerId: ID, detail: finish });
    if (finish === 'content_filter') throw new ModelError('incomplete', `${this.label} filtered the answer.`, { providerId: ID, detail: finish });
    return { text, usage };
  }
}
