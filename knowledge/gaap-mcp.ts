// The GAAP MCP client. The app is the MCP client and runs guidance lookup as fixed steps in
// code; the model never calls the MCP as a tool (hosted MCP is not available on the plan route).
// Only search queries and entry IDs are sent. Never contract text, extracted facts or file names.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { isProxyError } from '../engine/errors';
import { GuidanceError, guidanceProxyError, type GuidanceClient, type GuidanceFetchResult, type GuidanceSearchResult } from '../engine/guidance';
import { SUPPORTED_FORMAT_VERSION, accountLine, errorResult, formatVersion, parseEntries, parseSearch, retryAfterSeconds, type ParsedMeta } from './parse';

export const GAAP_MCP_URL = 'https://mcp.precedera.com/mcp';
const CALL_TIMEOUT_MS = 60_000;
/** Longest wait honored for a rate limit before the one retry (the flood guard asks for 60 s). */
const MAX_RATE_LIMIT_WAIT_S = 60;

/** Supplied by the host, which owns the tokens. */
export interface GuidanceAuth {
  /** A bearer credential: an OAuth access token refreshed before each call, or a pasted API key. */
  getBearer(): Promise<string>;
  /** After a 401: refresh once. Throws if refresh is impossible (API key, or the sign-in ended). */
  forceRefresh(): Promise<string>;
}

/**
 * Thrown by GuidanceAuth when it could not renew the sign-in for a reason other than the sign-in
 * ending: the authorization server couldn't be reached, or answered with an outage. The sign-in is
 * kept, so the client reports the library as unreachable instead of asking the user to sign in again.
 */
export class RenewalUnavailableError extends Error {
  constructor(message = 'Could not renew the Precedera sign-in right now.') {
    super(message);
    this.name = 'RenewalUnavailableError';
  }
}

function renewalFailure(e: unknown): GuidanceError {
  if (isProxyError(e)) return guidanceProxyError(e);
  if (e instanceof Error && e.name === 'RenewalUnavailableError') return new GuidanceError('network', e.message);
  return new GuidanceError('sign_in', 'Precedera did not accept the sign-in.');
}

export interface GuidanceCallLog {
  tool: 'search_guidance' | 'get_entries' | 'list_families';
  /** Exactly what was sent: the query and family, or the IDs. Recorded for the request log. */
  arguments: Record<string, unknown>;
  ok: boolean;
  /** Inquiries the result says this call used (Metering line or entry headers). */
  inquiriesUsed?: number;
  /** The result's Account line, when present (remaining balance). */
  account?: string;
}

export interface GaapMcpOptions {
  url?: string;
  appVersion: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Called after every call with what was sent, for the run's request log and usage display. */
  onCall?: (log: GuidanceCallLog) => void;
  /** Called when the server declares a response format this build does not know. */
  onFormatWarning?: (version: number) => void;
}

type ToolResult = { content?: { type: string; text?: string }[]; isError?: boolean };

export class GaapMcpClient implements GuidanceClient {
  private client?: Client;
  private connecting?: Promise<Client>;
  private warned = false;

  constructor(
    private auth: GuidanceAuth,
    private opts: GaapMcpOptions,
  ) {}

