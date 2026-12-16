// Deterministic checks on an analysis: structure and arithmetic the model can get wrong but code
// can verify. They do not judge accounting; the Reviewer does. Errors are mechanical
// contradictions; warnings are combinations that are usually wrong and deserve a look.
// Results go to the Reviewer with the draft, and whatever still fails on the final analysis is
// shown with the result and in the workbook.

import { COUNTED_PO_CLASSIFICATIONS, TP_STATUSES_WITH_TOTAL, type Analysis, type AutomatedCheck, type PerformanceObligation } from './schemas';

/** A reason for leaving a promise out of every PO that points to guidance other than ASC 606 or its warranty paragraphs. */
const OTHER_TOPIC = /\b(ASC\s*)?(842|808|815|310|860|944|470|480)\b|\blease\b|collaborat|derivative|financial instrument/i;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function isoDate(v: string | null): Date | 'invalid' | null {
  if (v === null || v === '') return null;
  const m = ISO.exec(v.trim());
  if (!m) return 'invalid';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? d : 'invalid';
}

function duplicates<T>(items: T[]): T[] {
  const seen = new Set<T>();
  const dup = new Set<T>();
  for (const x of items) (seen.has(x) ? dup : seen).add(x);
  return [...dup];
}

/** Sum of the included components that have an amount, to the cent. A subtotal unless the price has a total. */
export function quantifiedSubtotal(a: Analysis): number {
  const cents = a.transaction_price.components.filter((c) => c.included_in_total).reduce((n, c) => n + Math.round((c.amount ?? 0) * 100), 0);
  return cents / 100;
}

/** Whether a transaction price figure is shown: the status carries one and an included component has an amount. */
export function hasTransactionPriceTotal(a: Analysis): boolean {
  return TP_STATUSES_WITH_TOTAL.includes(a.transaction_price.status) && a.transaction_price.components.some((c) => c.included_in_total && c.amount !== null);
}

/** The transaction price, or null when its status says there is no total to state. */
export function transactionPriceTotal(a: Analysis): number | null {
  return hasTransactionPriceTotal(a) ? quantifiedSubtotal(a) : null;
}

/**
 * The allocation the workbook's formulas produce, by PO number: one counted PO takes the whole
 * price; several share it in proportion to their SSPs, in whole dollars, with the rounding
 * residual going to the PO with the largest SSP (the first, on a tie). Null when there is no price
 * figure, the approach is an allocation exception, or a counted PO has no usable SSP.
 */
/**
 * The contracts the counted obligations are allocated within, in order of first appearance, when
 * there is more than one (a framework agreement and the orders under it). Empty for one contract.
 * An obligation that names none while others do is grouped under "Other obligations".
 */
export const OTHER_UNIT = 'Other obligations';
export function unitOf(po: PerformanceObligation): string {
  return po.contract_unit.trim() || OTHER_UNIT;
}
export function contractUnits(a: Analysis): string[] {
  const counted = countedObligations(a);
  if (new Set(counted.map((p) => p.contract_unit.trim()).filter(Boolean)).size < 2) return [];
  return [...new Set(counted.map(unitOf))];
}

/**
 * Shares an amount among weights to the cent, as the workbook's formulas do: each share is rounded
 * down to the cent and the cents left over go one each to the shares that lost the largest fraction
 * (the earlier one on a tie). A weight of 0 takes no part; when only one weight takes part it
 * receives the whole amount, whether or not it is known. Null when two or more take part and one of
 * them is unknown, when a weight is negative, or when the known weights sum to nothing.
 */
export function allocateCents(amount: number, weights: (number | null)[]): number[] | null {
  if (weights.some((w) => w !== null && w < 0)) return null;
  const taking = weights.map((w, i) => (w === 0 ? -1 : i)).filter((i) => i >= 0);
  if (taking.length === 1) return weights.map((_, i) => (i === taking[0] ? Math.round(amount * 100) / 100 : 0));
  if (!taking.length || weights.some((w) => w === null)) return null;
  const w = weights as number[];
  const sum = w.reduce((n, x) => n + x, 0);
  if (sum <= 0) return null;
  const raw = w.map((x) => (amount * x) / sum);
  const floor = raw.map((x) => Math.floor(x * 100 + 1e-9) / 100);
  const fraction = raw.map((x, i) => Math.round((x - (floor[i] as number)) * 100 * 1e6) / 1e6);
  let cents = Math.round((amount - floor.reduce((n, x) => n + x, 0)) * 100);
  const order = fraction.map((x, i) => [x, i] as const).sort((p, q) => q[0] - p[0] || p[1] - q[1]);
  const out = [...floor];
  for (const [, i] of order) {
    if (cents <= 0) break;
    out[i] = Math.round(((out[i] as number) + 0.01) * 100) / 100;
    cents--;
  }
  return out.map((x) => Math.round(x * 100) / 100);
}

/**
 * True when a counted row's number of deliveries, or the number of periods its per-period price covers, is left for
 * the reviewer, so the schedule allocates an order the reviewer enters.
 */
export function countsOpen(a: Analysis): boolean {
  return countedObligations(a).some((p) => p.occurrences === null || p.priced_periods === null);
}

/**
 * What a row's SSP is multiplied by: the obligations it stands for times the periods each is priced for. The two are
 * kept apart because one service priced for two years is one obligation with a two-period price. Null while either is open.
 */
export function pricedUnits(po: PerformanceObligation): number | null {
  return po.occurrences === null || po.priced_periods === null ? null : po.occurrences * po.priced_periods;
}

export function allocatedAmounts(a: Analysis): Map<number, number> | null {
  const tp = allocableAmount(a);
  const counted = countedObligations(a);
  // Several contracts on one schedule, or an order whose counts the reviewer enters: the consideration
  // is the reviewer's input, so nothing is allocated yet. The app shows what the workbook shows.
  if (contractUnits(a).length || countsOpen(a)) return null;
  if (tp === null || !counted.length || a.transaction_price.allocation.approach === 'Allocation exception') return null;
  const shares = allocateCents(tp, counted.map((p) => (p.ssp === null ? null : p.ssp * (pricedUnits(p) as number))));
  return shares && new Map(counted.map((p, i) => [p.po_number, shares[i] as number]));
}

