// Saved runs from before December 2026 hold a version 1.0 analysis. These functions bring them to
// version 2.0 on load so the results screen and the workbook can show them. Fields that version
// 1.0 did not assess say so; nothing is presented as assessed that was not.

import type { Analysis, ContractReviewResult, GuidanceSummary, OpenItemPriority, PoClassification, TpStatus } from './schemas';

type Loose = Record<string, unknown>;
const NOT_ASSESSED = 'Not assessed: this review was run before the app assessed scope.';

function progressFrom(pattern: string, measure: string): Analysis['performance_obligations'][number]['progress_method'] {
  if (pattern !== 'Over time') return 'Not applicable';
  if (/ratab|straight[- ]line|time[- ]elapsed|evenly|daily|monthly over/i.test(measure)) return 'Time elapsed';
  if (/output|units? delivered|milestone|surveys? of/i.test(measure)) return 'Output';
  return 'Input';
}

const TERM_NOT_ASSESSED = 'Not assessed: this review was run before the app recorded the enforceable term.';

const OLD_PRIORITIES: Record<string, OpenItemPriority> = { High: 'Material judgment', Medium: 'Confirmation', Low: 'Administrative' };

/**
 * A classification for a PO row saved before rows were classified. The row's own name is the best
 * evidence a saved run holds ("Scenario only: ...", "Candidate ..."); otherwise its status decides.
 */
function classificationFrom(po: Loose): PoClassification {
  const name = String(po.name ?? '');
  if (/\bscenario\b/i.test(name)) return 'Alternative scenario';
  return po.status === 'Supported' ? 'Identified' : 'Provisional';
}

/**
 * A transaction price status for a run saved before the status existed. Those runs recorded
 * unknown amounts as 0 and sometimes listed unit prices as components, so the total they sum to
 * can be meaningless; the model's own total note says so when it is.
 */
function tpStatusFrom(tp: { components: Loose[]; total_note?: unknown }): TpStatus {
  const included = tp.components.filter((c) => c.included_in_total);
  const sum = included.reduce((n, c) => n + (typeof c.amount === 'number' ? c.amount : 0), 0);
  const note = String(tp.total_note ?? '');
  const noTotal = /\bno\b[^.]{0,40}\b(total|transaction price|aggregate|amount)\b[^.]{0,40}\b(determin|calcul|support|stated|reliabl)|\bno (determinable|calculable|reliable|numerical|quantifiable)\b|\bnot (a )?(calculable|determinable)|cannot be (determined|calculated|stated)/i.test(note);
  const unit = /per[- ](unit|pack|seat|user|hour)|unit (price|rate|pricing)|rate per/i.test(`${note} ${included.map((c) => String(c.component ?? '')).join(' ')}`);
  if (noTotal) return unit && sum > 0 ? 'Unit pricing only' : 'Insufficient information';
  if (sum === 0) return 'Insufficient information';
  if (tp.components.some((c) => c.status === 'Unresolved')) return 'Partially quantified';
  return included.some((c) => c.type === 'variable') ? 'Estimated' : 'Determined';
}

/** Fields added in December 2026 within version 2.0: defaults for runs saved before them. */
function addLaterFields(a: Loose): void {
  const price = a.transaction_price as Loose | undefined;
  if (price) price.contract_consideration ??= [];
  for (const po of (a.performance_obligations ?? []) as Loose[]) {
    po.classification ??= classificationFrom(po);
    // null is a value here (repeated deliveries, count not established); only a run saved before the field gets the default.
    if (po.occurrences === undefined) po.occurrences = 1;
    po.occurrence_note ??= '';
    // null is a value here too (periods not established); a run saved before the field priced every row once.
    if (po.priced_periods === undefined) po.priced_periods = 1;
    po.ssp_package ??= null;
    po.contract_unit ??= '';
    // Two values some December 2026 test builds wrote, since withdrawn: every promise is counted and every PO has a pattern.
    if (po.classification === 'Pending assessment') po.classification = 'Provisional';
    if (po.pattern === 'Unresolved') {
      const t = (po.over_time_test ?? {}) as Record<string, { conclusion?: string }>;
      const met = t.a_simultaneous?.conclusion === 'Yes' || t.b_asset_controlled?.conclusion === 'Yes' || t.c_no_alt_use_and_right_to_payment?.conclusion === 'Yes / Yes';
      po.pattern = met ? 'Over time' : 'Point in time';
      if (met && po.progress_method === 'Not applicable') po.progress_method = progressFrom('Over time', String(po.measure_of_progress ?? ''));
      if (!met) po.progress_method = 'Not applicable';
    }
  }
  const tp = a.transaction_price as { components: Loose[]; total_note?: unknown; status?: unknown } | undefined;
  if (tp && tp.status === undefined) {
    tp.status = tpStatusFrom(tp);
    // Before the status existed the prompt asked for amount 0 on items left out of the total.
    for (const c of tp.components) if (!c.included_in_total && c.amount === 0) c.amount = null;
    // Those runs sometimes entered a unit price as an included amount; show it as a rate.
    if (tp.status === 'Unit pricing only') {
      for (const c of tp.components) {
        if (c.included_in_total && typeof c.amount === 'number' && c.amount !== 0) {
          c.rate = `$${c.amount.toLocaleString('en-US')} (unit price or rate as recorded)`;
          c.amount = null;
        }
      }
    }
  }
  for (const c of tp?.components ?? []) c.rate ??= null;
  if (tp && (tp as Loose).asc606_share_established === undefined) {
    // Saved before the flag existed. A mixed-scope run cannot be shown to have separated the ASC 606 share, so the reviewer is asked for it.
    const scope = (a.scope ?? {}) as { conclusion?: string; other_guidance?: Loose[] };
    const otherUnit = (scope.other_guidance ?? []).some((g) => /\b(842|808|815|310|860|944|470|480)\b|\blease\b|collaborat|derivative|financial instrument/i.test(String(g.guidance ?? '')));
    (tp as Loose).asc606_share_established = !(tp.status === 'Pending allocation' || (scope.conclusion === 'Partly within ASC 606' && otherUnit));
  }
  for (const o of (a.open_items ?? []) as Loose[]) {
    const old = OLD_PRIORITIES[String(o.priority)];
    if (old) o.priority = old;
    o.alternative_outcome ??= '';
    o.missing_document ??= '';
  }
  a.library_references ??= [];
}

