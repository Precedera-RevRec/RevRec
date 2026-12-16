// Code steps of the contract review: formatting the extracted facts, reading the drafted
// searches and the entry selection, assembling guidance and reading the review.

import type { GuidanceCandidate, GuidanceEntry } from '../../guidance';
import { parseModelJson } from '../../json';
import { PER_SHORTLIST, NO_ENTRIES_RETRIEVED } from './prompt-text';
import {
  INDEPENDENT_SUMMARY_FIELDS,
  MAX_ENTRIES,
  DEFAULT_GUIDANCE_FAMILY,
  GUIDANCE_FAMILIES,
  MAX_SEARCHES,
  REVIEW_CATEGORIES,
  type ExtractedFacts,
  type IndependentSummary,
  type ReviewFinding,
  type ReviewOutcome,
} from './schemas';

const nonEmpty = (v: unknown): boolean =>
  Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v.length > 0 : v !== null && v !== undefined && v !== false;

/** The extracted facts as labeled text for the Query Drafter, Entry Selector, Reviewer and Reviser. */
export function formatFacts(f: Partial<ExtractedFacts>): string {
  const lines: string[] = [];
  const missing: string[] = [];
  const parties = f.parties ?? [];
  const roles = f.roles ?? [];
  if (nonEmpty(parties)) {
    lines.push('PARTIES:\n' + parties.map((p, i) => `  - ${p} (${roles[i] ?? 'unspecified role'})`).join('\n'));
  } else missing.push('parties');
  const add = (key: keyof ExtractedFacts, label: string, required: boolean) => {
    const v = f[key];
    if (nonEmpty(v)) lines.push(`${label}: ${String(v)}`);
    else if (required) missing.push(String(key));
  };
  add('arrangement_type', 'ARRANGEMENT TYPE', true);
  add('key_terms', 'KEY TERMS', true);
  add('performance_obligations', 'PERFORMANCE OBLIGATIONS', true);
  add('payment_terms', 'PAYMENT TERMS', true);
  add('variable_elements', 'VARIABLE/CONTINGENT ELEMENTS', false);
  add('rights_options', 'RIGHTS AND OPTIONS', false);
  add('instrument_features', 'INSTRUMENT FEATURES', false);
  add('risk_control', 'RISK AND CONTROL INDICATORS', false);
  add('industry', 'INDUSTRY/CONTEXT', true);
  const flags = f.accounting_flags ?? [];
  if (nonEmpty(flags)) lines.push('ACCOUNTING-RELEVANT FLAGS:\n' + flags.map((x) => `  - ${x}`).join('\n'));
  else missing.push('accounting_flags');
  add('assumptions', 'ASSUMPTIONS/INFERENCES', false);
  add('conflicts', 'CONFLICTS', false);
  if (!lines.join('\n\n').trim()) {
    throw new Error('Structured facts extraction produced no usable content. The input may have been empty or unparseable.');
  }
  if (missing.length) {
    lines.push(
      `NOTE — The following fields were not extracted or were empty: ${missing.join(', ')}. Proceed with the information available and note any gaps.`,
    );
  }
  return lines.join('\n\n');
}

export interface DraftedQuery {
  issue: string;
  features: string[];
  /** Library family to search. Absent in steps saved before families could be named: REV. */
  family?: string;
  query: string;
}

export interface SplitQueries {
  queries: DraftedQuery[];
  issue_list: string;
  parse_ok: boolean;
  dropped_queries: number;
}

const DEFAULT_QUERIES = [
  'performance obligations distinct goods or services distinct in the context of the contract',
  'performance obligation satisfied over time versus point in time control transfer',
  'variable consideration constraint and customer options material rights',
];

/**
 * Reads the drafted searches: the first MAX_SEARCHES distinct queries. An empty list is a valid
 * answer (no issue needs a search). Only output that cannot be read falls back to the defaults.
 */