/** Whether the allocation rests on contract prices that are not validated SSPs. */
export function allocationIsProvisional(a: Analysis): boolean {
  const counted = countedObligations(a);
  return counted.length > 1 && counted.some((p) => p.ssp_source === 'contract_stated' || p.ssp_source === 'contract_derived');
}

/**
 * The amount the PO schedule allocates: the transaction price, except while its status is Pending
 * allocation. Then the figure is the whole arrangement's consideration, the ASC 606 share is not
 * yet separated, and nothing can be allocated until the reviewer enters that share.
 */
export function allocableAmount(a: Analysis): number | null {
  return splitPending(a) ? null : transactionPriceTotal(a);
}

/** True while the figure shown is the whole arrangement's consideration and its ASC 606 share is not separated. */
export function splitPending(a: Analysis): boolean {
  return !a.transaction_price.asc606_share_established || a.transaction_price.status === 'Pending allocation';
}

/** The rows that are performance obligations of this contract: Identified and Provisional. */
export function countedObligations(a: Analysis): PerformanceObligation[] {
  return a.performance_obligations.filter((p) => COUNTED_PO_CLASSIFICATIONS.includes(p.classification));
}

/**
 * Guidance that takes no consideration out of the ASC 606 allocation: guarantee disclosures and loss
 * contingencies (ASC 460 and 450), such as a standard indemnity. Naming it does not make the
 * arrangement partly outside ASC 606.
 */
const NOTED_ONLY = /\b(460|450)\b/;
export function notedOnly(g: { guidance: string }): boolean {
  return NOTED_ONLY.test(g.guidance) && !OTHER_TOPIC.test(g.guidance);
}
/** Other guidance that is named for the record and says itself that it takes nothing out of the ASC 606 price. */
function takesNothingOut(g: { guidance: string; separation: string }): boolean {
  return notedOnly(g) || /^\s*(no|none)\b/i.test(g.separation);
}

/** The consideration the documents state for one contract of a bundle allocated contract by contract, or null. */
export function statedConsideration(a: Analysis, unit: string): number | null {
  const hit = a.transaction_price.contract_consideration.find((c) => c.contract_unit.trim() === unit);
  return hit && hit.amount !== null && hit.amount > 0 ? hit.amount : null;
}

