// OpenAI with the user's own API key: the Responses API at api.openai.com/v1/responses.
// This route must stand alone: the app works fully with only an API key.

import { ModelError } from '../engine/errors';
import type { ModelResult } from '../engine/model';
import { errorFrom, fetchOf, joinUrl, networkError, readError, withRetries, type ErrorInfo } from './http';
import { OPENAI_BASE, buildResponsesBody, readResponsesStream, unsupportedParam, type StreamFailure } from './openai-responses';
import type { ModelInfo, ModelProvider, ProviderDeps, ProviderRequest } from './types';

const ID = 'openai-api-key';
const NON_CHAT = /(embedding|whisper|tts|dall-e|image|moderation|transcribe|audio|realtime|search-preview|davinci|babbage|sora)/i;

export function mapOpenAIError(info: Partial<ErrorInfo> & { message: string }, label: string): ModelError {
  const code = info.code ?? '';
  const msg = info.message.toLowerCase();
  if (info.status === 401 || code === 'invalid_api_key') return errorFrom('bad_key', ID, label, info);
  if (code === 'insufficient_quota' || msg.includes('exceeded your current quota') || code === 'billing_hard_limit_reached') return errorFrom('quota', ID, label, info);
  if (info.status === 429 || code === 'rate_limit_exceeded') return errorFrom('rate_limit', ID, label, info);
  if (code === 'context_length_exceeded' || msg.includes('context length') || msg.includes('context window')) return errorFrom('context_length', ID, label, info);
  if (info.status === 404 || code === 'model_not_found') return errorFrom('unsupported', ID, label, info, `${label} does not offer that model to this key.`);
  if (info.status === 403) return errorFrom('bad_key', ID, label, info, `${label} refused the request for this key or organization.`);
  if (info.status && info.status >= 500) return errorFrom('unavailable', ID, label, info);
  if (info.status === 400) return errorFrom('unsupported', ID, label, info);
  return errorFrom('unknown', ID, label, info);
}

export class OpenAIApiKeyProvider implements ModelProvider {
  readonly kind = ID;
  readonly label: string;
  private models?: ModelInfo[];

  constructor(
    readonly instanceId: string,
    private getKey: () => Promise<string>,
    private deps: ProviderDeps = {},
    label = 'OpenAI (API key)',
  ) {
    this.label = label;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const key = await this.getKey();
    let res: Response;
    try {
      res = await fetchOf(this.deps)(joinUrl(OPENAI_BASE, 'models'), { headers: { Authorization: `Bearer ${key}` }, signal });
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
    if (!res.ok) throw mapOpenAIError(await readError(res), this.label);
    const j = (await res.json()) as { data?: { id: string }[] };
    this.models = (j.data ?? [])
      .map((m) => m.id)
      .filter((id) => !NON_CHAT.test(id))
      .sort()
      .map((id) => ({ id, label: id }));
    return this.models;
  }

  async contextLimit(): Promise<number | undefined> {
    return undefined; // The OpenAI model list does not report limits.
  }

  async streamResponse(req: ProviderRequest): Promise<ModelResult> {
    const dropped = new Set<string>();
    let structured = true;
    return withRetries(
      async () => {
        for (let attempt = 0; attempt < 4; attempt++) {
          const body = buildResponsesBody(req, { structured });
          for (const k of dropped) delete body[k];
          try {
            return await this.send(body, req);
          } catch (e) {
            const err = e as ModelError & { param?: string };
            // Retry without a field this model does not accept (temperature, reasoning, ...).
            if (err.kind === 'unsupported' && err.param && !dropped.has(err.param) && err.param !== 'model' && err.param !== 'input') {
              if (err.param === 'text') structured = false;
              else dropped.add(err.param);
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

  private async send(body: Record<string, unknown>, req: ProviderRequest): Promise<ModelResult> {
    const key = await this.getKey();
    let res: Response;
    try {
      res = await fetchOf(this.deps)(joinUrl(OPENAI_BASE, 'responses'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(body),
        signal: req.signal,
      });
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
    if (!res.ok || !res.body) {
      const info = await readError(res);
      const err = mapOpenAIError(info, this.label);
      return Promise.reject(Object.assign(err, { param: unsupportedParam(info) }));
    }
    try {
      return await readResponsesStream(res.body, req, (f: StreamFailure) => this.streamError(f), ID);
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
  }

  private streamError(f: StreamFailure): ModelError {
    if (f.incomplete) return new ModelError('incomplete', `${this.label} stopped before finishing (${f.code ?? 'incomplete'}).`, { providerId: ID, detail: f.code });
    return mapOpenAIError({ code: f.code, message: f.message, param: f.param }, this.label);
  }
}
