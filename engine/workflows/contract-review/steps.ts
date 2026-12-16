// The contract review pipeline as a linear list of steps. Guidance steps run only when the
// user has connected a Precedera account; the runner skips them otherwise.

import { z } from 'zod';
import { ModelError } from '../../errors';
import { isGuidanceError, describeGuidanceFailure, type GuidanceCandidate, type GuidanceEntry } from '../../guidance';
import { callJson, validateJson } from '../../json';
import { joinDocuments } from '../../extract';
import { checkQuotes } from '../../quotes';
import type { StepContext, StepDecl } from '../../workflow';
import { allocatedAmounts, splitPending, allocationIsProvisional, checkAnalysis, countedObligations, guardRevision, formatChecks, normalizeAnalysis, quantifiedSubtotal, transactionPriceTotal } from './checks';
import { assembleGuidance, formatFacts, mergeShortlists, parseReview, parseSelection, splitQueries, withIndemnitySearch, type ShortlistCandidate } from './code-rules';
import {
  GUIDANCE_NOT_USED,
  ISSUE_LIST_NOT_USED,
  NO_CHECK_ISSUES,
  NO_SEARCHES_NEEDED,
  analyzerPrompt,
  entrySelectorPrompt,
  extractorPrompt,
  queryDrafterPrompt,
  reviewerPrompt,
  reviewerRequestsPrompt,
  reviserPrompt,
  checkRepairPrompt,
  schemaFixPrompt,
  summaryWriterPrompt,
} from './prompts';
import {
  ANALYSIS_JSON_SCHEMA,
  AutomatedCheck,
  Analysis,
  ENTRY_SELECTION_JSON_SCHEMA,
  EXTRACTED_FACTS_JSON_SCHEMA,
  EntrySelection,
  ExtractedFacts,
  GUIDANCE_STATUSES,
  GuidanceQueryLog,
  QUERY_DRAFT_JSON_SCHEMA,
  QueryDraft,
  QuoteCheckSchema,
  DEFAULT_GUIDANCE_FAMILY,
  OPEN_ITEM_PRIORITIES,
  REVIEW_JSON_SCHEMA,
  REVIEWER_REQUESTS_JSON_SCHEMA,
  ReviewerRequests,
  MAX_REVIEWER_SEARCHES,
  PER_REVIEWER_SEARCH,
  REVISED_ANALYSIS_JSON_SCHEMA,
  REVISED_SECTIONS_JSON_SCHEMA,
  REVISABLE_SECTIONS,
  RevisedSections,
  ReviewOutcome,
  ReviewResponse,
  RevisedAnalysis,
} from './schemas';

/** The family searched when a drafted query names none. */
export const GUIDANCE_FAMILY = DEFAULT_GUIDANCE_FAMILY;

// ---- shared helpers -------------------------------------------------------------------------