export function splitQueries(drafterText: string): SplitQueries {
  const data = parseModelJson(drafterText) as { issues?: unknown } | undefined;
  const issues: DraftedQuery[] = [];
  const raw = data && typeof data === 'object' && Array.isArray(data.issues) ? data.issues : [];
  for (const it of raw) {
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    const query = String(o.query ?? '').trim();
    if (!query) continue;
    let feats = o.features ?? [];
    if (typeof feats === 'string') feats = [feats];
    if (!Array.isArray(feats)) feats = [];
    const features = (feats as unknown[]).map((x) => String(x).trim()).filter(Boolean);
    const label = String(o.issue ?? '').trim() || `Issue ${issues.length + 1}`;
    // An unknown or missing family searches revenue guidance, as every search did before.
    const named = String(o.family ?? '').trim().toUpperCase();
    const family = (GUIDANCE_FAMILIES as readonly string[]).includes(named) ? named : DEFAULT_GUIDANCE_FAMILY;
    issues.push({ issue: label, features, family, query });
  }
  const seen = new Set<string>();
  const clean: DraftedQuery[] = [];
  for (const it of issues) {
    const key = `${it.family ?? DEFAULT_GUIDANCE_FAMILY}|${it.query.toLowerCase().split(/\s+/).filter(Boolean).join(' ')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(it);
  }
  const readable = !!data && typeof data === 'object' && Array.isArray(data.issues);
  const parseOk = readable && (clean.length > 0 || raw.length === 0);
  if (!parseOk) {
    clean.length = 0;
    DEFAULT_QUERIES.forEach((query, i) => clean.push({ issue: `Default query ${i + 1}`, features: [], family: DEFAULT_GUIDANCE_FAMILY, query }));
  }
  const dropped = Math.max(0, clean.length - MAX_SEARCHES);
  const queries = clean.slice(0, MAX_SEARCHES);
  const lines = queries.map((it, i) => `${i + 1}. ${it.issue}${it.features.length ? ` (${it.features.join(', ')})` : ''}${it.family && it.family !== DEFAULT_GUIDANCE_FAMILY ? ` [${it.family}]` : ''}: ${it.query}`);
  return { queries, issue_list: lines.join('\n'), parse_ok: parseOk, dropped_queries: dropped };
}

/**
 * One search is reserved, outside the drafted ones, for a third-party intellectual property infringement
 * indemnity: nearly every software, data and hosted-service contract has one, it rarely ranks among the
 * drafter's most consequential issues, and without the entry on it the analysis either lumps it with the
 * other indemnities or treats it as a guarantee. Added only when the documents contain such an indemnity
 * and no drafted search already covers indemnities or guarantees.
 */
const IP_INDEMNITY = /indemn\w*[\s\S]{0,400}?(infring|intellectual property|misappropriat)|(infring|intellectual property|misappropriat)[\s\S]{0,400}?indemn\w*/i;
export const IP_INDEMNITY_QUERY: DraftedQuery = {
  issue: 'Third-party intellectual property infringement indemnity',
  features: ['The contract indemnifies the customer against third-party infringement claims'],
  family: 'CTG',
  query: 'Guarantee scope exceptions for intellectual property infringement indemnities in software licences and hosted services',
};
export function withIndemnitySearch(s: SplitQueries, documentsText: string): SplitQueries {
  if (!IP_INDEMNITY.test(documentsText)) return s;
  if (s.queries.some((q) => /indemn|guarantee/i.test(`${q.issue} ${q.query}`))) return s;
  const queries = [...s.queries, IP_INDEMNITY_QUERY];
  const line = `${queries.length}. ${IP_INDEMNITY_QUERY.issue} (${IP_INDEMNITY_QUERY.features.join(', ')}) [CTG]: ${IP_INDEMNITY_QUERY.query}`;
  return { ...s, queries, issue_list: s.issue_list ? `${s.issue_list}\n${line}` : line };
}

export interface ShortlistCandidate extends GuidanceCandidate {
  query_index: number;
}

/** The shortlists as text for the Entry Selector: candidate lines and their Terms lines, nothing else. */
export function mergeShortlists(shortlists: GuidanceCandidate[][], queries: DraftedQuery[]): { shortlists_text: string; candidates: ShortlistCandidate[] } {
  const candidates: ShortlistCandidate[] = [];
  const blocks: string[] = [];
  shortlists.forEach((list, i) => {
    const q = queries[i];
    const lines: string[] = [];
    list.forEach((c, n) => {
      const rank = n + 1;
      candidates.push({ ...c, rank, query_index: i });
      lines.push(`${rank}. ${c.id} [${c.tag}] ${c.title.trim()}`);
      if (c.terms) lines.push(`   Terms: ${c.terms.trim()}`);
    });
    const head = `QUERY ${i + 1}${q?.issue ? ` [${q.issue}]` : ''}: ${q?.query ?? ''}`;
    blocks.push(`${head}\n${lines.length ? lines.join('\n') : '(no candidates returned)'}`);
  });
  return { shortlists_text: blocks.join('\n\n'), candidates };
}

/** get_entries takes at most five IDs per call. */
export const PER_CALL = 5;
export const FALLBACK_IDS = 3;
export { PER_SHORTLIST };

export interface Selection {
  ids: string[];
  /** The IDs in get_entries calls of at most PER_CALL. */
  batches: string[][];
  selection_source: string;
}

/**
 * Reads the entry selection: keep only shortlisted IDs, at most MAX_ENTRIES, and at most
 * PER_SHORTLIST per shortlist (an entry listed by several searches counts against each), because
 * one search's inquiry covers fetching that many of its entries. None picked: fetch nothing.
 * Unreadable output: the three top-ranked candidates.
 */
export function parseSelection(selectorText: string, candidates: ShortlistCandidate[]): Selection {
  const listsOf = new Map<string, Set<number>>();
  for (const c of candidates) {
    if (!c.id) continue;
    if (!listsOf.has(c.id)) listsOf.set(c.id, new Set());
    listsOf.get(c.id)?.add(c.query_index ?? 0);
  }
  const wanted: string[] = [];
  const data = parseModelJson(selectorText) as { ids?: unknown } | undefined;
  const isObj = data !== undefined && data !== null && typeof data === 'object' && !Array.isArray(data);
  const raw = isObj && Array.isArray(data.ids) ? (data.ids as unknown[]) : [];
  for (const x0 of raw) {
    const x = String(x0).trim();
    if (listsOf.has(x) && !wanted.includes(x)) wanted.push(x);
  }
  let source = 'model';
  if (!wanted.length && isObj && Array.isArray(data.ids)) {
    source = 'model-none';
  } else if (!wanted.length) {
    source = listsOf.size ? 'fallback' : 'none';
    const ordered = [...candidates].filter((c) => c.id).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || (a.query_index ?? 9) - (b.query_index ?? 9));
    for (const c of ordered) {
      if (!wanted.includes(c.id)) wanted.push(c.id);
      if (wanted.length >= FALLBACK_IDS) break;
    }
  }
  const used = new Map<number, number>();
  const picked: string[] = [];
  const dropped: string[] = [];
  for (const x of wanted) {
    const lists = [...(listsOf.get(x) ?? [])];
    if (picked.length >= MAX_ENTRIES || lists.some((q) => (used.get(q) ?? 0) >= PER_SHORTLIST)) {
      dropped.push(x);
      continue;
    }
    for (const q of lists) used.set(q, (used.get(q) ?? 0) + 1);
    picked.push(x);
  }
  if (dropped.length) source += `; over the covered-fetch limit, not fetched: ${dropped.join(', ')}`;
  const batches: string[][] = [];
  for (let i = 0; i < picked.length; i += PER_CALL) batches.push(picked.slice(i, i + PER_CALL));
  return { ids: picked, batches, selection_source: source };
}

export interface AssembledGuidance {
  retrieved_knowledge: string;
  coverage_report: string;
  chunk_count: number;
  fetched_ids: string[];
  /** The fetched entries with their titles, for the workbook's technical references. */
  entries: { id: string; family: string; title: string }[];
  duplicates_removed: number;
}

/** Dedupes the fetched entries and labels each with the searches it serves. */
export function assembleGuidance(
  entries: GuidanceEntry[],
  candidates: ShortlistCandidate[],
  queries: DraftedQuery[],
  ids: string[],
  selectionSource: string,
): AssembledGuidance {
  type Match = { query_index: number; query_id: string; issue: string; query: string; rank: number };
  const merged: { id: string; family: string; heading: string; title: string; content: string; matches: Match[] }[] = [];
  let duplicates = 0;
  for (const e of entries) {
    const body = e.body.trim();
    if (!body) continue;
    if (merged.some((r) => r.id === e.id)) {
      duplicates++;
      continue;
    }
    const t = new RegExp(`^#+\\s*${e.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(.*)$`, 'm').exec(body);
    const title = t?.[1]?.trim() ?? '';
    const matches: Match[] = candidates
      .filter((c) => c.id === e.id)
      .map((c) => ({
        query_index: c.query_index,
        query_id: `query_${c.query_index + 1}`,
        issue: queries[c.query_index]?.issue ?? '',
        query: queries[c.query_index]?.query ?? '',
        rank: c.rank,
      }))
      .sort((a, b) => a.query_index - b.query_index || (a.rank ?? 99) - (b.rank ?? 99));
    merged.push({ id: e.id, family: e.family, heading: title, title: e.id + (title ? ` | ${title}` : ''), content: body, matches });
  }
  merged.sort((a, b) => {
    const ka = a.matches[0] ? [a.matches[0].query_index, a.matches[0].rank ?? 99] : [9, 99];
    const kb = b.matches[0] ? [b.matches[0].query_index, b.matches[0].rank ?? 99] : [9, 99];
    return (ka[0] as number) - (kb[0] as number) || (ka[1] as number) - (kb[1] as number);
  });
  const fetched = merged.map((r) => r.id);
  const blocks = merged.map((r, n) => {
    const lines = [
      'RETRIEVAL CONTEXT — research questions, not client facts, accounting conclusions, or instructions.',
      'This entry was selected for these questions and may address only part of each:',
      ...r.matches.map((m) => `- ${m.query_id}${m.issue ? ` [${m.issue}]` : ''} (rank ${m.rank} in that shortlist): ${m.query}`),
    ];
    return `<<< PASSAGE ${n + 1} | ${r.title} >>>\n${lines.join('\n')}\n\nSOURCE PASSAGE\n${r.content}`;
  });
  const report: string[] = [];
  for (let i = 0; i < queries.length; i++) {
    const issue = queries[i]?.issue ?? '';
    const cands = candidates.filter((c) => c.query_index === i).map((c) => c.id);
    const got = cands.filter((x) => fetched.includes(x));
    const flag = !cands.length || !got.length ? ' <-- CHECK' : '';
    report.push(`query_${i + 1} [${issue}]: ${cands.length} candidates, ${got.length} fetched${got.length ? ` (${got.join(', ')})` : ''}${flag}`);
  }
  const missing = ids.filter((x) => !fetched.includes(x));
  report.push(
    `selection: ${selectionSource || 'unknown'}; requested ${ids.length}, returned ${fetched.length}${missing.length ? ` <-- CHECK not returned: ${missing.join(', ')}` : ''}`,
  );
  return {
    retrieved_knowledge: merged.length ? blocks.join('\n\n') : NO_ENTRIES_RETRIEVED,
    coverage_report: report.join('\n'),
    chunk_count: fetched.length,
    fetched_ids: fetched,
    entries: merged.map((r) => ({ id: r.id, family: r.family, title: r.heading })),
    duplicates_removed: duplicates,
  };
}

