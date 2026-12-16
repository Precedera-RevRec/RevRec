// Parses GAAP MCP text results by the stable line patterns of the server's response format
// (response format 1, published 2026-12-02). The patterns below are copied from that document's
// "Stable lines" section.
// Rules from the contract:
// - key on codes and captured values, never on sentence wording (which may change);
// - skip lines that match no stable pattern, and treat an unknown code as unrecognized;
// - check the format number on the header line and warn (not fail) on one this build does not know.

import type { GuidanceCandidate, GuidanceEntry, GuidanceFetchResult, GuidanceSearchResult } from '../engine/guidance';

export const SUPPORTED_FORMAT_VERSION = 1;

/** Stable line patterns, format 1. */
export const PATTERNS = {
  header: /^Precedera Technical Library, version (\S+), response format (\d+)$/,
  query: /^Query: (.+?)(?: \(family ([A-Z]+)\))?$/,
  shortlist: /^Shortlist: (\d+) candidates?, best match first\./,
  candidate: /^(\d+)\. ([A-Z]+-\d+) \[([A-Z]+), (public|paid)(?:, linked to ([A-Z]+-\d+))?\] (.+)$/,
  terms: /^ {3}Terms: (.*)$/,
  note: /^Note \((partial_match|no_match|payment_required|not_found)\): (.+)$/,
  metering:
    /^Metering: (?:(1 inquiry|1 trial inquiry), covering up to (\d+) fetches of this shortlist's paid entries until (\d{2}:\d{2}) UTC(?:; as nothing matched closely, the next search before (\d{2}:\d{2}) UTC is free and shares these fetches)?\.|not counted, as the free follow-up to the (\d{2}:\d{2}) UTC search, which matched no entry closely; (?:up to (\d+) more paid entries from either shortlist are covered until (\d{2}:\d{2}) UTC|that search's covered fetches are used up, so a paid fetch uses 1 inquiry per call)\.)$/,
  autoReload: /^Auto-reload charged the saved card (\S+) for (\d+) inquiries\.$/,
  account: /^Account: (.+)$/,
  entryHeader:
    /^=== ([A-Z]+-\d+) \| family ([A-Z]+) \| (public, free|covered by your search \((?:already fetched under it; )?(\d+) covered fetches left until (\d{2}:\d{2}) UTC\)|not covered by a recent search; this call used (1 inquiry|1 trial inquiry)) ===$/,
  error: /^Error \((invalid_input|rate_limited|server_error)\): (.+)$/,
} as const;

/** Parts of the Account line (`account.*` under Stable lines). Each matches anywhere in the line. */
export const ACCOUNT_PATTERNS = {
  trial: /(\d+) of (\d+) trial inquiries left(?:, until (\d{4}-\d{2}-\d{2}))?\./,
  trialExpired: /The trial inquiries expired on (\d{4}-\d{2}-\d{2})\./,
  included: /Included inquiries left: (\d+) of (\d+)(?: \(period ends (\d{4}-\d{2}-\d{2})\))?\./,
  block: /Block balance: (\d+) inquiries \((\S+)\)(?:, next expiry (\d{4}-\d{2}-\d{2}))?\./,
  autoReload: /Auto-reload (on, up to (\S+) a month|off|paused)\./,
  none: /No plan or pay-per-use balance(, so only public entries are returned)?\./,
} as const;

/**
 * Whether the account can pay for a search that lists paid entries: trial, plan or block inquiries
 * left, or auto-reload on. False when the line says there is nothing; undefined when it can't tell.
 */
export function inquiriesAvailable(line?: string): boolean | undefined {
  if (!line) return undefined;
  const count = (re: RegExp) => {
    const m = re.exec(line);
    return m ? Number(m[1]) : undefined;
  };
  const trial = ACCOUNT_PATTERNS.trialExpired.test(line) ? 0 : count(ACCOUNT_PATTERNS.trial);
  const included = count(ACCOUNT_PATTERNS.included);
  const block = count(ACCOUNT_PATTERNS.block);
  const autoReloadOn = (ACCOUNT_PATTERNS.autoReload.exec(line)?.[1] ?? '').startsWith('on');
  if ((trial ?? 0) > 0 || (included ?? 0) > 0 || (block ?? 0) > 0 || autoReloadOn) return true;
  if (ACCOUNT_PATTERNS.none.test(line) || trial !== undefined || included !== undefined || block !== undefined) return false;
  return undefined;
}

/** The MCP SDK's own argument-error prefix; treated as invalid_input. */
const SDK_INPUT_ERROR = /^Input validation error:/;

export type NoteCode = 'partial_match' | 'no_match' | 'payment_required' | 'not_found';
export type ErrorCode = 'invalid_input' | 'rate_limited' | 'server_error';