export function checkAnalysis(a: Analysis): AutomatedCheck[] {
  const out: AutomatedCheck[] = [];
  const err = (code: string, location: string, message: string) => out.push({ severity: 'error', code, location, message });
  const warn = (code: string, location: string, message: string) => out.push({ severity: 'warning', code, location, message });

  const pos = a.performance_obligations;
  const promiseRefs = a.promises.map((p) => p.ref);
  const poNumbers = pos.map((p) => p.po_number);
  const assumptionRefs = new Set(a.assumptions.map((x) => x.ref));
  const openItemRefs = new Set(a.open_items.map((x) => x.ref));

  // Unique identifiers.
  for (const d of duplicates(promiseRefs)) err('duplicate_ref', 'promises', `Promise ref ${d} is used more than once.`);
  for (const d of duplicates(poNumbers)) err('duplicate_ref', 'performance_obligations', `PO number ${d} is used more than once.`);
  for (const d of duplicates(a.assumptions.map((x) => x.ref))) err('duplicate_ref', 'assumptions', `Assumption ref ${d} is used more than once.`);
  for (const d of duplicates(a.open_items.map((x) => x.ref))) err('duplicate_ref', 'open_items', `Open item ref ${d} is used more than once.`);
  for (const d of duplicates(a.step1.criteria.map((c) => c.id))) err('duplicate_ref', 'step1.criteria', `Step 1 criterion (${d}) appears more than once.`);

  // Promise-to-PO mapping, both directions.
  a.promises.forEach((p, i) => {
    const loc = `promises[${i}]`;
    if (p.po_ref === null) {
      if (!p.not_in_po_reason?.trim()) err('unexplained_exclusion', loc, `Promise ${p.ref} is in no performance obligation and gives no reason.`);
      // A warranty or an activity that transfers nothing is rightly outside every PO in an in-scope contract;
      // only a reason that names another Topic contradicts a "wholly within ASC 606" scope conclusion.
      // So is an item the reason itself treats as an input to something else, with the other Topic named only as the alternative.
      // And where the price is established as wholly ASC 606, naming another Topic takes nothing out of it: the reason is documentation.
      else if (a.scope.conclusion === 'Within ASC 606' && !a.transaction_price.asc606_share_established && OTHER_TOPIC.test(p.not_in_po_reason) && !/warrant|assurance|\binput to\b|\bno\b[^.]{0,40}carved out/i.test(p.not_in_po_reason)) {
        warn('exclusion_in_scope', loc, `Promise ${p.ref} is left out of the performance obligations as falling under other guidance, but scope concludes the whole arrangement is within ASC 606.`);
      }
      return;
    }
    const po = pos.find((x) => x.po_number === p.po_ref);
    if (!po) err('broken_ref', `${loc}.po_ref`, `Promise ${p.ref} points to PO ${p.po_ref}, which does not exist.`);
    else if (!po.promise_refs.includes(p.ref)) err('mapping', `${loc}.po_ref`, `Promise ${p.ref} names PO ${p.po_ref}, but that PO does not list it.`);
  });
  pos.forEach((po, i) => {
    for (const r of po.promise_refs) {
      const p = a.promises.find((x) => x.ref === r);
      if (!p) err('broken_ref', `performance_obligations[${i}].promise_refs`, `PO ${po.po_number} lists promise ${r}, which does not exist.`);
      else if (p.po_ref !== po.po_number) err('mapping', `performance_obligations[${i}].promise_refs`, `PO ${po.po_number} lists promise ${r}, which names PO ${p.po_ref ?? 'none'}.`);
    }
    if (!po.promise_refs.length) err('empty_po', `performance_obligations[${i}]`, `PO ${po.po_number} lists no promises.`);
  });

  // References to assumptions and open items.
  const needAssumption = (r: string | null | undefined, location: string) => {
    if (r && !assumptionRefs.has(r)) err('broken_ref', location, `Assumption ${r} is referenced but not listed.`);
  };
  needAssumption(a.scope.assumption_ref, 'scope.assumption_ref');
  a.step1.criteria.forEach((c, i) => needAssumption(c.assumption_ref, `step1.criteria[${i}].assumption_ref`));
  a.transaction_price.components.forEach((c, i) => needAssumption(c.assumption_ref, `transaction_price.components[${i}].assumption_ref`));
  pos.forEach((po, i) => po.assumption_refs.forEach((r) => needAssumption(r, `performance_obligations[${i}].assumption_refs`)));
  needAssumption(a.other.material_right.assumption_ref, 'other.material_right.assumption_ref');
  const oi = a.other.contract_costs_340_40.open_item_ref;
  if (oi && !openItemRefs.has(oi)) err('broken_ref', 'other.contract_costs_340_40.open_item_ref', `Open item ${oi} is referenced but not listed.`);

  // Conditional conclusions should point to what they depend on.
  a.step1.criteria.forEach((c, i) => {
    if (c.status === 'Conditional' && !c.assumption_ref) warn('conditional_without_assumption', `step1.criteria[${i}]`, `Criterion (${c.id}) is Conditional but references no assumption.`);
  });
  pos.forEach((po, i) => {
    if (po.status === 'Conditional' && !po.assumption_refs.length) warn('conditional_without_assumption', `performance_obligations[${i}]`, `PO ${po.po_number} is Conditional but references no assumption.`);
  });

  // Scope.
  const scope = a.scope;
  if (scope.conclusion === 'Outside ASC 606') {
    if (pos.length) err('scope', 'performance_obligations', 'The arrangement is concluded to be outside ASC 606 but has ASC 606 performance obligations.');
    if (a.transaction_price.components.some((c) => c.included_in_total)) err('scope', 'transaction_price', 'The arrangement is concluded to be outside ASC 606 but has an ASC 606 transaction price.');
  } else if (!pos.length) {
    err('scope', 'performance_obligations', 'The arrangement is at least partly within ASC 606 but has no performance obligations.');
  }
  if (scope.conclusion === 'Partly within ASC 606' && !scope.other_guidance.length) err('scope', 'scope.other_guidance', 'The arrangement is partly within ASC 606 but no component outside it is named.');
  // Other guidance named beside a Within conclusion is documentation when the price is established as wholly ASC 606;
  // it contradicts the conclusion only when the ASC 606 share is not established.
  if (scope.conclusion === 'Within ASC 606' && !a.transaction_price.asc606_share_established && scope.other_guidance.some((g) => !takesNothingOut(g))) warn('scope', 'scope.other_guidance', 'Components are listed under other guidance although the whole arrangement is concluded to be within ASC 606.');

  // Pattern, progress method and over-time criteria.
  pos.forEach((po, i) => {
    const loc = `performance_obligations[${i}]`;
    const isMr = po.pattern === 'Material right';
    if (po.is_material_right !== isMr) err('pattern', loc, `PO ${po.po_number}: is_material_right is ${po.is_material_right} but the pattern is ${po.pattern}.`);
    if (po.pattern !== 'Over time' && po.progress_method !== 'Not applicable') err('pattern', loc, `PO ${po.po_number} (${po.pattern}) has progress method ${po.progress_method}.`);
    if (po.pattern === 'Over time' && po.progress_method === 'Not applicable') err('pattern', loc, `PO ${po.po_number} is recognized over time but has no measure of progress.`);
    if (!isMr) {
      const t = po.over_time_test;
      const met = t.a_simultaneous.conclusion === 'Yes' || t.b_asset_controlled.conclusion === 'Yes' || t.c_no_alt_use_and_right_to_payment.conclusion === 'Yes / Yes';
      if (po.pattern === 'Over time' && !met) err('pattern', `${loc}.over_time_test`, `PO ${po.po_number} is recognized over time, but none of the three over-time criteria (606-10-25-27) is marked as met.`);
      if (po.pattern === 'Point in time' && met) err('pattern', `${loc}.over_time_test`, `PO ${po.po_number} is recognized at a point in time, but one of the over-time criteria (606-10-25-27) is marked as met.`);
    } else if (/exercis/i.test(po.period_start_driver) && !/(transfer|deliver|provid|perform|expir|renewal (term|period|service))/i.test(`${po.period_start_driver} ${po.period_end_driver}`)) {
      warn('material_right_timing', loc, `PO ${po.po_number}: the material right appears to start recognition at exercise; recognition follows transfer of the additional goods or services, or expiry.`);
    }
    // Dates.
    const s = isoDate(po.period_start);
    const e = isoDate(po.period_end);
    if (s === 'invalid') err('date', `${loc}.period_start`, `PO ${po.po_number}: period start "${po.period_start}" is not a valid ISO date.`);
    if (e === 'invalid') err('date', `${loc}.period_end`, `PO ${po.po_number}: period end "${po.period_end}" is not a valid ISO date.`);
    if (s instanceof Date && e instanceof Date && e < s) err('date', loc, `PO ${po.po_number}: the period ends before it starts.`);
  });
  if (a.other.material_right.identified !== pos.some((p) => p.pattern === 'Material right')) {
    warn('material_right', 'other.material_right', 'The material right conclusion does not match the performance obligations.');
  }

  // Transaction price components.
  a.transaction_price.components.forEach((c, i) => {
    const loc = `transaction_price.components[${i}]`;
    if (c.constraint === 'Fully constrained' && c.included_in_total) err('constraint', loc, `${c.component} is fully constrained but included in the transaction price.`);
    // A stated amount shown for reference on an excluded item is expected; only an unexplained zero is flagged.
    if (c.amount === 0 && !c.included_in_total) warn('amount', loc, `${c.component} is left out of the transaction price with amount 0; use null unless the amount is known to be zero.`);
    if (c.amount === null && c.included_in_total && TP_STATUSES_WITH_TOTAL.includes(a.transaction_price.status) && a.transaction_price.status !== 'Partially quantified') {
      err('amount', loc, `${c.component} is counted in the transaction price but no amount is entered for it; the price is marked ${a.transaction_price.status}, which means every counted component has one.`);
    }
    if (c.rate && c.amount !== null) warn('amount', loc, `${c.component} has both a rate and an amount; a rate without a committed quantity has no amount.`);
    // A rate with no committed quantity has no amount to include, whatever its constraint.
    if (c.constraint === 'Partially constrained' && !c.included_in_total && !(c.amount === null && c.rate)) err('constraint', loc, `${c.component} is partially constrained, so its unconstrained portion belongs in the transaction price.`);
    if (c.constraint === 'Allocated to distinct periods (32-40)' && c.included_in_total) err('constraint', loc, `${c.component} is allocated to the periods it relates to under 32-40, so it is not in the inception transaction price.`);
    // Variable amounts left out of the price for another reason (the royalty exception, optional purchases) need no constraint conclusion.
    if (c.type === 'variable' && c.constraint === 'n/a' && c.included_in_total) warn('constraint', loc, `${c.component} is variable consideration included in the transaction price without a constraint conclusion.`);
    if (c.constraint === 'Assessment pending' && c.included_in_total && c.amount !== null) warn('constraint', loc, `${c.component} is included at an amount although its constraint assessment is pending.`);
    // Consideration payable to a customer can carry a constraint note of its own (an equity award measured before ASU 2025-04 applies),
    // and noncash consideration can vary for reasons other than its form (32-23), so neither is questioned.
    if (c.type !== 'variable' && c.type !== 'payable_to_customer' && c.type !== 'noncash' && c.constraint !== 'n/a') warn('constraint', loc, `${c.component} has a constraint conclusion but is not variable consideration.`);
    if (c.type === 'payable_to_customer' && c.included_in_total && (c.amount ?? 0) > 0) err('payable_to_customer', loc, `${c.component} is consideration payable to the customer included as a positive amount; a reduction is negative.`);
  });

  // Transaction price status against the components.
  const tpStatus = a.transaction_price.status;
  const includedTp = a.transaction_price.components.filter((c) => c.included_in_total);
  if (scope.conclusion !== 'Outside ASC 606') {
    if (tpStatus !== 'Partially quantified' && TP_STATUSES_WITH_TOTAL.includes(tpStatus) && !includedTp.some((c) => c.amount !== null)) {
      const known = a.transaction_price.components.filter((c) => c.type === 'fixed' && c.amount !== null && !c.included_in_total);
      err(
        'tp_status',
        'transaction_price.status',
        !a.transaction_price.asc606_share_established && known.length
          ? `The price is marked ${tpStatus}, but no amount is counted in it. ${known.map((c) => c.component).join('; ')} is a known amount of the arrangement: while the ASC 606 share is not established it stays counted (included_in_total true) and is shown as arrangement consideration.`
          : `The price is marked ${tpStatus}, but no component is counted in it.`,
      );
    }
    if (tpStatus === 'Determined' && includedTp.some((c) => c.type === 'variable')) warn('tp_status', 'transaction_price.status', 'The transaction price includes variable consideration, so it is Estimated rather than Determined.');
    if (tpStatus === 'Partially quantified' && includedTp.length > 0 && includedTp.every((c) => c.amount !== null) && !a.transaction_price.components.some((c) => c.amount === null)) {
      warn('tp_status', 'transaction_price.status', 'The transaction price is marked Partially quantified although every component has an amount.');
    }
    if ((tpStatus === 'Unit pricing only' || tpStatus === 'No fixed minimum') && includedTp.some((c) => c.amount !== null && c.amount !== 0)) {
      warn('tp_status', 'transaction_price.status', `The transaction price status is ${tpStatus}, but a component is included with an amount; a rate or unit price is not an amount of consideration.`);
    }
  }

  // Mixed scope: a price shown as the ASC 606 figure while part of the arrangement is under another Topic.
  const otherUnits = scope.other_guidance.filter((g) => OTHER_TOPIC.test(g.guidance));
  if (scope.conclusion === 'Partly within ASC 606' && otherUnits.length && !splitPending(a) && hasTransactionPriceTotal(a)) {
    warn(
      'asc606_share',
      'transaction_price.asc606_share_established',
      `Part of the arrangement is under other guidance (${otherUnits.map((g) => g.component).join('; ')}), but the ASC 606 share of the price is marked established. Confirm every included amount pays only for the ASC 606 obligations; if a fee also pays for the other component, asc606_share_established is false.`,
    );
  }
  if (scope.conclusion === 'Within ASC 606' && !a.transaction_price.asc606_share_established) {
    warn('asc606_share', 'transaction_price.asc606_share_established', 'Scope concludes the whole arrangement is within ASC 606, but the ASC 606 share of the price is marked not established.');
  }

  // Classification: only Identified and Provisional rows are obligations of this contract.
  const counted = countedObligations(a);
  pos.forEach((po, i) => {
    const loc = `performance_obligations[${i}]`;
    const isCounted = COUNTED_PO_CLASSIFICATIONS.includes(po.classification);
    if (!isCounted && po.ssp !== null) warn('classification', `${loc}.ssp`, `PO ${po.po_number} is classified ${po.classification}, so it receives no allocation; its SSP is not used.`);
    if (!isCounted && po.status === 'Supported') warn('classification', loc, `PO ${po.po_number} is classified ${po.classification} but its status is Supported.`);
    // A series is one performance obligation. A count on a series row is right only when each occurrence is its own
    // contract or order containing that series (one subscription per order); months of one service are its period, not a count.
    // A row that says what one occurrence is (its occurrence_note) has answered the question.
    if (po.series === 'Yes' && po.occurrences !== 1 && !po.occurrence_note.trim()) {
      warn('occurrences', loc, `PO ${po.po_number} is a series (25-14(b)) and also carries a count${po.occurrences === null ? ' left for the reviewer' : ` of ${po.occurrences}`}. Say what one occurrence is: separately contracted units of the service, each a series, can share a row; the months or periods of a single service are its recognition period, and the count is then 1.`);
    }
    if (po.classification === 'Identified' && po.status === 'Unresolved') warn('classification', loc, `PO ${po.po_number} is classified Identified but its status is Unresolved; Provisional fits better.`);
  });

  a.open_items.forEach((o, i) => {
    if (o.priority === 'Blocking' && !o.missing_document.trim()) {
      warn('open_items', `open_items[${i}]`, `Open item ${o.ref} is Blocking but names no missing contract document; evidence that an event occurred, or a document for a transaction not yet entered into, is a Confirmation.`);
    }
    if (o.priority === 'Material judgment' && !o.alternative_outcome.trim()) {
      warn('open_items', `open_items[${i}]`, `Open item ${o.ref} is a Material judgment but names no alternative outcome; an item that would not change the amount or timing of revenue is a Confirmation.`);
    }
  });
  // Repeated deliveries of the same thing belong on one row with a count.
  const repeats = new Map<string, number>();
  for (const p of counted) {
    const key = `${p.pattern}|${p.ssp ?? ''}|${p.name.toLowerCase().replace(/\b(first|second|third|fourth|fifth|q[1-4]|quarter(ly)?|year|annual|month(ly)?|20\d\d|\d+)\b/g, '').replace(/[^a-z]+/g, ' ').trim()}`;
    repeats.set(key, (repeats.get(key) ?? 0) + 1);
  }
  for (const [key, n] of repeats) {
    if (n >= 3) warn('occurrences', 'performance_obligations', `${n} rows describe the same repeated delivery (${key.split('|')[2]}); use one row with occurrences set to the number of deliveries.`);
  }
  const unresolvedPos = pos.filter((p) => p.status === 'Unresolved').length;
  if (pos.length > 1 && unresolvedPos > pos.length / 2) warn('undecided', 'performance_obligations', `${unresolvedPos} of ${pos.length} performance obligations are Unresolved; a preparer's draft concludes on the most reasonable reading and states its assumptions.`);
  if (pos.length > 0 && !counted.length && a.promises.some((p) => p.po_ref !== null)) {
    warn('classification', 'performance_obligations', 'No row is classified Identified or Provisional although promises are mapped to performance obligations; a promise the contract makes is counted even when its grouping, pattern or the contract itself is unresolved.');
  }

  // Allocation approach against the counted obligations and their SSPs.
  const approach = a.transaction_price.allocation.approach;
  const repeated = counted.length === 1 && counted[0]!.occurrences !== 1;
  if (counted.length === 1 && !repeated && approach !== 'Not required: one performance obligation' && approach !== 'Allocation exception') {
    warn('allocation', 'transaction_price.allocation', 'There is one performance obligation, so no allocation is needed.');
  }
  if (repeated && approach === 'Not required: one performance obligation') {
    err('allocation', 'transaction_price.allocation', 'The one row on the PO Schedule stands for repeated deliveries, each its own performance obligation, so the allocation approach cannot read "one performance obligation".');
  }
  if (approach === 'Equal allocation across identical obligations' && !repeated) err('allocation', 'transaction_price.allocation', 'An equal allocation across identical obligations is stated, but the PO Schedule does not show one row of repeated deliveries.');
  if (counted.length > 1 && approach === 'Not required: one performance obligation') err('allocation', 'transaction_price.allocation', `There are ${counted.length} performance obligations, so an allocation is needed.`);
  if (approach === 'Relative standalone selling price' && counted.some((p) => p.ssp === null)) err('allocation', 'transaction_price.allocation', 'A relative SSP allocation is stated, but not every PO has an SSP.');
  if (approach === 'Relative standalone selling price' && counted.some((p) => p.ssp_source === 'contract_stated' || p.ssp_source === 'contract_derived')) {
    warn('allocation', 'transaction_price.allocation', 'The allocation uses contract-stated prices that are not validated SSPs; it is provisional.');
  }
  if (approach === 'Relative standalone selling price' && !hasTransactionPriceTotal(a)) {
    warn('allocation', 'transaction_price.allocation', `A relative SSP allocation is stated, but the transaction price status is ${tpStatus}, so there is no total to allocate yet.`);
  }
  if (approach === 'Pending: standalone selling prices needed' && counted.length > 1 && counted.every((p) => p.ssp !== null)) {
    err('allocation', 'transaction_price.allocation', 'Allocation is marked pending although every PO has an SSP; with contract prices the approach is Provisional.');
  }
  if (approach === 'Provisional: stated prices not validated' && counted.some((p) => p.ssp === null)) {
    err('allocation', 'transaction_price.allocation', 'A provisional allocation is stated, but not every PO has a contract price or SSP; the approach is Pending until each has one.');
  }
  if (approach === 'Provisional: stated prices not validated' && counted.length > 1 && counted.every((p) => p.ssp_source === 'user_supplied')) {
    warn('allocation', 'transaction_price.allocation', 'Every SSP is user-supplied, so the allocation is a relative SSP allocation, not provisional.');
  }
  for (const po of counted) {
    if (po.ssp === 0 && po.ssp_source === 'contract_stated') warn('ssp', 'performance_obligations', `PO ${po.po_number} has a contract price of zero as its SSP; a nominal or no-charge price is not a standalone selling price.`);
  }
  pos.forEach((po, i) => {
    if (po.ssp !== null && po.ssp < 0) err('ssp', `performance_obligations[${i}].ssp`, `PO ${po.po_number} has a negative SSP.`);
    if (po.ssp === null && po.ssp_source !== null) err('ssp', `performance_obligations[${i}].ssp_source`, `PO ${po.po_number} names a source for its standalone selling price but gives no price.`);
    if (po.ssp !== null && po.ssp_source === null) warn('ssp', `performance_obligations[${i}].ssp_source`, `PO ${po.po_number} has a standalone selling price of ${po.ssp} with no source. Say whether the contract states it (contract_stated) or the user supplied it (user_supplied); without a source it is shown as unsupported and is not used as the contract's price.`);
  });

  return out;
}