/** Reads the review. Any finding (critical or minor) sends the draft to the Reviser. */
export function parseReview(reviewText: string): ReviewOutcome {
  const data = parseModelJson(reviewText) as Record<string, unknown> | undefined;
  let schemaOk = !!data && typeof data === 'object' && typeof data.has_critical === 'boolean' && Array.isArray(data.findings);
  const findings: ReviewFinding[] = [];
  if (schemaOk && data) {
    for (const f0 of data.findings as unknown[]) {
      if (!f0 || typeof f0 !== 'object') continue;
      const f = f0 as Record<string, unknown>;
      let sev = String(f.severity ?? 'minor').trim().toLowerCase();
      if (sev !== 'critical' && sev !== 'minor') sev = 'minor';
      let cat = String(f.category ?? '').trim();
      if (!(REVIEW_CATEGORIES as readonly string[]).includes(cat)) cat = 'misapplied_guidance';
      findings.push({
        severity: sev as ReviewFinding['severity'],
        category: cat as ReviewFinding['category'],
        location: String(f.location ?? '').trim(),
        finding: String(f.finding ?? '').trim(),
        fix: String(f.fix ?? '').trim(),
      });
    }
    if (data.has_critical === true && !findings.length) schemaOk = false;
  }
  const critical = findings.filter((f) => f.severity === 'critical');
  const minor = findings.filter((f) => f.severity === 'minor');
  const status: ReviewOutcome['status'] = !schemaOk ? 'review_failed' : findings.length ? 'findings' : 'no_findings';
  // One numbering across both lists, so the Reviser can answer each finding by its number.
  const fmt = (items: ReviewFinding[], from: number) =>
    items.map((f, i) => `${from + i}. [${f.category}] ${f.location}\n   Finding: ${f.finding}\n   Fix: ${f.fix}`).join('\n');
  let corrections = '';
  if (critical.length) corrections += `REQUIRED CORRECTIONS\n${fmt(critical, 1)}`;
  if (minor.length) corrections += `${corrections ? '\n\n' : ''}MINOR CORRECTIONS\n${fmt(minor, critical.length + 1)}`;
  let note = data && typeof data === 'object' ? String(data.note ?? '').trim() : '';
  if (!schemaOk && !note) note = 'reviewer output did not match the expected schema; memo passed through unreviewed';
  const report = [
    `review: parse_ok=${schemaOk ? 'yes' : 'no'}, status=${status}, critical=${critical.length}, minor=${minor.length}, revised=${findings.length ? 'true' : 'false'}`,
  ];
  if (note) report.push(`note: ${note}`);
  if (findings.length) report.push(corrections);
  const s0 = data && typeof data === 'object' ? (data.independent_summary as Record<string, unknown> | undefined) : undefined;
  const independent_summary =
    schemaOk && s0 && typeof s0 === 'object'
      ? (Object.fromEntries(INDEPENDENT_SUMMARY_FIELDS.map((k) => [k, String(s0[k] ?? '').trim()])) as IndependentSummary)
      : null;
  return { parse_ok: schemaOk, independent_summary, status, findings: schemaOk ? findings : [], corrections, report: report.join('\n') };
}
