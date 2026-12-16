// Responses API request body and stream reader, shared by the two OpenAI providers.
// Each provider owns its own auth, sanitizing and error mapping.

import { ModelError } from '../engine/errors';
import type { ModelResult } from '../engine/model';
import { readSse } from './http';
import { systemWithSchema } from './json-fallback';
import type { ProviderRequest } from './types';

export const OPENAI_BASE = 'https://api.openai.com/v1';

export type ResponsesBody = Record<string, unknown>;

export function buildResponsesBody(req: ProviderRequest, opts: { structured: boolean }): ResponsesBody {
  const body: ResponsesBody = {
    model: req.model,
    instructions: systemWithSchema(req, opts.structured),
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: req.user }] }],
    stream: true,
    store: false,
  };
  if (req.json && req.json.structured && opts.structured) {
    body.text = { format: { type: 'json_schema', name: req.json.name, schema: req.json.schema, strict: false } };
  }
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.reasoningEffort) body.reasoning = { effort: req.reasoningEffort };
  if (req.maxOutputTokens) body.max_output_tokens = req.maxOutputTokens;
  return body;
}

export interface StreamFailure {
  code?: string;
  message: string;
  param?: string;
  incomplete?: boolean;
}

/** Reads a Responses stream through response.completed, the only success signal. */
export async function readResponsesStream(
  body: ReadableStream<Uint8Array>,
  req: ProviderRequest,
  onFailure: (f: StreamFailure) => ModelError,
  providerId: string,
): Promise<ModelResult> {
  let text = '';
  let completed = false;
  let usage: ModelResult['usage'];
  for await (const ev of readSse(body, req.signal)) {
    if (ev.data === '[DONE]') break;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(ev.data);
    } catch {
      continue;
    }
    const type = String(data.type ?? ev.event ?? '');
    if (type === 'response.output_text.delta' && typeof data.delta === 'string') {
      text += data.delta;
      req.onDelta?.(data.delta);
    } else if (type === 'response.completed') {
      completed = true;
      const u = (data.response as { usage?: { input_tokens?: number; output_tokens?: number } } | undefined)?.usage;
      if (u) usage = { inputTokens: u.input_tokens, outputTokens: u.output_tokens };
    } else if (type === 'response.failed') {
      const err = (data.response as { error?: { code?: string; message?: string; param?: string } } | undefined)?.error ?? {};
      throw onFailure({ code: err.code, message: err.message ?? 'The response failed.', param: err.param });
    } else if (type === 'response.incomplete') {
      const reason = (data.response as { incomplete_details?: { reason?: string } } | undefined)?.incomplete_details?.reason;
      throw onFailure({ code: reason, message: `The response was incomplete${reason ? ` (${reason})` : ''}.`, incomplete: true });
    } else if (type === 'error') {
      const err = (data.error as { code?: string; message?: string; param?: string } | undefined) ?? (data as { code?: string; message?: string });
      throw onFailure({ code: err.code ?? undefined, message: err.message ?? 'Stream error.', param: (err as { param?: string }).param });
    }
  }
  if (!completed) throw new ModelError('incomplete', 'The response stream ended before it completed.', { providerId });
  return { text, usage };
}

/** Pulls an unsupported field name out of an error, so the request can be retried without it. */
export function unsupportedParam(info: { param?: string; message: string; code?: string }): string | undefined {
  if (info.param) return info.param.split(/[.[]/)[0];
  const m = /Unsupported parameter: '([a-z_.]+)'|parameter '([a-z_.]+)' is not supported|'([a-z_.]+)' is not supported/i.exec(info.message);
  const p = m?.[1] ?? m?.[2] ?? m?.[3];
  return p?.split('.')[0];
}