/** The checks as text for the Reviewer. */
export function formatChecks(checks: AutomatedCheck[], none: string): string {
  if (!checks.length) return none;
  return checks.map((c, i) => `${i + 1}. [${c.severity}] ${c.location}: ${c.message}`).join('\n');
}

/**
 * Mechanical clean-ups: a point-in-time PO is recognized at its end event (start = end),
 * point-in-time POs and material rights have no measure of progress, and the allocation approach
 * is the one the counted obligations and their SSPs give.
 */
export function normalizeAnalysis(a: Analysis): { analysis: Analysis; changes: number } {
  const copy = structuredClone(a);
  let changes = 0;
  for (const po of copy.performance_obligations) {
    if (po.is_material_right && po.pattern !== 'Material right') {
      po.pattern = 'Material right';
      changes++;
    }
    if (po.pattern !== 'Over time' && po.progress_method !== 'Not applicable') {
      po.progress_method = 'Not applicable';
      changes++;
    }
    if (po.pattern === 'Point in time' && po.period_end && po.period_start !== po.period_end) {
      po.period_start = po.period_end;
      changes++;
    }
  }
  // A zero on a component left out of the total says nothing: blank it. A zero that is included can be a conclusion.
  for (const c of copy.transaction_price.components) {
    if (c.amount === 0 && !c.included_in_total) {
      c.amount = null;
      changes++;
    }
  }
  // A source without a price is dropped. A price without a source stays without one: where a figure came from is
  // evidence, and the workbook uses "contract_stated" as the contract's price, so it is never assumed.
  for (const po of copy.performance_obligations) {
    if (po.ssp === null && po.ssp_source !== null) {
      po.ssp_source = null;
      changes++;
    }
    // A package belongs only to a derived price, and only when it reproduces that price: package price ÷ units = ssp.
    // Otherwise it is dropped, and the workbook leaves the order's consideration for the preparer.
    if (po.ssp_package && (po.ssp_source !== 'contract_derived' || po.ssp === null || Math.abs(po.ssp_package.price / po.ssp_package.units - po.ssp) > 0.005)) {
      po.ssp_package = null;
      changes++;
    }
    if (po.contract_unit !== po.contract_unit.trim()) {
      po.contract_unit = po.contract_unit.trim();
      changes++;
    }
    if (po.occurrences === 1 && po.priced_periods === 1 && po.occurrence_note) {
      po.occurrence_note = '';
      changes++;
    }
  }
  // Promise-to-PO links are stated on both sides; where one side is missing and the other is clear, complete it.
  for (const p of copy.promises) {
    const po = p.po_ref === null ? undefined : copy.performance_obligations.find((x) => x.po_number === p.po_ref);
    if (po && !po.promise_refs.includes(p.ref) && !copy.performance_obligations.some((x) => x !== po && x.promise_refs.includes(p.ref))) {
      po.promise_refs.push(p.ref);
      changes++;
    }
  }
  for (const po of copy.performance_obligations) {
    for (const r of po.promise_refs) {
      const p = copy.promises.find((x) => x.ref === r);
      if (p && p.po_ref === null && !p.not_in_po_reason?.trim() && copy.performance_obligations.filter((x) => x.promise_refs.includes(r)).length === 1) {
        p.po_ref = po.po_number;
        changes++;
      }
    }
  }
  // A contract's stated consideration is kept only for a contract the obligations name, once each, and only as a positive amount.
  {
    const units = contractUnits(copy);
    const before = JSON.stringify(copy.transaction_price.contract_consideration);
    const seenUnits = new Set<string>();
    copy.transaction_price.contract_consideration = copy.transaction_price.contract_consideration
      .map((c) => ({ ...c, contract_unit: c.contract_unit.trim(), amount: c.amount !== null && c.amount > 0 ? c.amount : null }))
      .filter((c) => units.includes(c.contract_unit) && !seenUnits.has(c.contract_unit) && !!seenUnits.add(c.contract_unit));
    if (JSON.stringify(copy.transaction_price.contract_consideration) !== before) changes++;
  }
  // The price of a whole contract is not the standalone selling price of one of several obligations in it. Where a
  // row's contract price equals the consideration of the contract it shares with other rows, the figure is the
  // contract's consideration, which is recorded as such, and the row's SSP is left for the reviewer.
  {
    const counted = countedObligations(copy);
    const units = contractUnits(copy);
    const total = transactionPriceTotal(copy);
    for (const po of counted) {
      if (po.ssp === null || po.ssp_source !== 'contract_stated') continue;
      const mates = units.length ? counted.filter((p) => unitOf(p) === unitOf(po)) : counted;
      if (mates.length < 2) continue;
      const whole = units.length ? statedConsideration(copy, unitOf(po)) : total;
      if (whole !== null && Math.abs(po.ssp * (pricedUnits(po) ?? 1) - whole) < 0.005) {
        po.ssp = null;
        po.ssp_source = null;
        changes++;
      }
    }
  }
  // A price is Determined only when nothing that belongs in it is still to be estimated. A variable amount whose
  // constraint assessment is pending leaves the stated figure as the amount quantified to date.
  if (copy.transaction_price.status === 'Determined' && copy.transaction_price.components.some((c) => c.constraint === 'Assessment pending')) {
    copy.transaction_price.status = 'Partially quantified';
    changes++;
  }
  // Pending allocation is the older way of saying the ASC 606 share is not separated; keep the two in step.
  // It becomes the flag, and the status goes back to describing the figure itself.
  if (copy.transaction_price.status === 'Pending allocation') {
    const inc = copy.transaction_price.components.filter((c) => c.included_in_total);
    copy.transaction_price.asc606_share_established = false;
    copy.transaction_price.status = inc.some((c) => c.amount === null) ? 'Partially quantified' : inc.some((c) => c.type === 'variable') ? 'Estimated' : 'Determined';
    changes++;
  }
  // A Material judgment names the outcome that would differ, and a Blocking item names the missing contract document; one that names none is a Confirmation.
  for (const o of copy.open_items) {
    // An alternative outcome means a conclusion was reached, so nothing is blocked: the item is a judgment.
    if (o.priority === 'Blocking' && o.alternative_outcome.trim()) {
      o.priority = 'Material judgment';
      changes++;
    }
    if (o.priority === 'Blocking' && !o.missing_document.trim()) {
      o.priority = 'Confirmation';
      changes++;
    }
    if (o.priority !== 'Blocking' && o.missing_document) {
      o.missing_document = '';
      changes++;
    }
    // An item that asks for evidence to be gathered is a Confirmation: the judgment, if there is one, is stated as a judgment.
    if (o.priority === 'Material judgment' && EVIDENCE_REQUEST.test(o.text.trim())) {
      o.priority = 'Confirmation';
      o.alternative_outcome = '';
      changes++;
    }
    if (o.priority === 'Material judgment' && !o.alternative_outcome.trim()) {
      o.priority = 'Confirmation';
      changes++;
    }
    if (o.priority !== 'Material judgment' && o.alternative_outcome) {
      o.alternative_outcome = '';
      changes++;
    }
  }
  // Partly within means part of the consideration is accounted for under another Topic. When the only other
  // guidance named is disclosure or loss-contingency guidance and the ASC 606 share is established, nothing is
  // taken out of the allocation, so the arrangement is within ASC 606 and the note stays as documentation.
  if (copy.scope.conclusion === 'Partly within ASC 606' && copy.transaction_price.asc606_share_established && copy.scope.other_guidance.length > 0 && copy.scope.other_guidance.every(notedOnly)) {
    copy.scope.conclusion = 'Within ASC 606';
    changes++;
  }
  // The allocation approach follows from the counted obligations and the SSPs they carry; only an
  // allocation exception is a judgment, and that one is left as the model stated it.
  const counted = countedObligations(copy);
  const alloc = copy.transaction_price.allocation;
  if (counted.length && alloc.approach !== 'Allocation exception') {
    const expected: Analysis['transaction_price']['allocation']['approach'] =
      counted.length === 1
        ? counted[0]!.occurrences === 1
          ? 'Not required: one performance obligation'
          : 'Equal allocation across identical obligations'
        : counted.some((p) => p.ssp === null)
          ? 'Pending: standalone selling prices needed'
          : counted.every((p) => p.ssp_source === 'user_supplied')
            ? 'Relative standalone selling price'
            : 'Provisional: stated prices not validated';
    if (alloc.approach !== expected) {
      alloc.approach = expected;
      changes++;
    }
  }
  return { analysis: copy, changes };
}

