// The engine's port to the GAAP MCP (knowledge/ implements it). The engine only ever sends
// search queries and entry IDs through this port: never contract text, facts or file names.

import type { ProxyError } from './errors';

export interface GuidanceCandidate {
  /** Entry ID, e.g. "REV-123". */
  id: string;
  /** Raw bracket content from the shortlist line, e.g. "REV, paid". */
  tag: string;
  family: string;
  /** The question the entry answers. */
  title: string;
  /** The candidate's Terms line without the "Terms:" prefix, or "". */
  terms: string;
  /** 1-based position in its shortlist. */
  rank: number;
}

export interface GuidanceEntry {
  id: string;
  family: string;
  /** Entry text with metering and account lines removed. */
  body: string;
}

export interface GuidanceMeta {
  /** Response format version the server declared, if any. */
  formatVersion?: number;
  /** Library version the server declared on the same header line, if any. */
  libraryVersion?: string;
  /** The server's account line, e.g. "Account: 9 of 10 trial inquiries left ...". */
  account?: string;
}

export interface GuidanceSearchResult extends GuidanceMeta {
  candidates: GuidanceCandidate[];
}

export interface GuidanceFetchResult extends GuidanceMeta {
  entries: GuidanceEntry[];
}

export type GuidanceErrorKind = 'sign_in' | 'payment_required' | 'rate_limited' | 'server_error' | 'network' | 'timeout' | 'proxy_auth' | 'proxy_blocked';

export class GuidanceError extends Error {
  readonly kind: GuidanceErrorKind;
  constructor(kind: GuidanceErrorKind, message: string) {
    super(message);
    this.name = 'GuidanceError';
    this.kind = kind;
  }
}

export function isGuidanceError(e: unknown): e is GuidanceError {
  return e instanceof Error && e.name === 'GuidanceError';
}

export interface GuidanceClient {
  search(query: string, family: string, signal?: AbortSignal): Promise<GuidanceSearchResult>;
  getEntries(ids: string[], signal?: AbortSignal): Promise<GuidanceFetchResult>;
}

/** User-facing text for each guidance failure. The run continues without guidance. */
export function describeGuidanceError(kind: GuidanceErrorKind): string {
  switch (kind) {
    case 'sign_in':
      return 'Precedera did not accept your sign-in or API key (it may have expired or been disconnected). Sign in again in Settings. This review continued without guidance.';
    case 'payment_required':
      return 'Your Precedera account has no inquiries left (no plan, balance or trial inquiries). This review continued without guidance.';
    case 'rate_limited':
      return 'The Precedera library is busy. This review continued without guidance.';
    case 'timeout':
      return 'The Precedera library did not respond in time. This review continued without guidance.';
    case 'network':
      return 'Could not reach the Precedera library. This review continued without guidance.';
    case 'proxy_auth':
      return "Your network's proxy server asked for a username and password, which Precedera RevRec can't supply yet, so the Precedera library couldn't be reached. This review continued without guidance.";
    case 'proxy_blocked':
      return "Your network's proxy server would not connect to the Precedera library. This review continued without guidance.";
    default:
      return 'The Precedera library returned an error. This review continued without guidance.';
  }
}

export const PRECEDERA_PURCHASE_URL = 'https://mcp.precedera.com/account?intent=block';

/** A guidance failure for a proxy refusal. Its message names the blocked host for the user's IT team. */
export function guidanceProxyError(e: ProxyError): GuidanceError {
  return e.problem === 'auth'
    ? new GuidanceError('proxy_auth', describeGuidanceError('proxy_auth'))
    : new GuidanceError(
        'proxy_blocked',
        `Your network's proxy server would not connect to ${e.host}, so the Precedera library couldn't be reached. Ask your IT team to allow ${e.host}. This review continued without guidance.`,
      );
}

/** The message to show for a guidance failure. */
export function describeGuidanceFailure(e: GuidanceError): string {
  return e.kind === 'proxy_auth' || e.kind === 'proxy_blocked' ? e.message : describeGuidanceError(e.kind);
}