export interface ParsedNote {
  code: NoteCode;
  text: string;
}

export interface ParsedMeta {
  /** Format number from the header line; undefined for error results, which have no header. */
  formatVersion?: number;
  /** Library version from the header line; undefined for error results. */
  libraryVersion?: string;
  /** The whole Account line, when present. */
  account?: string;
  notes: ParsedNote[];
  /** Inquiries this call used, from the Metering line (searches) or entry headers (fetches). */
  inquiriesUsed: number;
}

const lines = (text: string) => (text ?? '').split('\n');

export function formatVersion(text: string): number | undefined {
  const first = lines(text).find((l) => l.trim() !== '');
  const m = first ? PATTERNS.header.exec(first) : null;
  return m ? Number(m[2]) : undefined;
}

export function libraryVersion(text: string): string | undefined {
  const first = lines(text).find((l) => l.trim() !== '');
  const m = first ? PATTERNS.header.exec(first) : null;
  return m ? m[1] : undefined;
}

export function accountLine(text: string): string | undefined {
  return lines(text).find((l) => PATTERNS.account.test(l));
}

function notes(text: string): ParsedNote[] {
  const out: ParsedNote[] = [];
  for (const l of lines(text)) {
    const m = PATTERNS.note.exec(l);
    if (m) out.push({ code: m[1] as NoteCode, text: m[2] as string });
  }
  return out;
}

/** Inquiries used, by the contract: a Metering line saying "1 inquiry" or "1 trial inquiry", or any entry header saying "this call used ...". No Metering line means not counted. */
export function inquiriesCounted(text: string): number {
  for (const l of lines(text)) {
    const m = PATTERNS.metering.exec(l);
    if (m) return m[1] ? 1 : 0;
  }
  // Uncovered fetched entries cost one inquiry for the whole call, however many there are.
  return lines(text).some((l) => PATTERNS.entryHeader.exec(l)?.[6]) ? 1 : 0;
}

/** An `Error (<code>): ...` result, or the SDK's argument error. */
export function errorResult(text: string): { code: ErrorCode; message: string } | undefined {
  const first = lines(text).find((l) => l.trim() !== '') ?? '';
  const m = PATTERNS.error.exec(first);
  if (m) return { code: m[1] as ErrorCode, message: m[2] as string };
  if (SDK_INPUT_ERROR.test(first)) return { code: 'invalid_input', message: first };
  return undefined;
}

/** Seconds to wait from a rate_limited message ("Retry after 25 seconds."), if given. */
export function retryAfterSeconds(message: string): number | undefined {
  const m = /Retry after (\d+) seconds?/i.exec(message);
  return m ? Number(m[1]) : undefined;
}

function meta(text: string): ParsedMeta {
  return { formatVersion: formatVersion(text), libraryVersion: libraryVersion(text), account: accountLine(text), notes: notes(text), inquiriesUsed: inquiriesCounted(text) };
}

export function parseSearch(text: string): GuidanceSearchResult & ParsedMeta {
  const candidates: GuidanceCandidate[] = [];
  let last: GuidanceCandidate | undefined;
  for (const l of lines(text)) {
    const c = PATTERNS.candidate.exec(l);
    if (c) {
      const family = c[3] as string;
      const access = c[4] as string;
      const linked = c[5] ? `, linked to ${c[5]}` : '';
      last = { id: c[2] as string, tag: `${family}, ${access}${linked}`, family, title: (c[6] as string).trim(), terms: '', rank: Number(c[1]) };
      candidates.push(last);
      continue;
    }
    const t = PATTERNS.terms.exec(l);
    if (t && last && !last.terms) {
      last.terms = (t[1] as string).trim();
      continue;
    }
    if (l.trim() !== '') last = undefined;
  }
  return { candidates, ...meta(text) };
}

/** Entry text runs from its header to the next entry header, `Note (` line, Account line (or the auto-reload line just before it), or the end. */
export function parseEntries(text: string): GuidanceFetchResult & ParsedMeta {
  const entries: GuidanceEntry[] = [];
  let current: { id: string; family: string; body: string[] } | undefined;
  const close = () => {
    if (!current) return;
    const body = current.body.join('\n').trim();
    if (body) entries.push({ id: current.id, family: current.family, body });
    current = undefined;
  };
  for (const l of lines(text)) {
    const h = PATTERNS.entryHeader.exec(l);
    if (h) {
      close();
      current = { id: h[1] as string, family: h[2] as string, body: [] };
      continue;
    }
    if (PATTERNS.note.test(l) || PATTERNS.account.test(l) || PATTERNS.autoReload.test(l) || PATTERNS.header.test(l)) {
      close();
      continue;
    }
    current?.body.push(l);
  }
  close();
  return { entries, ...meta(text) };
}