  private sleep(ms: number) {
    return (this.opts.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t))))(ms);
  }

  /**
   * fetch wrapper for the transport. Adds the bearer; on 401 (invalid_token) refreshes once and
   * retries; on the per-IP flood guard's 429 waits Retry-After and retries once.
   */
  private authedFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const f = this.opts.fetch ?? fetch;
    const send = async (token: string) => {
      const headers = new Headers(init?.headers);
      headers.set('Authorization', `Bearer ${token}`);
      try {
        return await f(input, { ...init, headers });
      } catch (e) {
        if (isProxyError(e)) throw guidanceProxyError(e);
        throw e;
      }
    };
    let token = await this.auth.getBearer().catch((e) => {
      throw renewalFailure(e);
    });
    let res = await send(token);
    if (res.status === 401) {
      await res.body?.cancel().catch(() => {});
      try {
        token = await this.auth.forceRefresh();
      } catch (e) {
        throw renewalFailure(e);
      }
      res = await send(token);
      if (res.status === 401) {
        await res.body?.cancel().catch(() => {});
        throw new GuidanceError('sign_in', 'Precedera did not accept the sign-in.');
      }
    }
    if (res.status === 429) {
      await res.body?.cancel().catch(() => {});
      const wait = Math.min(Number(res.headers.get('retry-after')) || MAX_RATE_LIMIT_WAIT_S, MAX_RATE_LIMIT_WAIT_S);
      await this.sleep(wait * 1000);
      res = await send(token);
      if (res.status === 429) {
        await res.body?.cancel().catch(() => {});
        throw new GuidanceError('rate_limited', 'The Precedera library is busy.');
      }
    }
    if (res.status >= 500) {
      await res.body?.cancel().catch(() => {});
      throw new GuidanceError('server_error', `The Precedera library returned HTTP ${res.status}.`);
    }
    return res;
  };

  private async connect(): Promise<Client> {
    if (this.client) return this.client;
    this.connecting ??= (async () => {
      const client = new Client({ name: 'precedera-revrec', version: this.opts.appVersion });
      const transport = new StreamableHTTPClientTransport(new URL(this.opts.url ?? GAAP_MCP_URL), { fetch: this.authedFetch });
      await client.connect(transport);
      this.client = client;
      return client;
    })();
    try {
      return await this.connecting;
    } catch (e) {
      this.connecting = undefined;
      throw e;
    }
  }

  async close(): Promise<void> {
    await this.client?.close().catch(() => {});
    this.client = undefined;
    this.connecting = undefined;
  }

  /** Calls a tool and returns its single text item, or throws a GuidanceError. */
  private async call(tool: GuidanceCallLog['tool'], args: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; isError: boolean }> {
    for (let attempt = 0; attempt < 2; attempt++) {
      let res: ToolResult;
      try {
        const client = await this.connect();
        res = (await client.callTool({ name: tool, arguments: args }, undefined, { signal, timeout: CALL_TIMEOUT_MS })) as ToolResult;
      } catch (e) {
        this.opts.onCall?.({ tool, arguments: args, ok: false });
        if (e instanceof GuidanceError) throw e;
        const cause = (e as { cause?: unknown }).cause;
        if (cause instanceof GuidanceError) throw cause;
        const msg = (e as Error)?.message ?? String(e);
        if ((e as Error)?.name === 'AbortError' || /timed? ?out/i.test(msg)) throw new GuidanceError('timeout', 'The Precedera library did not respond in time.');
        if (/HTTP 5\d\d/.test(msg)) throw new GuidanceError('server_error', msg.slice(0, 300));
        throw new GuidanceError('network', 'Could not reach the Precedera library.');
      }
      const text = (res.content ?? []).map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join('\n');
      const err = errorResult(text);
      if (err) {
        this.opts.onCall?.({ tool, arguments: args, ok: false });
        if (err.code === 'rate_limited' && attempt === 0) {
          await this.sleep(Math.min(retryAfterSeconds(err.message) ?? 5, MAX_RATE_LIMIT_WAIT_S) * 1000 + 500);
          continue;
        }
        // invalid_input would be a bug in this app; it is reported like a server fault.
        throw new GuidanceError(err.code === 'rate_limited' ? 'rate_limited' : 'server_error', `${err.code}: ${err.message}`.slice(0, 300));
      }
      // isError is also true for a fetch that returned no entry at all; that result still has a
      // header and notes, and is parsed like any other. Anything else with isError is a fault.
      if (res.isError && formatVersion(text) === undefined) {
        this.opts.onCall?.({ tool, arguments: args, ok: false });
        throw new GuidanceError('server_error', text.slice(0, 300) || 'The Precedera library returned an error.');
      }
      this.checkVersion(text);
      return { text, isError: !!res.isError };
    }
    throw new GuidanceError('rate_limited', 'The Precedera library is busy.');
  }

  private checkVersion(text: string): void {
    const v = formatVersion(text);
    if (v !== undefined && v !== SUPPORTED_FORMAT_VERSION && !this.warned) {
      this.warned = true;
      this.opts.onFormatWarning?.(v);
    }
  }

  private log(tool: GuidanceCallLog['tool'], args: Record<string, unknown>, meta: ParsedMeta): void {
    this.opts.onCall?.({ tool, arguments: args, ok: true, inquiriesUsed: meta.inquiriesUsed, account: meta.account });
  }

  /**
   * One search. A payment_required note means the account has no paid access and paid entries
   * matched; for a family-filtered paid family nothing useful can come back, so lookup stops.
   */
  async search(query: string, family: string, signal?: AbortSignal): Promise<GuidanceSearchResult> {
    const args = { query, family };
    const { text } = await this.call('search_guidance', args, signal);
    const r = parseSearch(text);
    this.log('search_guidance', args, r);
    if (r.notes.some((n) => n.code === 'payment_required') && !r.candidates.some((c) => c.tag.includes('public'))) {
      throw new GuidanceError('payment_required', 'No paid access on this Precedera account.');
    }
    return r;
  }

  /**
   * list_families: uses no inquiries, and for a signed-in caller carries the Account line.
   * Used to show the remaining balance (taken from the server, never stored in the app).
   */
  async accountStatus(signal?: AbortSignal): Promise<{ account?: string; formatVersion?: number }> {
    const { text } = await this.call('list_families', {}, signal);
    const account = accountLine(text);
    this.opts.onCall?.({ tool: 'list_families', arguments: {}, ok: true, inquiriesUsed: 0, account });
    return { account, formatVersion: formatVersion(text) };
  }

  async getEntries(ids: string[], signal?: AbortSignal): Promise<GuidanceFetchResult> {
    if (ids.length < 1 || ids.length > 5) throw new Error('get_entries takes one to five IDs per call.');
    const args = { ids };
    const { text } = await this.call('get_entries', args, signal);
    const r = parseEntries(text);
    this.log('get_entries', args, r);
    if (!r.entries.length && r.notes.some((n) => n.code === 'payment_required')) {
      throw new GuidanceError('payment_required', 'No paid access on this Precedera account.');
    }
    return r;
  }
}