export function upgradeAnalysis(raw: unknown): Analysis {
  const a = structuredClone(raw) as Loose;
  const contract = (a.contract ?? {}) as Loose;
  contract.vendor ??= '';
  contract.enforceable_term ??= TERM_NOT_ASSESSED;
  a.contract = contract;
  if (a.schema_version === '2.0') {
    addLaterFields(a);
    return a as unknown as Analysis;
  }
  a.scope = {
    conclusion: 'Within ASC 606',
    status: 'Unresolved',
    customer_basis: NOT_ASSESSED,
    basis: NOT_ASSESSED,
    other_guidance: [],
    assumption_ref: null,
  };
  const step1 = a.step1 as { criteria: Loose[]; combination: Loose; modification: Loose };
  for (const c of step1.criteria) {
    c.status ??= c.conclusion === 'Unclear' ? 'Unresolved' : c.assumption_ref ? 'Conditional' : 'Supported';
  }
  step1.combination.status ??= step1.combination.conclusion === 'n/a' ? 'Not applicable' : 'Supported';
  step1.modification.status ??= 'Supported';
  for (const p of a.promises as Loose[]) p.not_in_po_reason ??= null;
  const pos = a.performance_obligations as Loose[];
  for (const po of pos) {
    if (po.is_material_right) po.pattern = 'Material right';
    po.progress_method ??= progressFrom(String(po.pattern), String(po.measure_of_progress ?? ''));
    po.status ??= (po.assumption_refs as unknown[] | undefined)?.length ? 'Conditional' : 'Supported';
  }
  const tp = a.transaction_price as { components: Loose[]; allocation?: Loose; contract_consideration?: unknown };
  tp.contract_consideration ??= [];
  for (const c of tp.components) {
    c.constraint ??= c.type === 'variable' ? (c.included_in_total ? 'Not constrained' : 'Fully constrained') : 'n/a';
    c.status ??= c.assumption_ref ? 'Conditional' : 'Supported';
  }
  if (!tp.allocation) {
    const ssps = pos.map((p) => p.ssp_source);
    const approach =
      pos.length <= 1
        ? 'Not required: one performance obligation'
        : ssps.every((x) => x === 'user_supplied')
          ? 'Relative standalone selling price'
          : ssps.every((x) => x)
            ? 'Provisional: stated prices not validated'
            : 'Pending: standalone selling prices needed';
    tp.allocation = { approach, basis: 'Derived from the SSPs in a review run before the app recorded an allocation approach.' };
  }
  const other = a.other as Loose;
  const pa = other.principal_agent as Loose;
  pa.status ??= 'Supported';
  const mr = other.material_right as Loose;
  mr.status ??= mr.assumption_ref ? 'Conditional' : 'Supported';
  other.financing ??= { conclusion: 'Not separately recorded', status: 'Unresolved', basis: 'This review was run before the app recorded a separate financing conclusion; see the transaction price basis.' };
  a.schema_version = '2.0';
  addLaterFields(a);
  return a as unknown as Analysis;
}

function guidanceStatus(g: GuidanceSummary): NonNullable<GuidanceSummary['status']> {
  if (g.status) return g.status;
  if (g.used) return 'used';
  if (!g.searches && !g.fetch_calls && !g.coverage_report) return 'off';
  return g.notice ? 'failed' : 'no_results';
}

export function upgradeResult(raw: unknown): ContractReviewResult {
  const r = structuredClone(raw) as ContractReviewResult & { schema_version: string };
  r.analysis = upgradeAnalysis(r.analysis);
  if (r.schema_version === '2.0' && r.guidance.status) return r;
  r.guidance = { ...r.guidance, status: guidanceStatus(r.guidance) };
  r.schema_version = '2.0';
  return r;
}