export function contractText(ctx: Pick<StepContext, 'inputs'>): string {
  return joinDocuments(ctx.inputs.documents);
}
const userFacts = (ctx: StepContext) => ctx.inputs.fields.user_facts ?? '';
const currentDate = (ctx: StepContext) => {
  if (ctx.inputs.fields.current_date) return ctx.inputs.fields.current_date;
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function out<T>(ctx: StepContext, id: string): T | undefined {
  return ctx.outputs[id] as T | undefined;
}

// ---- step output schemas ----------------------------------------------------------------------

const FactsOut = z.object({ facts: ExtractedFacts, formatted_facts: z.string() });
type FactsOut = z.infer<typeof FactsOut>;

const Abandoned = z.object({ abandoned: z.string().optional() });

const QueriesOut = Abandoned.extend({
  queries: z.array(z.object({ issue: z.string(), features: z.array(z.string()), family: z.string().optional(), query: z.string() })),
  issue_list: z.string(),
  parse_ok: z.boolean(),
});
type QueriesOut = z.infer<typeof QueriesOut>;

const CandidateSchema = z.object({
  id: z.string(),
  tag: z.string(),
  family: z.string(),
  title: z.string(),
  terms: z.string(),
  rank: z.number(),
  query_index: z.number(),
});
const SearchOut = Abandoned.extend({
  shortlists: z.array(z.array(z.object({ id: z.string(), tag: z.string(), family: z.string(), title: z.string(), terms: z.string(), rank: z.number() }))),
  searches: z.number().int(),
  /** Per query: null when the search succeeded, otherwise why it failed. */
  failures: z.array(z.string().nullable()).default([]),
  duration_ms: z.number().default(0),
  account: z.string().optional(),
  library_version: z.string().optional(),
});
type SearchOut = z.infer<typeof SearchOut>;

const SelectOut = Abandoned.extend({
  shortlists_text: z.string(),
  candidates: z.array(CandidateSchema),
  ids: z.array(z.string()),
  batches: z.array(z.array(z.string())),
  selection_source: z.string(),
});
type SelectOut = z.infer<typeof SelectOut>;

const FetchOut = Abandoned.extend({
  entries: z.array(z.object({ id: z.string(), family: z.string(), body: z.string() })),
  fetch_calls: z.number().int(),
  failed_calls: z.number().int().default(0),
  duration_ms: z.number().default(0),
  account: z.string().optional(),
});
type FetchOut = z.infer<typeof FetchOut>;

export const GuidanceOut = z.object({
  status: z.enum(GUIDANCE_STATUSES),
  retrieved_knowledge: z.string(),
  issue_list: z.string(),
  coverage_report: z.string(),
  chunk_count: z.number().int(),
  entry_ids: z.array(z.string()),
  duplicates_removed: z.number().int(),
  searches: z.number().int(),
  searches_failed: z.number().int(),
  fetch_calls: z.number().int(),
  duration_ms: z.number(),
  queries: z.array(GuidanceQueryLog),
  entries: z.array(z.object({ id: z.string(), family: z.string(), title: z.string() })).optional(),
  library_version: z.string().optional(),
  account: z.string().optional(),
  notice: z.string().optional(),
});
export type GuidanceOut = z.infer<typeof GuidanceOut>;

const AnalyzeOut = z.object({ analysis: Analysis, repaired: z.boolean(), checks: z.array(AutomatedCheck) });
type AnalyzeOut = z.infer<typeof AnalyzeOut>;

/** Guidance the reviewer asked for after reading the draft: its searches and the entries fetched for them. */
const ReviewerPull = z.object({
  queries: z.array(GuidanceQueryLog),
  entries: z.array(z.object({ id: z.string(), family: z.string(), title: z.string() })),
  entry_ids: z.array(z.string()),
  retrieved_knowledge: z.string(),
  searches: z.number().int(),
  searches_failed: z.number().int(),
  fetch_calls: z.number().int(),
  account: z.string().optional(),
});
export type ReviewerPull = z.infer<typeof ReviewerPull>;
const ReviewOut = ReviewOutcome.extend({ pulled: ReviewerPull.optional() });
const ReviseOut = z.object({ analysis: Analysis, revised: z.boolean(), note: z.string(), responses: z.array(ReviewResponse) });
type ReviseOut = z.infer<typeof ReviseOut>;
const SummaryOut = z.object({ executive_summary: z.string() });
const VerifyOut = z.object({
  analysis: Analysis,
  quote_checks: z.array(QuoteCheckSchema),
  checks: z.array(AutomatedCheck),
  normalized: z.number().int(),
});

/** Guidance text and issue list for Analyze and Review, whether or not lookup ran. */
export function guidanceFor(ctx: Pick<StepContext, 'outputs'>): { retrievedGuidance: string; issueList: string } {
  const g = ctx.outputs['assemble-guidance'] as GuidanceOut | undefined;
  if (!g) return { retrievedGuidance: GUIDANCE_NOT_USED, issueList: ISSUE_LIST_NOT_USED };
  // Entries the reviewer asked for reach every later step (the Reviser), after the ones the draft was written with.
  const pulled = (ctx.outputs['review'] as { pulled?: ReviewerPull } | undefined)?.pulled;
  return { retrievedGuidance: withPulled(g, pulled), issueList: g.issue_list || ISSUE_LIST_NOT_USED };
}

function withPulled(g: GuidanceOut, pulled: ReviewerPull | undefined): string {
  if (!pulled?.entry_ids.length) return g.retrieved_knowledge;
  return g.chunk_count ? `${g.retrieved_knowledge}\n\n${pulled.retrieved_knowledge}` : pulled.retrieved_knowledge;
}

/**
 * The reviewer's own retrieval: one short request to the review model for up to MAX_REVIEWER_SEARCHES
 * questions the retrieved entries do not address, then a search and a fetch for each. Any failure
 * leaves the review to run on the guidance the draft had.
 */
async function reviewerPull(ctx: StepContext, formattedFacts: string, draftJson: string): Promise<ReviewerPull | undefined> {
  const g = ctx.outputs['assemble-guidance'] as GuidanceOut | undefined;
  if (!ctx.guidance || !g || g.status === 'failed') return undefined;
  const have = new Set(g.entry_ids);
  const listed = (g.entries ?? []).map((e) => `${e.id} | ${e.title}`).join('\n') || 'None.';
  const p = reviewerRequestsPrompt({ formattedFacts, retrievedEntries: listed, draftJson });
  let requests: ReviewerRequests['requests'];
  try {
    const res = await ctx.models.review.complete({ ...p, temperature: 0, reasoningEffort: 'low', signal: ctx.signal, json: { name: 'reviewer_guidance_requests', schema: REVIEWER_REQUESTS_JSON_SCHEMA, structured: true } });
    const v = validateJson(res.text, ReviewerRequests);
    if (!v.ok) return undefined;
    const seen = new Set((g.queries ?? []).map((q) => q.query.trim().toLowerCase()));
    requests = v.value.requests.filter((r) => r.query.trim() && !seen.has(r.query.trim().toLowerCase())).slice(0, MAX_REVIEWER_SEARCHES);
  } catch (e) {
    if (ctx.signal.aborted || (e instanceof ModelError && e.kind !== 'invalid_output')) throw e;
    return undefined;
  }
  if (!requests.length) {
    ctx.note('The reviewer asked for no further guidance');
    return undefined;
  }
  const queries = requests.map((r) => ({ issue: r.issue, features: [r.reason], family: r.family ?? GUIDANCE_FAMILY, query: r.query }));
  const settled = await Promise.allSettled(queries.map((q) => ctx.guidance!.search(q.query, q.family, ctx.signal)));
  const candidates: ShortlistCandidate[] = [];
  const logs: ReviewerPull['queries'] = [];
  const wanted: string[] = [];
  let searches = 0;
  let failed = 0;
  let account: string | undefined;
  settled.forEach((r, i) => {
    const q = queries[i]!;
    if (r.status !== 'fulfilled') {
      failed++;
      logs.push({ issue: q.issue, requested_by: 'reviewer', family: q.family, query: q.query, ok: false, candidates: [], selected: [], error: abandonedReason(r.reason) });
      return;
    }
    searches++;
    account = r.value.account ?? account;
    r.value.candidates.forEach((c, n) => candidates.push({ ...c, rank: n + 1, query_index: i }));
    // The closest matches not already in hand; no selector call for two short lists.
    const picks = r.value.candidates.map((c) => c.id).filter((id) => !have.has(id) && !wanted.includes(id)).slice(0, PER_REVIEWER_SEARCH);
    wanted.push(...picks);
    logs.push({ issue: q.issue, requested_by: 'reviewer', family: q.family, query: q.query, ok: true, candidates: r.value.candidates.map((c) => c.id), selected: picks });
  });
  const entries: GuidanceEntry[] = [];
  let fetchCalls = 0;
  for (let i = 0; i < wanted.length; i += 5) {
    try {
      const res = await ctx.guidance.getEntries(wanted.slice(i, i + 5), ctx.signal);
      fetchCalls++;
      entries.push(...res.entries);
      account = res.account ?? account;
    } catch (e) {
      if (ctx.signal.aborted) throw e;
    }
  }
  const a = assembleGuidance(entries, candidates, queries, wanted, 'reviewer');
  // Number the passages after the draft's, and mark the questions as the reviewer's.
  const text = a.chunk_count
    ? a.retrieved_knowledge.replace(/<<< PASSAGE (\d+) \|/g, (_m, n: string) => `<<< PASSAGE ${Number(n) + g.chunk_count} |`).replace(/^- query_(\d+)/gm, '- reviewer_query_$1')
    : '';
  ctx.note(`The reviewer asked for ${requests.length} further search${requests.length === 1 ? '' : 'es'}: ${a.chunk_count} entr${a.chunk_count === 1 ? 'y' : 'ies'} added${failed ? `; ${failed} search${failed === 1 ? '' : 'es'} failed` : ''}`);
  return { queries: logs, entries: a.entries, entry_ids: a.fetched_ids, retrieved_knowledge: text, searches, searches_failed: failed, fetch_calls: fetchCalls, account };
}

/** Validated analysis, mechanically normalized, with the checks that still fail. */
function settle(a: Analysis): { analysis: Analysis; checks: AutomatedCheck[]; normalized: number } {
  const { analysis, changes } = normalizeAnalysis(a);
  return { analysis, checks: checkAnalysis(analysis), normalized: changes };
}

/**
 * One correction pass for contradictions the checks still find. The corrected JSON is kept only if
 * it validates and has fewer errors; otherwise the analysis passes through unchanged.
 */
async function repairCheckErrors(ctx: StepContext, analysis: Analysis): Promise<{ analysis: Analysis; repaired: number }> {
  const before = settle(analysis);
  const errors = before.checks.filter((c) => c.severity === 'error');
  if (!errors.length) return { analysis, repaired: 0 };
  const p = checkRepairPrompt({
    checkErrors: errors.map((c, i) => `${i + 1}. ${c.location}: ${c.message}`).join('\n'),
    draftJson: JSON.stringify(before.analysis),
  });
  try {
    const res = await ctx.models.analyze.complete({
      ...p,
      reasoningEffort: 'low',
      maxOutputTokens: 128000,
      signal: ctx.signal,
      json: { name: 'contract_review_check_repair', schema: ANALYSIS_JSON_SCHEMA, structured: false },
    });
    const v = validateJson(res.text, Analysis);
    if (!v.ok) {
      ctx.note(`Automated checks: the correction did not match the required format; ${errors.length} contradiction(s) remain`);
      return { analysis, repaired: 0 };
    }
    // The repair may not reach beyond the contradictions: the same limits as a revision apply, except that a
    // contradiction in the price status can only be resolved by letting the status change.
    const guarded = guardRevision(before.analysis, v.value, [], [], { allowStatusChange: true }).analysis;
    const left = settle(guarded).checks.filter((c) => c.severity === 'error').length;
    if (left >= errors.length) {
      ctx.note(`Automated checks: a correction was attempted and ${left} contradiction(s) remain`);
      return { analysis, repaired: 0 };
    }
    ctx.note(`Automated checks: ${errors.length - left} of ${errors.length} contradiction(s) corrected`);
    return { analysis: guarded, repaired: errors.length - left };
  } catch (e) {
    if (e instanceof ModelError && e.kind === 'invalid_output') return { analysis, repaired: 0 };
    throw e;
  }
}

const checkNote = (checks: AutomatedCheck[]) => {
  const e = checks.filter((c) => c.severity === 'error').length;
  const w = checks.length - e;
  return checks.length ? `Automated checks: ${e} error(s), ${w} warning(s)` : 'Automated checks passed';
};

function abandonedReason(e: unknown): string {
  if (isGuidanceError(e)) return describeGuidanceFailure(e);
  throw e;
}

// ---- steps ---------------------------------------------------------------------------------

const facts: StepDecl<FactsOut> = {
  id: 'facts',
  label: 'Extracting contract facts',
  role: 'analyze',
  prompt: 'Contract Fact Extractor: facts of the bundle as structured JSON, amounts as stated, no analysis.',
  output: FactsOut,
  async run(ctx) {
    const p = extractorPrompt({ contractText: contractText(ctx), userFacts: userFacts(ctx) });
    const { value } = await callJson({
      client: ctx.models.analyze,
      ...p,
      name: 'contract_facts',
      schema: ExtractedFacts,
      jsonSchema: EXTRACTED_FACTS_JSON_SCHEMA,
      structured: true,
      request: { temperature: 0.2, signal: ctx.signal },
    });
    let formatted: string;
    try {
      formatted = formatFacts(value);
    } catch (e) {
      throw new ModelError('invalid_output', (e as Error).message, { providerId: ctx.models.analyze.providerId });
    }
    return { facts: value, formatted_facts: formatted };
  },
};

const queries: StepDecl<QueriesOut> = {
  id: 'queries',
  label: 'Drafting guidance searches',
  role: 'analyze',
  requires: 'guidance',
  prompt: 'Query Drafter: zero to eight issue-driven searches in the standard\'s vocabulary, with no party names, product names, amounts or dates.',
  output: QueriesOut,
  async run(ctx) {
    const f = out<FactsOut>(ctx, 'facts');
    const p = queryDrafterPrompt({ userFacts: userFacts(ctx), formattedFacts: f?.formatted_facts ?? '', contractText: contractText(ctx) });
    let text = '';
    try {
      text = (
        await callJson({
          client: ctx.models.analyze,
          ...p,
          name: 'guidance_queries',
          schema: QueryDraft,
          jsonSchema: QUERY_DRAFT_JSON_SCHEMA,
          structured: true,
          request: { signal: ctx.signal },
        })
      ).text;
    } catch (e) {
      // The flow falls back to default queries when the drafter's output cannot be read.
      if (!(e instanceof ModelError && e.kind === 'invalid_output')) throw e;
    }
    const drafted = splitQueries(text);
    const s = withIndemnitySearch(drafted, `${f?.formatted_facts ?? ''}\n${contractText(ctx)}`);
    if (!drafted.parse_ok) ctx.note('Query drafter output could not be read; default searches used.');
    else ctx.note(drafted.queries.length ? `${drafted.queries.length} search${drafted.queries.length === 1 ? '' : 'es'} drafted` : 'No issue needed a library search');
    if (s.queries.length > drafted.queries.length) ctx.note('One search added for the intellectual property infringement indemnity');
    return { queries: s.queries, issue_list: s.issue_list, parse_ok: s.parse_ok };
  },
};

const search: StepDecl<SearchOut> = {
  id: 'search',
  label: 'Searching the Precedera library',
  role: 'guidance',
  requires: 'guidance',
  prompt: 'search_guidance once per drafted query, in the family the query names (REV unless the issue falls outside revenue guidance), all at once. Only the queries leave the device.',
  output: SearchOut,
  async run(ctx) {
    const q = out<QueriesOut>(ctx, 'queries');
    const items = q?.queries ?? [];
    const started = Date.now();
    const settled = await Promise.allSettled(items.map((item) => ctx.guidance!.search(item.query, item.family ?? GUIDANCE_FAMILY, ctx.signal)));
    const shortlists: GuidanceCandidate[][] = [];
    const failures: (string | null)[] = [];
    let account: string | undefined;
    let library_version: string | undefined;
    let searches = 0;
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        searches++;
        library_version = r.value.libraryVersion ?? library_version;
        shortlists.push(r.value.candidates);
        failures.push(null);
        account = r.value.account ?? account;
      } else {
        shortlists.push([]);
        failures.push(abandonedReason(r.reason));
      }
    }
    const duration_ms = Date.now() - started;
    const failed = failures.filter(Boolean) as string[];
    if (failed.length && failed.length === items.length) {
      ctx.note(failed[0]!);
      return { abandoned: failed[0], shortlists, searches, failures, duration_ms, account, library_version };
    }
    if (failed.length) ctx.note(`${failed.length} of ${items.length} searches failed: ${failed[0]}`);
    return { shortlists, searches, failures, duration_ms, account, library_version };
  },
};

