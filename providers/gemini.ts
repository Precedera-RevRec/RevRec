// Google Gemini with the user's own API key: generateContent, streamed over SSE.
// Structured output uses generationConfig.responseMimeType + responseJsonSchema.

import { ModelError } from '../engine/errors';
import type { ModelResult } from '../engine/model';
import { errorFrom, fetchOf, networkError, readError, readSse, withRetries, type ErrorInfo } from './http';
import { systemWithSchema } from './json-fallback';
import type { ModelInfo, ModelProvider, ProviderDeps, ProviderRequest } from './types';

const ID = 'gemini';
const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const STOP_INCOMPLETE = ['MAX_TOKENS', 'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'MALFORMED_FUNCTION_CALL', 'OTHER'];

export function mapGeminiError(info: Partial<ErrorInfo> & { message: string }, label: string): ModelError {
  const msg = info.message.toLowerCase();
  const code = info.code ?? '';
  if (msg.includes('api key not valid') || msg.includes('api_key_invalid') || info.status === 401) return errorFrom('bad_key', ID, label, info);
  if (info.status === 403 || code === 'PERMISSION_DENIED') return errorFrom('bad_key', ID, label, info, `${label} refused the request for this key.`);
  if (info.status === 429 || code === 'RESOURCE_EXHAUSTED') {
    return msg.includes('billing') || msg.includes('free tier') ? errorFrom('quota', ID, label, info) : errorFrom('rate_limit', ID, label, info);
  }
  if ((msg.includes('token') && (msg.includes('exceed') || msg.includes('too long'))) || msg.includes('context')) return errorFrom('context_length', ID, label, info);
  if (info.status === 404 || code === 'NOT_FOUND') return errorFrom('unsupported', ID, label, info, `${label} does not offer that model to this key.`);
  if (info.status && info.status >= 500) return errorFrom('unavailable', ID, label, info);
  if (info.status === 400) return errorFrom('unsupported', ID, label, info);
  return errorFrom('unknown', ID, label, info);
}

export class GeminiProvider implements ModelProvider {
  readonly kind = ID;
  readonly label: string;
  private models = new Map<string, ModelInfo>();

  constructor(
    readonly instanceId: string,
    private getKey: () => Promise<string>,
    private deps: ProviderDeps = {},
    label = 'Google Gemini (API key)',
  ) {
    this.label = label;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const key = await this.getKey();
    const list: ModelInfo[] = [];
    let pageToken = '';
    for (let page = 0; page < 10; page++) {
      let res: Response;
      try {
        res = await fetchOf(this.deps)(`${BASE}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, {
          headers: { 'x-goog-api-key': key },
          signal,
        });
      } catch (e) {
        throw networkError(ID, e, this.label);
      }
      if (!res.ok) throw mapGeminiError(await readError(res), this.label);
      const j = (await res.json()) as {
        models?: { name: string; displayName?: string; inputTokenLimit?: number; outputTokenLimit?: number; supportedGenerationMethods?: string[] }[];
        nextPageToken?: string;
      };
      for (const m of j.models ?? []) {
        if (!(m.supportedGenerationMethods ?? []).includes('generateContent')) continue;
        const id = m.name.replace(/^models\//, '');
        list.push({ id, label: m.displayName ?? id, contextLimit: m.inputTokenLimit, outputLimit: m.outputTokenLimit });
      }
      if (!j.nextPageToken) break;
      pageToken = j.nextPageToken;
    }
    for (const m of list) this.models.set(m.id, m);
    return list;
  }

  async contextLimit(model: string): Promise<number | undefined> {
    if (!this.models.size) await this.listModels().catch(() => undefined);
    return this.models.get(model)?.contextLimit;
  }

  async streamResponse(req: ProviderRequest): Promise<ModelResult> {
    let structured = !!req.json?.structured;
    return withRetries(
      async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            return await this.send(req, structured);
          } catch (e) {
            const err = e as ModelError;
            if (err.kind === 'unsupported' && structured && /schema|response_json_schema|responsejsonschema/i.test(err.detail ?? '')) {
              structured = false;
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

  private async send(req: ProviderRequest, structured: boolean): Promise<ModelResult> {
    const generationConfig: Record<string, unknown> = {};
    if (req.temperature !== undefined) generationConfig.temperature = req.temperature;
    const outLimit = this.models.get(req.model)?.outputLimit;
    if (req.maxOutputTokens) generationConfig.maxOutputTokens = outLimit ? Math.min(req.maxOutputTokens, outLimit) : req.maxOutputTokens;
    if (req.json) generationConfig.responseMimeType = 'application/json';
    if (req.json && structured) generationConfig.responseJsonSchema = req.json.schema;
    const body = {
      systemInstruction: { parts: [{ text: systemWithSchema(req, structured) }] },
      contents: [{ role: 'user', parts: [{ text: req.user }] }],
      generationConfig,
    };
    let res: Response;
    try {
      res = await fetchOf(this.deps)(`${BASE}/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'x-goog-api-key': await this.getKey(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: req.signal,
      });
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
    if (!res.ok || !res.body) throw mapGeminiError(await readError(res), this.label);
    let text = '';
    let finish: string | undefined;
    let usage: ModelResult['usage'];
    try {
      for await (const ev of readSse(res.body, req.signal)) {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(ev.data);
        } catch {
          continue;
        }
        if (data.error) {
          const e = data.error as { code?: number; status?: string; message?: string };
          throw mapGeminiError({ status: e.code, code: e.status, message: e.message ?? 'Stream error.' }, this.label);
        }
        const block = (data.promptFeedback as { blockReason?: string } | undefined)?.blockReason;
        if (block) throw new ModelError('incomplete', `${this.label} blocked the request (${block}).`, { providerId: ID, detail: block });
        const cand = (data.candidates as { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[] | undefined)?.[0];
        for (const part of cand?.content?.parts ?? []) {
          if (part.text && !part.thought) {
            text += part.text;
            req.onDelta?.(part.text);
          }
        }
        if (cand?.finishReason) finish = cand.finishReason;
        const u = data.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
        if (u) usage = { inputTokens: u.promptTokenCount, outputTokens: u.candidatesTokenCount };
      }
    } catch (e) {
      throw networkError(ID, e, this.label);
    }
    if (finish && STOP_INCOMPLETE.includes(finish)) {
      throw new ModelError('incomplete', `${this.label} stopped before finishing (${finish}).`, { providerId: ID, detail: finish });
    }
    if (!finish) throw new ModelError('incomplete', 'The response stream ended before it completed.', { providerId: ID });
    return { text, usage };
  }
}