/** What the revision guard put back, for the run notes. */
/** Open items that open by asking for documents or data to be gathered. */
export const EVIDENCE_REQUEST = /^(obtain|collect|gather|pull|request|file|track|retain|document|support|substantiate)\b/i;

export interface RevisionGuardResult {
  analysis: Analysis;
  restored: string[];
}

/**
 * Limits on what a revision may change. The Reviser applies findings; it does not get to change
 * conclusions no critical finding asked about, or raise the alarm level on its own. A minor finding
 * is by definition one that changes no conclusion, so:
 * - a performance obligation row added in revision is Provisional, never Identified;
 * - a row's pattern (with the rest of the row), count, SSP, classification and contract unit keep the
 *   draft's values unless a critical finding points at the obligations, promises or allocation;
 * - the scope conclusion and the ASC 606 share flag keep the draft's values unless a critical finding
 *   points at scope;
 * - the transaction price status (other than a relabel among Determined, Estimated and Partially
 *   quantified, which describe the same figure), and whether each component counts toward the price, keep the
 *   draft's values unless a critical finding points at the transaction price or scope;
 * - an open item is raised to Blocking only by a critical finding about the open items;
 * - open items added or raised to Material judgment in revision stay there only when a critical
 *   finding names them, or up to the number of critical findings the revision did not fully apply.
 * `findings` are in the reviewer's numbering: critical first, then minor.
 */