const select: StepDecl<SelectOut> = {
  id: 'select',
  label: 'Selecting library entries',
  role: 'analyze',
  requires: 'guidance',
  prompt: 'Entry Selector: up to twenty IDs from titles and Terms lines, at most five per shortlist; may pick none.',
  output: SelectOut,
  async run(ctx) {
    const q = out<QueriesOut>(ctx, 'queries');
    const s = out<SearchOut>(ctx, 'search');
    const empty = { shortlists_text: '', candidates: [], ids: [], batches: [], selection_source: 'none' };
    if (!s || s.abandoned) return { ...empty, abandoned: s?.abandoned ?? 'Search did not run.' };
    const merged = mergeShortlists(s.shortlists, q?.queries ?? []);
    if (!merged.candidates.length) return { ...empty, shortlists_text: merged.shortlists_text };
    const f = out<FactsOut>(ctx, 'facts');
    const p = entrySelectorPrompt({ formattedFacts: f?.formatted_facts ?? '', shortlistsText: merged.shortlists_text });
    let text = '';
    try {
      text = (
        await callJson({
          client: ctx.models.analyze,
          ...p,
          name: 'entry_selection',
          schema: EntrySelection,
          jsonSchema: ENTRY_SELECTION_JSON_SCHEMA,
          structured: true,
          request: { signal: ctx.signal },
        })
      ).text;
    } catch (e) {
      if (!(e instanceof ModelError && e.kind === 'invalid_output')) throw e;
    }
    const sel = parseSelection(text, merged.candidates);
    return { shortlists_text: merged.shortlists_text, candidates: merged.candidates, ...sel };
  },
};

