// Shared HTTP plumbing: SSE parsing, error-body parsing and bounded retries.
// Nothing here logs request bodies, keys or tokens.

import { ModelError, isProxyError, proxyModelError, type ModelErrorKind } from '../engine/errors';
import type { FetchLike, ProviderDeps } from './types';

export const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function fetchOf(deps: ProviderDeps): FetchLike {
  return deps.fetch ?? ((input, init) => fetch(input, init));
}

export interface SseEvent {
  event?: string;
  data: string;
}

/** Parses a text/event-stream body into events. */
export async function* readSse(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let event: string | undefined;
  let data: string[] = [];
  const flush = (): SseEvent | undefined => {
    if (!data.length) {
      event = undefined;
      return undefined;
    }
    const e = { event, data: data.join('\n') };
    event = undefined;
    data = [];
    return e;
  };
  try {
    while (true) {
      if (signal?.aborted) throw new ModelError('cancelled', 'The run was cancelled.', { providerId: 'http' });
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        let line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line === '') {
          const e = flush();
          if (e) yield e;
        } else if (line.startsWith(':')) {
          continue;
        } else if (line.startsWith('event:')) {
          event = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''));
        }
      }
    }
    buf += decoder.decode();
    if (buf.trim().startsWith('data:')) data.push(buf.trim().slice(5).replace(/^ /, ''));
    const e = flush();
    if (e) yield e;
  } finally {
    reader.releaseLock();
  }
}

export interface ErrorInfo {
  status: number;
  code?: string;
  type?: string;
  param?: string;
  message: string;
  retryAfterMs?: number;
}

/** Reads a provider error body without assuming its shape. */
export async function readError(res: Response): Promise<ErrorInfo> {
  let text = '';
  try {
    text = await res.text();
  } catch {
    // ignore
  }
  let code: string | undefined;
  let type: string | undefined;
  let param: string | undefined;
  let message = text.slice(0, 500);
  try {
    const j = JSON.parse(text);
    const e = Array.isArray(j) ? j[0]?.error : (j.error ?? j);
    if (e && typeof e === 'object') {
      code = typeof e.code === 'string' ? e.code : typeof e.status === 'string' ? e.status : undefined;
      type = typeof e.type === 'string' ? e.type : undefined;
      param = typeof e.param === 'string' ? e.param : undefined;
      message = String(e.message ?? e.detail ?? j.detail ?? message);
    } else if (typeof j.detail === 'string') {
      message = j.detail;
    }
  } catch {
    // not JSON
  }
  return { status: res.status, code, type, param, message, retryAfterMs: retryAfter(res) };
}

export function retryAfter(res: Response): number | undefined {
  const h = res.headers.get('retry-after');
  if (!h) return undefined;
  const s = Number(h);
  if (Number.isFinite(s)) return Math.min(s * 1000, 60_000);
  const t = Date.parse(h);
  return Number.isFinite(t) ? Math.max(0, Math.min(t - Date.now(), 60_000)) : undefined;
}

export function networkError(providerId: string, e: unknown, label: string): ModelError {
  if (e instanceof ModelError) return e;
  if (isProxyError(e)) return proxyModelError(e, providerId);
  if ((e as Error)?.name === 'AbortError') return new ModelError('cancelled', 'The run was cancelled.', { providerId });
  return new ModelError('network', `Could not reach ${label}.`, { providerId, detail: (e as Error)?.message });
}

export function errorFrom(kind: ModelErrorKind, providerId: string, label: string, info: Partial<ErrorInfo>, message?: string): ModelError {
  const base: Record<ModelErrorKind, string> = {
    bad_key: `${label} rejected the key.`,
    quota: `${label} reports that the account is out of credit or quota.`,
    rate_limit: `${label} is limiting requests right now.`,
    context_length: `The documents are too long for this ${label} model. Nothing was truncated.`,
    usage_limit: 'ChatGPT usage limit reached.',
    plan_not_eligible: 'Your ChatGPT plan cannot be used for this request.',
    missing_scope: 'ChatGPT plan permission was not granted.',
    sign_in_required: 'Sign in with ChatGPT again.',
    unsupported: `${label} did not accept part of the request.`,
    unavailable: `${label} is temporarily unavailable.`,
    network: `Could not reach ${label}.`,
    proxy_auth: `The network's proxy server asked for a username and password.`,
    proxy_blocked: `The network's proxy server would not connect to ${label}.`,
    invalid_output: `${label} returned output that could not be used.`,
    incomplete: `${label} stopped before finishing the answer.`,
    cancelled: 'The run was cancelled.',
    unknown: `${label} returned an error.`,
  };
  const detail = [info.status, info.code, info.param, info.message].filter(Boolean).join(' | ').slice(0, 400);
  return new ModelError(kind, message ?? base[kind], { providerId, retryAfterMs: info.retryAfterMs, detail, status: info.status });
}

/** Runs `attempt`, retrying rate limits and outages with bounded backoff. */
export async function withRetries<T>(
  attempt: () => Promise<T>,
  opts: { retryKinds: ModelErrorKind[]; maxRetries?: number; sleep?: (ms: number) => Promise<void>; signal?: AbortSignal },
): Promise<T> {
  const max = opts.maxRetries ?? 2;
  const sleep = opts.sleep ?? defaultSleep;
  for (let i = 0; ; i++) {
    try {
      return await attempt();
    } catch (e) {
      const kind = (e as ModelError).kind;
      if (i >= max || !opts.retryKinds.includes(kind) || opts.signal?.aborted) throw e;
      const wait = (e as ModelError).retryAfterMs ?? [2_000, 8_000, 20_000][i] ?? 20_000;
      await sleep(wait);
    }
  }
}

/** Joins a base URL and a path without doubling slashes. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}