export function guardRevision(
  draft: Analysis,
  revised: Analysis,
  findings: { severity: 'critical' | 'minor'; location: string }[],
  responses: { finding: number; response: string }[],
  /** The correction pass for check errors may need to change the price status, or whether a component counts toward it, to resolve a contradiction. */
  options: { allowStatusChange?: boolean } = {},
): RevisionGuardResult {
  const out = structuredClone(revised);
  const restored: string[] = [];
  const pointsAtCritical = (re: RegExp) => findings.some((f) => f.severity === 'critical' && re.test(f.location));
  // A minor finding is one that does not change a conclusion, so only a critical finding that names a
  // part of the analysis lets the revision change the conclusions in that part.
  const poFinding = pointsAtCritical(/performance_obligations|promises|allocation/i);
  const scopeFinding = pointsAtCritical(/scope|asc606_share/i);
  const priceFinding = pointsAtCritical(/transaction_price|scope/i);
  const draftPos = new Map(draft.performance_obligations.map((p) => [p.po_number, p]));
  out.performance_obligations = out.performance_obligations.map((po) => {
    const before = draftPos.get(po.po_number);
    if (!before) {
      if (po.classification === 'Identified') {
        restored.push(`PO ${po.po_number} was added in revision and is marked Provisional`);
        return { ...po, classification: 'Provisional' as const };
      }
      return po;
    }
    if (poFinding) return po;
    // A changed pattern carries its measure, period and note with it, so the whole row goes back.
    if (po.pattern !== before.pattern) {
      restored.push(`PO ${po.po_number} kept as drafted (${before.pattern}; no critical finding on the obligations)`);
      return structuredClone(before);
    }
    for (const key of ['occurrences', 'priced_periods', 'ssp', 'ssp_source', 'classification', 'contract_unit'] as const) {
      // Naming where an unsourced price came from, or saying that a contract price was derived instead of stated,
      // documents the figure; it changes no conclusion.
      const contractPrice = (s: string | null) => s === 'contract_stated' || s === 'contract_derived';
      if (key === 'ssp_source' && po.ssp === before.ssp && (before.ssp_source === null || (contractPrice(before.ssp_source) && contractPrice(po.ssp_source)))) continue;
      if (po[key] !== before[key]) {
        (po as Record<string, unknown>)[key] = before[key];
        restored.push(`PO ${po.po_number} ${key} kept from the draft`);
      }
    }
    return po;
  });
  const tp = out.transaction_price;
  // Scope and the ASC 606 share move together: without a critical finding on scope, both stay as drafted.
  if (!scopeFinding && (out.scope.conclusion !== draft.scope.conclusion || tp.asc606_share_established !== draft.transaction_price.asc606_share_established)) {
    if (out.scope.conclusion !== draft.scope.conclusion) out.scope = structuredClone(draft.scope);
    tp.asc606_share_established = draft.transaction_price.asc606_share_established;
    restored.push(`scope kept as drafted (${draft.scope.conclusion}; no critical finding on scope)`);
  }
  // Determined, Estimated and Partially quantified describe the same figure; moving between them corrects a label.
  // Only a move that adds or drops the total is a conclusion.
  const relabel = TP_STATUSES_WITH_TOTAL.includes(tp.status) && TP_STATUSES_WITH_TOTAL.includes(draft.transaction_price.status) && tp.status !== 'Pending allocation' && draft.transaction_price.status !== 'Pending allocation';
  if (tp.status !== draft.transaction_price.status && !options.allowStatusChange && !priceFinding && !relabel) {
    tp.status = draft.transaction_price.status;
    restored.push('transaction price status kept from the draft');
  }
  // Whether a stated amount counts toward the price is a conclusion too.
  if (!priceFinding && !options.allowStatusChange) {
    const draftIncluded = new Map(draft.transaction_price.components.map((c) => [c.component, c.included_in_total]));
    for (const c of tp.components) {
      const was = draftIncluded.get(c.component);
      if (was !== undefined && was !== c.included_in_total) {
        c.included_in_total = was;
        restored.push(`${c.component}: ${was ? 'kept in' : 'kept out of'} the transaction price as drafted`);
      }
    }
  }
  const criticals = findings.filter((f) => f.severity === 'critical').length;
  let budget = responses.filter((r) => r.finding >= 1 && r.finding <= criticals && r.response !== 'Applied').length;
  const draftTier = new Map(draft.open_items.map((o) => [o.ref, o.priority]));
  const namedByCritical = new Set<string>();
  for (const f of findings) {
    if (f.severity !== 'critical') continue;
    for (const m of f.location.matchAll(/open_items\[(\d+)\]/g)) {
      const ref = draft.open_items[Number(m[1])]?.ref;
      if (ref) namedByCritical.add(ref);
    }
  }
  // The draft concluded on everything it did not mark Blocking; a revision does not turn those conclusions into blocked ones
  // unless a critical finding is about the open items.
  for (const o of out.open_items) {
    if (o.priority !== 'Blocking' || draftTier.get(o.ref) === 'Blocking' || pointsAtCritical(/open_items/i)) continue;
    o.priority = draftTier.get(o.ref) ?? 'Confirmation';
    if (o.priority === 'Blocking') o.priority = 'Confirmation';
    o.missing_document = '';
    if (o.priority !== 'Material judgment') o.alternative_outcome = '';
    restored.push(`open item ${o.ref} not raised to Blocking (the draft reached a conclusion)`);
  }
  for (const o of out.open_items) {
    if (o.priority !== 'Material judgment' || draftTier.get(o.ref) === 'Material judgment' || draftTier.get(o.ref) === 'Blocking') continue;
    // A critical finding that names this open item is the reviewer asking for the judgment to be stated.
    if (namedByCritical.has(o.ref)) continue;
    if (budget > 0) {
      budget--;
      continue;
    }
    o.priority = 'Confirmation';
    o.alternative_outcome = '';
    restored.push(`open item ${o.ref} set to Confirmation (not tied to an unresolved critical finding)`);
  }
  return { analysis: out, restored };
}