const fetchEntries: StepDecl<FetchOut> = {
  id: 'fetch',
  label: 'Fetching library entries',
  role: 'guidance',
  requires: 'guidance',
  prompt: 'get_entries with at most five IDs per call. Only entry IDs leave the device.',
  output: FetchOut,
  async run(ctx) {
    const sel = out<SelectOut>(ctx, 'select');
    if (!sel || sel.abandoned) return { abandoned: sel?.abandoned ?? 'Selection did not run.', entries: [], fetch_calls: 0, failed_calls: 0, duration_ms: 0 };
    const started = Date.now();
    const entries: GuidanceEntry[] = [];
    let calls = 0;
    let failed = 0;
    let firstFailure: string | undefined;
    let account: string | undefined;
    for (const batch of sel.batches) {
      if (!batch.length) continue;
      try {
        const res = await ctx.guidance!.getEntries(batch, ctx.signal);
        calls++;
        entries.push(...res.entries);
        account = res.account ?? account;
      } catch (e) {
        failed++;
        firstFailure ??= abandonedReason(e);
      }
    }
    const duration_ms = Date.now() - started;
    if (firstFailure) ctx.note(firstFailure);
    if (firstFailure && !entries.length) return { abandoned: firstFailure, entries, fetch_calls: calls, failed_calls: failed, duration_ms, account };
    return { entries, fetch_calls: calls, failed_calls: failed, duration_ms, account };
  },
};

const assemble: StepDecl<GuidanceOut> = {
  id: 'assemble-guidance',
  label: 'Assembling guidance',
  role: 'code',
  requires: 'guidance',
  prompt: 'Assemble Guidance: dedupe entries, drop metering and account lines, label each with the searches it serves, and record how the lookup went.',
  output: GuidanceOut,
  async run(ctx) {
    const q = out<QueriesOut>(ctx, 'queries');
    const s = out<SearchOut>(ctx, 'search');
    const sel = out<SelectOut>(ctx, 'select');
    const f = out<FetchOut>(ctx, 'fetch');
    const queries = q?.queries ?? [];
    const a = assembleGuidance(f?.entries ?? [], (sel?.candidates ?? []) as ShortlistCandidate[], queries, sel?.ids ?? [], sel?.selection_source ?? 'none');
    const searchFailures = (s?.failures ?? []).filter(Boolean).length;
    const partial = searchFailures > 0 || (f?.failed_calls ?? 0) > 0;
    const firstSearchFailure = (s?.failures ?? []).find((x): x is string => !!x);
    const notice = s?.abandoned ?? f?.abandoned ?? (partial ? (firstSearchFailure ?? 'Some library calls failed; the review used the entries that arrived.') : undefined);
    const status = !queries.length
      ? 'none_needed'
      : a.chunk_count === 0
        ? s?.abandoned || f?.abandoned
          ? 'failed'
          : 'no_results'
        : partial
          ? 'partial'
          : 'used';
    const logs = queries.map((item, i) => ({
      issue: item.issue,
      family: item.family ?? GUIDANCE_FAMILY,
      query: item.query,
      ok: !(s?.failures ?? [])[i],
      candidates: (s?.shortlists[i] ?? []).map((c) => c.id),
      selected: (sel?.ids ?? []).filter((id) => (sel?.candidates ?? []).some((c) => c.id === id && c.query_index === i)),
      ...((s?.failures ?? [])[i] ? { error: (s?.failures ?? [])[i] as string } : {}),
    }));
    return {
      status,
      retrieved_knowledge: status === 'none_needed' ? NO_SEARCHES_NEEDED : a.retrieved_knowledge,
      issue_list: q?.issue_list ?? ISSUE_LIST_NOT_USED,
      coverage_report: a.coverage_report,
      chunk_count: a.chunk_count,
      entry_ids: a.fetched_ids,
      duplicates_removed: a.duplicates_removed,
      searches: s?.searches ?? 0,
      searches_failed: searchFailures,
      fetch_calls: f?.fetch_calls ?? 0,
      duration_ms: (s?.duration_ms ?? 0) + (f?.duration_ms ?? 0),
      queries: logs,
      entries: a.entries,
      library_version: s?.library_version,
      account: f?.account ?? s?.account,
      notice,
    };
  },
};