/**
 * Where a check applies, in the reader's terms: the tab and the item's own name instead of a path
 * into the analysis.
 */
export function describeCheckLocation(a: Analysis, location: string): string {
  const idx = (re: RegExp) => {
    const m = re.exec(location);
    return m ? Number(m[1]) : undefined;
  };
  const po = idx(/performance_obligations\[(\d+)\]/);
  if (po !== undefined) {
    const p = a.performance_obligations[po];
    return p ? `PO Schedule: PO ${p.po_number}, ${p.name}` : 'PO Schedule';
  }
  if (location.startsWith('performance_obligations')) return 'PO Schedule';
  const comp = idx(/transaction_price\.components\[(\d+)\]/);
  if (comp !== undefined) return `Contract Summary, transaction price: ${a.transaction_price.components[comp]?.component ?? 'component'}`;
  if (location.startsWith('transaction_price.allocation')) return 'Contract Summary: allocation approach';
  if (location.startsWith('transaction_price')) return 'Contract Summary: transaction price';
  const pr = idx(/promises\[(\d+)\]/);
  if (pr !== undefined) return `Promises: ${a.promises[pr]?.ref ?? 'promise'}`;
  if (location.startsWith('promises')) return 'Promises';
  const oi = idx(/open_items\[(\d+)\]/);
  if (oi !== undefined) return `Open items: ${a.open_items[oi]?.ref ?? 'item'}`;
  if (location.startsWith('open_items')) return 'Open items';
  if (location.startsWith('assumptions')) return 'Assumptions';
  if (location.startsWith('scope')) return 'Contract Summary: scope';
  if (location.startsWith('step1')) return 'Contract Summary: Step 1';
  if (location.startsWith('other')) return 'Contract Summary: other considerations';
  return 'Analysis';
}