const analyze: StepDecl<AnalyzeOut> = {
  id: 'analyze',
  label: 'Analyzing the contract',
  role: 'analyze',
  prompt: 'Revenue Analyzer: first-draft ASC 606 review as JSON (schema 2.0); one Schema Fix pass if it fails validation; then code checks.',
  output: AnalyzeOut,
  async run(ctx) {
    const f = out<FactsOut>(ctx, 'facts');
    const g = guidanceFor(ctx);
    const p = analyzerPrompt({
      currentDate: currentDate(ctx),
      contractText: contractText(ctx),
      extractedFactsJson: JSON.stringify(f?.facts ?? {}),
      userFacts: userFacts(ctx),
      retrievedGuidance: g.retrievedGuidance,
    });
    const client = ctx.models.analyze;
    const req = { reasoningEffort: 'medium' as const, maxOutputTokens: 128000, signal: ctx.signal };
    const res = await client.complete({ ...req, ...p, json: { name: 'contract_review', schema: ANALYSIS_JSON_SCHEMA, structured: false } });
    const v = validateJson(res.text, Analysis);
    if (v.ok) {
      const s = settle(v.value);
      ctx.note(checkNote(s.checks));
      return { analysis: s.analysis, repaired: false, checks: s.checks };
    }
    // The flow's Schema Fix pass: one repair call with the validation errors.
    ctx.note('Repairing the analysis format');
    const fix = schemaFixPrompt({ validationErrors: v.errors.join('\n'), failedJson: res.text });
    const res2 = await client.complete({ ...req, ...fix, json: { name: 'contract_review', schema: ANALYSIS_JSON_SCHEMA, structured: false } });
    const v2 = validateJson(res2.text, Analysis);
    if (v2.ok) {
      const s = settle(v2.value);
      ctx.note(checkNote(s.checks));
      return { analysis: s.analysis, repaired: true, checks: s.checks };
    }
    throw new ModelError('invalid_output', `The analysis did not match the required format after one repair: ${v2.errors.slice(0, 3).join('; ')}`, {
      providerId: client.providerId,
      detail: v2.errors.join('\n'),
    });
  },
};

const review: StepDecl<z.infer<typeof ReviewOut>> = {
  id: 'review',
  label: 'Reviewing the draft',
  role: 'review',
  prompt: 'Reviewer: may first ask for up to two further library searches on questions the retrieved entries do not address; then an independent determination of the accounting, compared with the draft and the automated checks; findings only.',
  output: ReviewOut,
  async run(ctx) {
    const f = out<FactsOut>(ctx, 'facts');
    const a = out<AnalyzeOut>(ctx, 'analyze');
    const g = guidanceFor(ctx);
    const base = ctx.outputs['assemble-guidance'] as GuidanceOut | undefined;
    const pulled = await reviewerPull(ctx, f?.formatted_facts ?? '', JSON.stringify(a?.analysis ?? {}));
    const p = reviewerPrompt({
      retrievedGuidance: base && pulled ? withPulled(base, pulled) : g.retrievedGuidance,
      issueList: g.issueList,
      userFacts: userFacts(ctx),
      formattedFacts: f?.formatted_facts ?? '',
      contractText: contractText(ctx),
      automatedChecks: formatChecks(a?.checks ?? [], NO_CHECK_ISSUES),
      draftJson: JSON.stringify(a?.analysis ?? {}),
    });
    let outcome = parseReview('');
    for (let attempt = 1; attempt <= 2; attempt++) {
      const res = await ctx.models.review.complete({
        ...p,
        temperature: 0,
        reasoningEffort: 'high',
        // High effort spends more reasoning tokens, which count against this limit on OpenAI routes.
        maxOutputTokens: 64000,
        signal: ctx.signal,
        json: { name: 'review_findings', schema: REVIEW_JSON_SCHEMA, structured: true },
      });
      outcome = parseReview(res.text);
      if (outcome.parse_ok) break;
    }
    if (!outcome.parse_ok) ctx.note('The reviewer\'s answer could not be read; the draft continues unreviewed.');
    else ctx.note(outcome.findings.length ? `${outcome.findings.length} finding(s)` : 'No findings');
    return pulled ? { ...outcome, pulled } : outcome;
  },
};

const revise: StepDecl<ReviseOut> = {
  id: 'revise',
  label: 'Applying review corrections',
  role: 'analyze',
  prompt: 'Reviser: applies the reviewer\'s supported corrections and returns the complete corrected JSON.',
  output: ReviseOut,
  async run(ctx) {
    const a = out<AnalyzeOut>(ctx, 'analyze') as AnalyzeOut;
    const r = out<z.infer<typeof ReviewOut>>(ctx, 'review');
    if (!r || !r.findings.length) {
      const fixed = await repairCheckErrors(ctx, a.analysis);
      return { analysis: fixed.analysis, revised: false, note: fixed.repaired ? `No review corrections to apply. Automated checks: ${fixed.repaired} contradiction(s) corrected.` : 'No corrections to apply.', responses: [] };
    }
    const f = out<FactsOut>(ctx, 'facts');
    const g = guidanceFor(ctx);
    const vars = {
      currentDate: currentDate(ctx),
      retrievedGuidance: g.retrievedGuidance,
      userFacts: userFacts(ctx),
      formattedFacts: f?.formatted_facts ?? '',
      contractText: contractText(ctx),
      corrections: r.corrections,
      draftJson: JSON.stringify(a.analysis),
    };
    // The Reviser returns only the sections it changed; the rest stay as drafted. If two answers in
    // that form do not produce a valid analysis, it is asked once for the whole analysis instead.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const full = attempt === 3;
      const res = await ctx.models.analyze.complete({
        ...reviserPrompt({ ...vars, full }),
        reasoningEffort: 'medium',
        maxOutputTokens: 128000,
        signal: ctx.signal,
        json: { name: 'contract_review_revision', schema: full ? REVISED_ANALYSIS_JSON_SCHEMA : REVISED_SECTIONS_JSON_SCHEMA, structured: false },
      });
      const v = full ? validateJson(res.text, RevisedAnalysis) : mergeSections(a.analysis, res.text);
      if (v.ok) {
        const { review_responses: responses, ...revisedAnalysis } = v.value;
        if (full) ctx.note('The revision was returned in full after two answers by section did not validate');
        else {
          const sections = (v as { sections?: string[] }).sections ?? [];
          ctx.note(sections.length ? `Sections revised: ${sections.join(', ')}` : 'The revision changed no section');
        }
        // The reviewer numbers critical findings first, then minor ones; the guard reads them in that order.
        const ordered = [...r.findings.filter((x) => x.severity === 'critical'), ...r.findings.filter((x) => x.severity !== 'critical')];
        const guarded = guardRevision(a.analysis, revisedAnalysis as Analysis, ordered, responses);
        const notApplied = responses.filter((x) => x.response !== 'Applied').length;
        ctx.note(notApplied ? `Corrections applied; ${notApplied} finding(s) not fully applied` : 'Corrections applied');
        if (guarded.restored.length) ctx.note(`Kept from the draft: ${guarded.restored.join('; ')}`);
        const fixed = await repairCheckErrors(ctx, guarded.analysis);
        const notes = ['Corrections applied.', guarded.restored.length ? `Revision guard: ${guarded.restored.join('; ')}.` : '', fixed.repaired ? `Automated checks: ${fixed.repaired} contradiction(s) corrected.` : ''];
        return { analysis: fixed.analysis, revised: true, note: notes.filter(Boolean).join(' '), responses };
      }
    }
    // A revision that does not validate falls back to the reviewed draft.
    ctx.note('The revision failed validation; the reviewed draft was kept.');
    return { analysis: a.analysis, revised: false, note: 'Revision failed validation; the draft was kept unrevised.', responses: [] };
  },
};

/** The draft with the sections the Reviser returned put in place of its own, validated as a whole analysis. */
export function mergeSections(
  draft: Analysis,
  text: string,
): { ok: true; value: z.infer<typeof RevisedAnalysis>; sections: string[] } | { ok: false; errors: string[] } {
  const parsed = validateJson(text, RevisedSections);
  if (!parsed.ok) return parsed;
  const sections = REVISABLE_SECTIONS.filter((k) => parsed.value[k] !== undefined && JSON.stringify(parsed.value[k]) !== JSON.stringify(draft[k]));
  const merged: Record<string, unknown> = { ...draft, review_responses: parsed.value.review_responses };
  for (const k of sections) merged[k] = parsed.value[k];
  const whole = RevisedAnalysis.safeParse(merged);
  if (!whole.success) return { ok: false, errors: whole.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  return { ok: true, value: whole.data, sections: [...sections] };
}

/** Values the Summary Writer must use as given, starting with the scope status that decides which apply. */
export function computedForSummary(final: Analysis, tp: number | null): string {
  const scopeStatus =
    final.scope.conclusion === 'Outside ASC 606' ? 'entirely_outside_asc_606' : final.scope.conclusion === 'Partly within ASC 606' ? 'partly_within_asc_606' : 'within_asc_606';
  const lines = [`Scope status: ${scopeStatus}`];
  if (scopeStatus === 'entirely_outside_asc_606') {
    lines.push('Transaction price and performance obligations: not applicable (the arrangement is outside ASC 606)');
    lines.push(`Guidance named instead: ${final.scope.other_guidance.map((g) => `${g.component}: ${g.guidance}`).join('; ') || 'see scope.basis'}`);
  } else {
    const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
    lines.push(`Transaction price status: ${final.transaction_price.status}`);
    if (tp !== null && splitPending(final)) {
      lines.push(`Arrangement consideration (sum of the components included), covering ASC 606 and the components under other guidance: ${money(tp)}`);
      lines.push('ASC 606 transaction price: not yet separated from that amount; say so, and do not present the arrangement figure as the ASC 606 transaction price or as allocated to any performance obligation');
    } else if (tp !== null) {
      lines.push(`Transaction price (sum of the components included): ${money(tp)}`);
    } else {
      const sub = quantifiedSubtotal(final);
      lines.push('Transaction price: no total can be stated; do not state one');
      if (sub !== 0) lines.push(`Components quantified so far (a subtotal, not the transaction price): ${money(sub)}`);
    }
    const counted = countedObligations(final);
    const provisional = counted.filter((p) => p.classification === 'Provisional').length;
    const reference = final.performance_obligations.length - counted.length;
    lines.push(`Performance obligation${counted.some((p) => p.occurrences !== 1) ? ' types (rows)' : 's'}: ${counted.length}${provisional ? ` (${provisional} provisional)` : ''}`);
    if (reference) lines.push(`Rows shown for reference only, not performance obligations of this contract (alternative scenarios, future contracts, pending assessment): ${reference}`);
    const allocated = allocatedAmounts(final);
    if (allocated && counted.length > 1) {
      lines.push(
        `${allocationIsProvisional(final) ? 'Provisional allocation (on contract prices not yet validated as SSPs)' : 'Allocation'}: ${counted
          .map((p) => {
            const amount = allocated.get(p.po_number) ?? 0;
            return p.occurrences !== null && p.occurrences > 1 ? `PO ${p.po_number} ${money(amount)} (${p.occurrences} occurrences, ${money(Math.round(amount / p.occurrences))} each)` : `PO ${p.po_number} ${money(amount)}`;
          })
          .join('; ')}`,
      );
    }
    const tiers = OPEN_ITEM_PRIORITIES.map((t) => `${final.open_items.filter((o) => o.priority === t).length} ${t}`).join(', ');
    lines.push(`Open items: ${tiers}`);
    const repeated = counted.filter((p) => p.occurrences !== 1);
    if (repeated.length) {
      lines.push(
        `Rows that are a type of obligation delivered repeatedly, each delivery its own performance obligation (describe the rows as obligation types, not as that many obligations): ${repeated
          .map((p) => `PO ${p.po_number} ${p.occurrences === null ? 'count not yet established' : `× ${p.occurrences}`}${p.occurrence_note ? ` (${p.occurrence_note})` : ''}`)
          .join('; ')}`,
      );
    }
    const perPeriod = counted.filter((p) => p.priced_periods !== 1);
    if (perPeriod.length) {
      lines.push(
        `Services priced per period (each is one obligation; the number of periods is a pricing quantity, not a count of obligations): ${perPeriod
          .map((p) => `PO ${p.po_number} ${p.priced_periods === null ? 'priced periods not yet established' : `${p.priced_periods} priced periods`}${p.occurrence_note ? ` (${p.occurrence_note})` : ''}`)
          .join('; ')}`,
      );
    }
    lines.push(`Allocation approach: ${final.transaction_price.allocation.approach}`);
  }
  return lines.join('\n');
}

const summary: StepDecl<z.infer<typeof SummaryOut>> = {
  id: 'summary',
  label: 'Writing the executive summary',
  role: 'analyze',
  prompt: 'Summary Writer: one paragraph (about 150–250 words) from the final JSON and computed values only.',
  output: SummaryOut,
  async run(ctx) {
    const r = out<ReviseOut>(ctx, 'revise') as ReviseOut;
    const final = normalizeAnalysis(r.analysis).analysis;
    const tp = transactionPriceTotal(final);
    const computed = computedForSummary(final, tp);
    const p = summaryWriterPrompt({ computed, finalJson: JSON.stringify(final) });
    for (let attempt = 1; attempt <= 2; attempt++) {
      const res = await ctx.models.analyze.complete({ ...p, signal: ctx.signal });
      const text = res.text.trim();
      if (text) return { executive_summary: text };
    }
    throw new ModelError('invalid_output', 'The executive summary came back empty after one retry.', { providerId: ctx.models.analyze.providerId });
  },
};

const verify: StepDecl<z.infer<typeof VerifyOut>> = {
  id: 'verify',
  label: 'Verifying source quotes',
  role: 'code',
  prompt: 'Code checks each evidence quote word for word in the named document (whitespace, quotation marks, dashes, case and line-break hyphens normalized; no fuzzy matching), and re-runs the consistency checks on the final analysis.',
  output: VerifyOut,
  async run(ctx) {
    const r = out<ReviseOut>(ctx, 'revise') as ReviseOut;
    const settled = settle(r.analysis);
    const { checks, normalized } = settled;
    // An entry ID the review did not retrieve cannot be a reference.
    const fetched = new Set([...(out<GuidanceOut>(ctx, 'assemble-guidance')?.entry_ids ?? []), ...(out<z.infer<typeof ReviewOut>>(ctx, 'review')?.pulled?.entry_ids ?? [])]);
    const analysis = { ...settled.analysis, library_references: settled.analysis.library_references.filter((x) => fetched.has(x.entry_id.trim())) };
    const quotes = checkQuotes(ctx.inputs.documents, analysis.evidence_quotes);
    const found = quotes.filter((c) => c.status === 'verified').length;
    ctx.note(`${found} of ${quotes.length} quotes found word for word; ${checkNote(checks).toLowerCase()}`);
    return { analysis, quote_checks: quotes, checks, normalized };
  },
};

export const CONTRACT_REVIEW_STEPS = [facts, queries, search, select, fetchEntries, assemble, analyze, review, revise, summary, verify] as StepDecl[];
export type VerifyOut = z.infer<typeof VerifyOut>;
export type { ReviseOut, FactsOut };
