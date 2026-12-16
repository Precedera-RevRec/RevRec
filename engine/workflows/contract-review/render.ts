// Writes the revenue recognition checklist workbook from the final JSON. Code, not the model,
// builds every cell. The six template tabs follow the approved template's layout (column widths,
// fonts, fills, formulas, freeze panes); the seventh tab, Source Quotes, is added by the app.

import ExcelJS from 'exceljs';
import type { RenderedFile } from '../../workflow';
import { upgradeResult } from './upgrade';
import { COUNTED_PO_CLASSIFICATIONS, OPEN_ITEM_PRIORITIES, type Analysis, type ContractReviewResult } from './schemas';
import { allocated as allocatedFormula, centFraction, flooredShare, groupSum, rawShare, rowCount, rowsReady, type GroupRef } from './allocation-formulas';
import { allocatedAmounts, allocationIsProvisional, contractUnits, countedObligations, pricedUnits, unitOf, hasTransactionPriceTotal, quantifiedSubtotal, splitPending, statedConsideration, transactionPriceTotal } from './checks';

type Cell = ExcelJS.Cell;
type Ws = ExcelJS.Worksheet;

const FONT = 'Arial';
const NAVY = 'FF1F3864';
const GREY_HEADER = 'FFD9D9D9';
const YELLOW = 'FFFFFF00';
const GREEN = 'FF008000';
const NOTE_GREY = 'FF555555';
const BORDER_GREY = 'FFBFBFBF';
const CURRENCY = '\\$#,##0;"($"#,##0\\);\\-';
/** Allocations are computed and shown to the cent. */
const CENTS = '\\$#,##0.00;"($"#,##0.00\\);\\-';
/** A per-occurrence amount keeps its precision: two to four decimals. */
const UNIT_RATE = '\\$#,##0.00##';
const DATE = 'mm/dd/yyyy';
const MAX_CELL_TEXT = 32000;

export const REVIEWER_COMMENTS = 'Reviewer comments';

export const SHEETS = {
  exec: 'Executive Summary',
  contract: 'Contract Summary',
  promises: 'Promises',
  po: 'PO Schedule',
  overTime: 'Over-Time Criteria',
  assumptions: 'Assumptions & Open Items',
  quotes: 'Source Quotes',
  references: 'Technical References',
} as const;

/** Shown in the transaction price cell when the price has no total. Text, so formulas that test ISNUMBER stay blank. */
export const NO_TOTAL = 'Not determined';

// ---- low-level helpers ---------------------------------------------------------------------

const thin = { style: 'thin' as const, color: { argb: BORDER_GREY } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };

function text(v: string | null | undefined): string {
  const s = (v ?? '').toString();
  return s.length > MAX_CELL_TEXT ? `${s.slice(0, MAX_CELL_TEXT)}…` : s;
}

function isoToDate(v: string | null | undefined): Date | string {
  if (!v) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
  if (!m) return v;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? v : d;
}

function usDate(v: string | null | undefined): string {
  const d = isoToDate(v);
  if (!(d instanceof Date)) return d;
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`;
}

interface Style {
  bold?: boolean;
  size?: number;
  color?: string;
  italic?: boolean;
  fill?: string;
  wrap?: boolean;
  border?: boolean;
  numFmt?: string;
  valign?: 'top' | 'bottom';
}

function put(ws: Ws, addr: string, value: ExcelJS.CellValue, s: Style = {}): Cell {
  const c = ws.getCell(addr);
  c.value = value;
  style(c, s);
  return c;
}

function style(c: Cell, s: Style): void {
  c.font = { name: FONT, size: s.size ?? 10, bold: s.bold || undefined, italic: s.italic || undefined, color: s.color ? { argb: s.color } : undefined };
  if (s.fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: s.fill } };
  c.alignment = { wrapText: s.wrap ?? false, vertical: s.valign ?? (s.wrap ? 'top' : 'bottom') };
  if (s.border) c.border = BORDER;
  if (s.numFmt) c.numFmt = s.numFmt;
}

function widths(ws: Ws, w: Record<string, number>): void {
  // ExcelJS omits a width of exactly 9 (its default), which Excel would show as 8.43.
  for (const [col, width] of Object.entries(w)) ws.getColumn(col).width = width === 9 ? 9.0001 : width;
}

function title(ws: Ws, t: string, note?: string, noteMerge?: string, noteHeight?: number): void {
  put(ws, 'A1', t, { bold: true, size: 14 });
  ws.getRow(1).height = 17.35;
  if (note) {
    put(ws, 'A2', note, { size: 9, color: NOTE_GREY, wrap: !!noteMerge });
    if (noteMerge) ws.mergeCells(noteMerge);
    ws.getRow(2).height = noteHeight ?? 15;
  }
}

function band(ws: Ws, row: number, label: string, lastCol: string): void {
  const cols = colRange('A', lastCol);
  for (const col of cols) put(ws, `${col}${row}`, col === 'A' ? label : null, { bold: true, size: 11, color: 'FFFFFFFF', fill: NAVY });
  ws.getRow(row).height = 15;
}

function headerRow(ws: Ws, row: number, labels: (string | null)[], height = 15): void {
  labels.forEach((label, i) => put(ws, `${colName(i + 1)}${row}`, label, { bold: true, fill: GREY_HEADER, wrap: true, border: true }));
  ws.getRow(row).height = height;
}

function body(ws: Ws, addr: string, value: ExcelJS.CellValue, extra: Style = {}): Cell {
  return put(ws, addr, value, { wrap: true, border: true, valign: 'top', ...extra });
}

function reviewer(ws: Ws, addr: string): Cell {
  return put(ws, addr, null, { wrap: true, border: true, valign: 'top', fill: YELLOW });
}

export function colName(n: number): string {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function colRange(from: string, to: string): string[] {
  const a = from.charCodeAt(0);
  const b = to.charCodeAt(0);
  return Array.from({ length: b - a + 1 }, (_, i) => String.fromCharCode(a + i));
}

/** Estimated wrapped line count for Arial 10 in a column of the given width. */
export function lineCount(value: string, width: number): number {
  const perLine = Math.max(4, Math.floor(width * 1.05));
  let lines = 0;
  for (const para of value.split('\n')) {
    let len = 0;
    let n = 1;
    for (const word of para.split(/\s+/)) {
      const w = word.length;
      if (len === 0) len = w;
      else if (len + 1 + w <= perLine) len += 1 + w;
      else {
        n++;
        len = w;
      }
      while (len > perLine) {
        n++;
        len -= perLine;
      }
    }
    lines += n;
  }
  return lines;
}

/** Row height in points, using the template's spacing (15, 23.85, 35.05, 46.25 ...). */
export function rowHeight(lines: number): number {
  return lines <= 1 ? 15 : Math.round((23.85 + 11.2 * (lines - 2)) * 100) / 100;
}

/** Sets a row's height from the wrapped text in the given cells; merged spans pass their total width. */
function fitRow(ws: Ws, row: number, cells: { value: string; width: number }[], min = 15): void {
  const lines = Math.max(1, ...cells.map((c) => (c.value ? lineCount(c.value, c.width) : 1)));
  ws.getRow(row).height = Math.max(min, rowHeight(lines));
}

const join = (...parts: (string | null | undefined | false)[]) => parts.filter((p): p is string => !!p && !!p.trim()).join('; ');
const assumptionNote = (ref: string | null | undefined) => (ref ? `Assumption ${ref}` : '');

// ---- layout ---------------------------------------------------------------------------------

export interface Layout {
  /** First and last rows of the counted obligations (Identified and Provisional): the allocation range. */
  poFirst: number;
  poLast: number;
  /** True when a counted row's number of deliveries is left for the reviewer: the schedule then covers only the deliveries entered. */
  partial: boolean;
  /** Band row above the rows shown for reference, or 0 when there are none. */
  poOtherBand: number;
  /** One entry per contract when the obligations are allocated within more than one: its rows and the row holding its consideration. Empty for one contract. */
  units: { name: string; first: number; last: number; baseRow: number }[];
  /** Sheet row of each PO, in the order of analysis.performance_obligations after sorting. */
  poRows: number[];
  poCountRow: number;
  tpRow: number;
  promiseLast: number;
  cs: ContractRows;
}

/** Row numbers on Contract Summary, planned once so cross-tab formulas can point at them. */
export interface ContractRows {
  scopeBand: number;
  scopeFirst: number;
  step1Band: number;
  criteriaFirst: number;
  combination: number;
  modification: number;
  step2Band: number;
  promiseCount: number;
  poCount: number;
  principalAgent: number;
  materialRight: number;
  step3Band: number;
  componentFirst: number;
  tp: number;
  /** The row the PO Schedule allocates from: the transaction price row, or the ASC 606 share row below it while the split is pending. */
  tp606: number;
  allocation: number;
  otherBand: number;
  legend: number;
}

export function contractRows(a: Analysis): ContractRows {
  const scopeBand = 17;
  const scopeFirst = scopeBand + 2;
  const scopeLast = scopeFirst + 1 + a.scope.other_guidance.length;
  const step1Band = scopeLast + 2;
  const criteriaFirst = step1Band + 2;
  const combination = criteriaFirst + 5;
  const modification = combination + 1;
  const step2Band = modification + 2;
  const step3Band = step2Band + 6;
  const componentFirst = step3Band + 2;
  const tp = componentFirst + Math.max(1, a.transaction_price.components.length);
  // While the ASC 606 share of the arrangement's consideration is not separated, it has its own input row.
  const tp606 = splitPending(a) && a.transaction_price.components.length > 0 ? tp + 1 : tp;
  const allocation = tp606 + 1;
  const otherBand = allocation + 2;
  return {
    scopeBand,
    scopeFirst,
    step1Band,
    criteriaFirst,
    combination,
    modification,
    step2Band,
    promiseCount: step2Band + 1,
    poCount: step2Band + 2,
    principalAgent: step2Band + 3,
    materialRight: step2Band + 4,
    step3Band,
    componentFirst,
    tp,
    tp606,
    allocation,
    otherBand,
    legend: otherBand + 7,
  };
}

/** A conclusion with its status, when the status adds something. */
export function withStatus(conclusion: string, status: string | undefined): string {
  if (status === 'Conditional') return `${conclusion} (conditional)`;
  if (status === 'Unresolved') return `${conclusion} (unresolved)`;
  return conclusion;
}

const CRITERIA_LABELS: Record<string, string> = {
  a: '(a) Parties approved and are committed to perform',
  b: "(b) Each party's rights are identifiable",
  c: '(c) Payment terms are identifiable',
  d: '(d) Commercial substance',
  e: '(e) Collection of substantially all consideration is probable',
};

const SSP_SOURCE_UNKNOWN = 'Source not stated (not the contract price; not a validated SSP)';
const SSP_SOURCE_LABEL: Record<string, string> = {
  contract_stated: 'Contract price (provisional; not a validated SSP)',
  contract_derived: 'Derived from a contract price, such as an even share of a package price (provisional; not a validated SSP; not a price for one occurrence)',
  user_supplied: 'User-supplied',
};

const isCounted = (po: Analysis['performance_obligations'][number]) => COUNTED_PO_CLASSIFICATIONS.includes(po.classification);

/** Counted obligations first, then the rows shown for reference, each group in its original order. */
export function sortObligations(a: Analysis): Analysis {
  const pos = a.performance_obligations;
  // With more than one contract on the schedule, each contract's rows sit together, in order of first appearance.
  const order = contractUnits(a);
  const counted = pos.filter(isCounted);
  const grouped = order.length ? order.flatMap((u) => counted.filter((p) => unitOf(p) === u)) : counted;
  return { ...a, performance_obligations: [...grouped, ...pos.filter((p) => !isCounted(p))] };
}

/** Expects the obligations already sorted by sortObligations. */
export function layoutFor(a: Analysis): Layout {
  const nCounted = a.performance_obligations.filter(isCounted).length;
  const nOther = a.performance_obligations.length - nCounted;
  const poFirst = 5;
  const poLast = poFirst + Math.max(1, nCounted) - 1;
  // Total, check and hint rows follow the counted rows; the reference rows sit under their own band.
  // A schedule whose counts the reviewer enters has two more rows under the total: the consideration for the deliveries entered and the commitment remaining.
  // Several contracts on the schedule: each is allocated on its own rows from its own consideration, entered under the total.
  const unitNames = contractUnits(a);
  const countedRows = a.performance_obligations.filter(isCounted);
  const units = unitNames.map((name, j) => {
    const idx = countedRows.map((p, i) => (unitOf(p) === name ? i : -1)).filter((i) => i >= 0);
    return { name, first: poFirst + (idx[0] as number), last: poFirst + (idx[idx.length - 1] as number), baseRow: poLast + 4 + j };
  });
  const partial = !units.length && a.performance_obligations.some((p) => isCounted(p) && (p.occurrences === null || p.priced_periods === null));
  // Under the total: check and note, then one line per contract, or the order's consideration, the amount available and what remains.
  const below = units.length ? 5 + units.length : partial ? 8 : 5;
  const poOtherBand = nOther ? poLast + below : 0;
  const poRows = a.performance_obligations.map((_, i) => (i < nCounted ? poFirst + i : poOtherBand + 1 + (i - nCounted)));
  const poCountRow = nOther ? Math.max(20, poOtherBand + nOther + 3) : Math.max(20, poLast + below + 3);
  const cs = contractRows(a);
  const promiseLast = 4 + Math.max(1, a.promises.length);
  return { poFirst, poLast, partial, poOtherBand, units, poRows, poCountRow, tpRow: cs.tp606, promiseLast, cs };
}

/** The PO's name as shown: anything other than Identified carries its classification. */
function poLabel(po: Analysis['performance_obligations'][number]): string {
  return po.classification === 'Identified' ? po.name : `${po.name} [${po.classification}]`;
}

// ---- sheets ---------------------------------------------------------------------------------

function execSummary(wb: ExcelJS.Workbook, r: ContractReviewResult, L: Layout): void {
  const a = r.analysis;
  const ws = wb.addWorksheet(SHEETS.exec, { views: [{ showGridLines: false }] });
  widths(ws, { A: 8, B: 40, C: 14, D: 14, E: 14, F: 30 });
  put(ws, 'A1', 'Executive summary', { bold: true, size: 14 });
  ws.getRow(1).height = 17.35;
  put(ws, 'A2', join(a.contract.customer, a.contract.arrangement_id ?? '').replace('; ', ' — '), { bold: true });
  ws.getRow(2).height = 15;
  put(ws, 'A3', `AI-drafted assessment as generated on ${usDate(a.contract.run_date)}. It does not change when reviewer comments or inputs change.`, {
    size: 9,
    color: NOTE_GREY,
  });
  ws.getRow(3).height = 15;
  const summary = text(r.executive_summary);
  put(ws, 'A4', summary, { wrap: true, valign: 'top' });
  ws.mergeCells('A4:F4');
  ws.getRow(4).height = rowHeight(lineCount(summary, 8 + 40 + 14 * 3 + 30) + 1);
  headerRow(ws, 6, ['PO #', 'Performance obligation', 'Pattern', 'Period start', 'Period end', REVIEWER_COMMENTS]);
  a.performance_obligations.forEach((po, i) => {
    const row = 7 + i;
    const src = L.poRows[i] as number;
    const SOURCE_COL: Record<string, string> = { A: 'A', B: 'B', C: 'D', D: 'F', E: 'H' };
    const link = (col: string, fmt?: string) =>
      body(ws, `${col}${row}`, { formula: `'${SHEETS.po}'!${SOURCE_COL[col]}${src}` }, { color: GREEN, numFmt: fmt });
    link('A');
    link('B');
    link('C');
    link('D', DATE);
    link('E', DATE);
    reviewer(ws, `F${row}`);
    fitRow(ws, row, [{ value: `${poLabel(po)} (${po.promise_refs.join(', ')})`, width: 40 }]);
  });
}

function contractSummary(wb: ExcelJS.Workbook, r: ContractReviewResult, L: Layout): void {
  const a = r.analysis;
  const ws = wb.addWorksheet(SHEETS.contract, { views: [{ state: 'frozen', ySplit: 3, showGridLines: false }] });
  widths(ws, { A: 34, B: 16, C: 44, D: 44, E: 34 });
  title(
    ws,
    'Revenue Contract Review Checklist (ASC 606)',
    'First-draft output. Black text = populated by Precedera from the contract bundle. Yellow cells = reviewer comments. See Assumptions & Open Items before relying on any conclusion.',
    'A2:E2',
    30,
  );
  // Where the accounting conclusions' guidance came from, in the frozen header so it stays in view.
  put(ws, 'A3', r.guidance.used ? 'Guidance: Precedera Technical Library' : 'Guidance: model general knowledge', { bold: true });
  if (r.guidance.used) put(ws, 'C3', `Entries and library version: ${SHEETS.references} tab`, { size: 9, color: NOTE_GREY });

  band(ws, 4, 'Contract identification', 'E');
  const docs = a.contract.documents.map((d) => (d.date ? `${d.name} (${usDate(d.date)})` : d.name)).join('; ');
  const ident: [string, ExcelJS.CellValue, string?][] = [
    // Runs saved before the vendor field existed have none.
    ['Vendor (reporting entity)', text(a.contract.vendor || 'Not stated')],
    ['Customer', text(a.contract.customer)],
    ['Contract / arrangement ID', text(a.contract.arrangement_id ?? '')],
    ['Documents in bundle', text(docs)],
    ['Effective date', isoToDate(a.contract.effective_date), DATE],
    ['Stated term', text(a.contract.enforceable_term ? `${a.contract.stated_term}\nEnforceable term (606-10-25-3): ${a.contract.enforceable_term}` : a.contract.stated_term)],
    ['Renewal provisions', text(a.contract.renewal_terms ?? '')],
    ['Termination provisions', text(a.contract.termination_terms ?? '')],
    ['Payment terms', text(a.contract.payment_terms)],
    ['Prepared by / run date', `Precedera RevRec — ${usDate(a.contract.run_date)}`],
  ];
  ident.forEach(([label, value, fmt], i) => {
    const row = 5 + i;
    put(ws, `A${row}`, label, { bold: true });
    const c = put(ws, `B${row}`, value, { wrap: true, valign: 'top', numFmt: fmt });
    c.alignment = { ...c.alignment, horizontal: 'left' };
    ws.mergeCells(`B${row}:D${row}`);
    fitRow(ws, row, [{ value: typeof value === 'string' ? value : '', width: 16 + 44 + 44 }]);
  });
  put(ws, 'A15', 'Reviewer / review date', { bold: true });
  put(ws, 'B15', null, { fill: YELLOW, wrap: true, valign: 'top' });
  ws.mergeCells('B15:D15');
  ws.getRow(15).height = 15;

  const R = L.cs;
  const row5 = (row: number, label: string, concl: string, evidence: string, note: string, labelWidth = 34) => {
    body(ws, `A${row}`, label);
    body(ws, `B${row}`, text(concl));
    body(ws, `C${row}`, text(evidence));
    body(ws, `D${row}`, text(note));
    reviewer(ws, `E${row}`);
    fitRow(ws, row, [{ value: label, width: labelWidth }, { value: concl, width: 16 }, { value: evidence, width: 44 }, { value: note, width: 44 }]);
  };

  // Scope (606-10-15): before the five steps.
  const sc = a.scope;
  band(ws, R.scopeBand, 'Scope — ASC 606 and other guidance (ASC 606-10-15)', 'E');
  headerRow(ws, R.scopeBand + 1, ['Item', 'Conclusion', 'Basis / evidence', 'Separation / remaining work', REVIEWER_COMMENTS]);
  row5(R.scopeFirst, 'Arrangement within ASC 606 (606-10-15-2)', withStatus(sc.conclusion, sc.status), sc.basis, assumptionNote(sc.assumption_ref));
  row5(R.scopeFirst + 1, 'Counterparty is a customer (606-10-15-3)', '', sc.customer_basis, '');
  sc.other_guidance.forEach((g, i) => {
    row5(R.scopeFirst + 2 + i, `Outside ASC 606: ${g.component}`, g.guidance, g.basis, join(g.separation, g.remaining_work && `Remaining work: ${g.remaining_work}`));
  });

  band(ws, R.step1Band, 'Step 1 — Identify the contract (ASC 606-10-25-1)', 'E');
  headerRow(ws, R.step1Band + 1, ['Criterion', 'Conclusion', 'Evidence (document / section)', 'Precedera note', REVIEWER_COMMENTS]);
  const byId = new Map(a.step1.criteria.map((c) => [c.id, c]));
  (['a', 'b', 'c', 'd', 'e'] as const).forEach((id, i) => {
    const c = byId.get(id);
    row5(R.criteriaFirst + i, CRITERIA_LABELS[id] ?? c?.label ?? id, withStatus(c?.conclusion ?? '', c?.status), c?.evidence ?? '', join(c?.precedera_note, assumptionNote(c?.assumption_ref)));
  });
  const comb = a.step1.combination;
  row5(R.combination, 'Combination of contracts (606-10-25-9)', withStatus(comb.conclusion, comb.status), comb.evidence, comb.precedera_note);
  const mod = a.step1.modification;
  row5(R.modification, 'Contract modification present (606-10-25-10)', withStatus(mod.present ? 'Yes' : 'No', mod.status), mod.evidence, mod.precedera_note);

  band(ws, R.step2Band, 'Step 2 — Performance obligations (summary; detail on Promises and PO Schedule tabs)', 'E');
  put(ws, `A${R.promiseCount}`, 'Promised goods/services identified', { bold: true });
  put(ws, `B${R.promiseCount}`, { formula: `COUNTA(${SHEETS.promises}!A5:A${Math.max(50, L.promiseLast)})` }, { color: GREEN });
  // A row of repeated deliveries is one obligation per delivery, so a count of rows is not a count of obligations.
  const repeatedRows = countedObligations(a).some((p) => p.occurrences !== 1);
  put(ws, `A${R.poCount}`, repeatedRows ? 'Performance obligation rows (each delivery on a repeated row is its own obligation)' : 'Distinct performance obligations', { bold: true, wrap: repeatedRows });
  put(ws, `B${R.poCount}`, { formula: `'${SHEETS.po}'!A${L.poCountRow}` }, { color: GREEN });
  const provisional = a.performance_obligations.filter((p) => p.classification === 'Provisional').length;
  const reference = a.performance_obligations.filter((p) => !isCounted(p)).length;
  const countNote = join(
    provisional > 0 && `Includes ${provisional} provisional`,
    reference > 0 && `Excludes ${reference} row${reference === 1 ? '' : 's'} shown for reference on the PO Schedule (alternative scenario or future contract)`,
  );
  if (countNote) put(ws, `C${R.poCount}`, countNote, { size: 9, color: NOTE_GREY });
  const merged = (row: number, label: string, value: string) => {
    put(ws, `A${row}`, label, { bold: true });
    put(ws, `B${row}`, text(value), { wrap: true, valign: 'top' });
    ws.mergeCells(`B${row}:D${row}`);
    fitRow(ws, row, [{ value, width: 104 }]);
  };
  const pa = a.other.principal_agent;
  merged(R.principalAgent, 'Principal vs. agent (606-10-55-36)', `${withStatus(pa.conclusion, pa.status)} — ${pa.basis}`);
  const mr = a.other.material_right;
  merged(R.materialRight, 'Material right identified (606-10-55-42)', `${withStatus(mr.identified ? 'Yes' : 'No', mr.status)} — ${mr.basis}${mr.assumption_ref ? ` (Assumption ${mr.assumption_ref})` : ''}`);
  for (const row of [R.step2Band, R.promiseCount, R.poCount]) ws.getRow(row).height = 15;

  band(ws, R.step3Band, 'Step 3 — Transaction price (606-10-32-2 through 32-27)', 'E');
  headerRow(ws, R.step3Band + 1, ['Component', 'Amount ($)', 'Basis / evidence', 'Precedera note', REVIEWER_COMMENTS]);
  const included: string[] = [];
  const CONSTRAINT_NOTE: Record<string, string> = {
    'Partially constrained': 'Partially constrained: the amount is the portion not constrained',
    'Fully constrained': 'Fully constrained',
    'Assessment pending': 'Constraint assessment pending: the estimate it needs is not in the documents, so no amount is included yet',
    'Allocated to distinct periods (32-40)': 'Allocated entirely to the distinct period it relates to (606-10-32-40); recognized as it occurs, not estimated at inception',
  };
  a.transaction_price.components.forEach((c, i) => {
    const row = R.componentFirst + i;
    const note = join(
      c.status !== 'Supported' && c.status !== 'Not applicable' && `Status: ${c.status.toLowerCase()}`,
      CONSTRAINT_NOTE[c.constraint],
      c.amount === null && (c.rate ? 'Rate; no committed quantity' : 'Amount not quantified'),
      !c.included_in_total && c.constraint === 'n/a' && (c.amount === null ? 'Excluded from the transaction price' : 'Excluded from the transaction price; amount shown for reference'),
      c.precedera_note,
      assumptionNote(c.assumption_ref),
    );
    body(ws, `A${row}`, text(c.component));
    // A rate without a committed quantity is shown as the rate, as text, so it never enters a sum.
    if (c.amount === null && c.rate) body(ws, `B${row}`, text(c.rate), { size: 9 });
    else body(ws, `B${row}`, c.amount, { numFmt: CURRENCY });
    body(ws, `C${row}`, text(c.basis));
    body(ws, `D${row}`, text(note));
    reviewer(ws, `E${row}`);
    if (c.included_in_total && c.amount !== null) included.push(`B${row}`);
    fitRow(ws, row, [{ value: c.component, width: 34 }, { value: c.basis, width: 44 }, { value: note, width: 44 }]);
  });
  if (!a.transaction_price.components.length) {
    row5(R.componentFirst, 'No ASC 606 consideration', '', 'See Scope above.', '');
  }
  const tp = R.tp;
  // A number whenever the stated amounts support one; the status says what the number is. A rate
  // card or a price with no fixed minimum has no total: the cell holds text, so the allocation and
  // per-month formulas that read it stay blank.
  const tpStatus = a.transaction_price.status;
  const hasTotal = hasTransactionPriceTotal(a) && included.length > 0;
  const pendingSplit = R.tp606 !== R.tp;
  const tpLabel = pendingSplit ? 'Arrangement consideration (ASC 606 and other guidance)' : hasTotal && tpStatus === 'Partially quantified' ? 'Transaction price (quantified to date)' : 'Transaction price';
  put(ws, `A${tp}`, tpLabel, { bold: true });
  if (hasTotal) put(ws, `B${tp}`, { formula: `SUM(${included.join(',')})`, result: transactionPriceTotal(a) ?? undefined }, { bold: true, numFmt: CURRENCY });
  else put(ws, `B${tp}`, a.transaction_price.components.length ? (tpStatus === 'Unit pricing only' ? 'Rates only' : NO_TOTAL) : null, { bold: true });
  const subtotal = quantifiedSubtotal(a);
  const tpNote = join(
    a.transaction_price.components.length > 0 && `Status: ${tpStatus}`,
    !hasTotal && included.length > 0 && subtotal !== 0 && `Components quantified so far: $${subtotal.toLocaleString('en-US')} (not a total)`,
    a.transaction_price.total_note,
  ).replace(/; /g, '. ');
  put(ws, `C${tp}`, text(tpNote), { size: 9, color: NOTE_GREY });
  ws.getRow(tp).height = 15;
  if (pendingSplit) {
    // The PO Schedule allocates from this cell, so nothing is allocated until the reviewer enters the ASC 606 share.
    put(ws, `A${R.tp606}`, 'Transaction price allocable to ASC 606 obligations', { bold: true });
    put(ws, `B${R.tp606}`, null, { bold: true, numFmt: CURRENCY, fill: YELLOW });
    ws.getCell(`B${R.tp606}`).border = BORDER;
    put(ws, `C${R.tp606}`, 'Reviewer input: enter the ASC 606 share once the consideration is separated from the components under other guidance (606-10-15-4). The PO Schedule allocates this amount and stays blank until it is entered.', { size: 9, color: NOTE_GREY });
    ws.getRow(R.tp606).height = 15;
  }
  const alloc = a.transaction_price.allocation;
  merged(R.allocation, 'Allocation approach (606-10-32-28)', `${alloc.approach} — ${alloc.basis}`);

  const other = R.otherBand;
  band(ws, other, 'Other considerations', 'E');
  headerRow(ws, other + 1, ['Topic', 'Conclusion', 'Basis / evidence', 'Precedera note', REVIEWER_COMMENTS]);
  const cc = a.other.contract_costs_340_40;
  const fin = a.other.financing;
  const rows: [string, string, string, string][] = [
    ['Significant financing component (606-10-32-15)', withStatus(fin.conclusion, fin.status), fin.basis, ''],
    ['Costs to obtain the contract (ASC 340-40)', cc.conclusion, cc.basis, cc.open_item_ref ? `Open item ${cc.open_item_ref}` : ''],
    ['Contract balances (contract asset / liability)', a.other.contract_balances.conclusion, a.other.contract_balances.basis, ''],
    ['Portfolio / practical expedients applied', a.other.practical_expedients, '', ''],
  ];
  rows.forEach(([label, concl, basis, note], i) => row5(other + 2 + i, label, concl, basis, note));

  const legend = R.legend;
  put(ws, `A${legend}`, 'Legend', { bold: true });
  put(ws, `A${legend + 1}`, 'Yellow fill — reviewer comments', { fill: YELLOW });
  put(ws, `A${legend + 2}`, 'Green text — formula linking to another tab', { color: GREEN });
  put(ws, `A${legend + 3}`, 'Black text — populated by Precedera from the bundle; formulas recompute from inputs');
  put(ws, `A${legend + 4}`, '(conditional) — rests on a stated assumption; (unresolved) — not enough information for a reliable conclusion', { size: 9, color: NOTE_GREY });
}

function promises(wb: ExcelJS.Workbook, r: ContractReviewResult): void {
  const ws = wb.addWorksheet(SHEETS.promises, { views: [{ state: 'frozen', ySplit: 4, showGridLines: false }] });
  const W = { A: 8, B: 34, C: 24, D: 16, E: 38, F: 16, G: 38, H: 10, I: 30 };
  widths(ws, W);
  title(
    ws,
    'Promised goods and services — distinctness assessment (ASC 606-10-25-14 through 25-22)',
    'One row per promise identified in the bundle, before grouping into performance obligations. PO # points to the PO Schedule tab.',
  );
  headerRow(
    ws,
    4,
    ['Ref', 'Promised good or service', 'Source (document / section)', 'Capable of being distinct (25-19a)', 'Basis', 'Distinct in context (25-19b)', 'Basis (25-21 indicators)', 'PO #', REVIEWER_COMMENTS],
    23.85,
  );
  r.analysis.promises.forEach((p, i) => {
    const row = 5 + i;
    const ctx = join(p.context_basis, p.immaterial_in_context && 'Immaterial in the context of the contract (25-16A)', p.po_ref === null && p.not_in_po_reason && `Not in a performance obligation: ${p.not_in_po_reason}`);
    body(ws, `A${row}`, text(p.ref));
    body(ws, `B${row}`, text(p.description));
    body(ws, `C${row}`, text(p.source));
    body(ws, `D${row}`, p.capable_of_distinct);
    body(ws, `E${row}`, text(p.capable_basis));
    body(ws, `F${row}`, p.distinct_in_context);
    body(ws, `G${row}`, text(ctx));
    body(ws, `H${row}`, p.po_ref ?? '—');
    reviewer(ws, `I${row}`);
    fitRow(ws, row, [
      { value: p.description, width: W.B },
      { value: p.source, width: W.C },
      { value: p.capable_basis, width: W.E },
      { value: ctx, width: W.G },
    ]);
  });
}

/** Months from start to end inclusive: whole months, plus a partial month as a fraction of that month. */
export function monthsFormula(row: number): string {
  const [F, H] = [`F${row}`, `H${row}`];
  const whole = `DATEDIF(${F},${H}+1,"m")`;
  const partialStart = `EDATE(${F},${whole})`;
  return `IF(OR(D${row}<>"Over time",${F}="",${H}="",${H}<${F}),"",ROUND(${whole}+(${H}+1-${partialStart})/(EDATE(${F},${whole}+1)-${partialStart}),2))`;
}

function poSchedule(wb: ExcelJS.Workbook, r: ContractReviewResult, L: Layout): void {
  const ws = wb.addWorksheet(SHEETS.po, { views: [{ state: 'frozen', xSplit: 2, ySplit: 4, showGridLines: false }] });
  const W = { A: 6, B: 36, C: 10, D: 12, E: 22, F: 13, G: 26, H: 13, I: 26, J: 9, K: 14, L: 24, M: 14, N: 14, O: 26, P: 26 };
  widths(ws, W);
  title(
    ws,
    'Performance obligations — pattern, period and allocation',
    'Yellow cells are the reviewer\'s. Where the contract prices an obligation, that price is entered as a provisional SSP, to be replaced with a validated one. Consideration is shared in proportion to SSP times count, to the cent; columns W to Y show the arithmetic. Nothing is allocated until the consideration is a number and every row sharing it has an SSP (and a count, where the row has one); enter 0 to take a row out. An SSP changes how consideration is shared, never its amount (606-10-32-28 through 32-41). Rows marked Provisional rest on an assumption and are counted. Rows under "Shown for reference" are not performance obligations of this contract: they are not counted and receive no allocation. Months count a partial month as a fraction. Per-month amounts appear only for POs recognized evenly over time, and are for information.',
  );
  headerRow(
    ws,
    4,
    ['PO #', 'Performance obligation (promises included)', 'Series? (25-14b)', 'Pattern', 'Measure of progress', 'Period start', 'Start driver (control transfer event)', 'Period end', 'End driver', 'Months', 'SSP ($)', 'SSP source', 'Allocated TP ($)', 'Per month ($)', 'Source citation', REVIEWER_COMMENTS],
    23.85,
  );
  const { poFirst: f, poLast: l, tpRow } = L;
  const pos = r.analysis.performance_obligations;
  const counted = pos.filter(isCounted);
  // Repeated deliveries sit on one row: count, SSP of one occurrence (the reviewer's input for that row) and allocation per occurrence.
  // A service priced per period adds a second quantity, kept apart from the count: the periods each occurrence is
  // priced for (column R). One service priced for two years is one occurrence with two priced periods.
  const isRepeated = (p: Analysis['performance_obligations'][number]) => p.occurrences !== 1 || p.priced_periods !== 1;
  const repeats = counted.some(isRepeated);
  const perPeriod = counted.some((p) => p.priced_periods !== 1);
  // The count, the priced periods, the SSP of one and the amount allocated to one sit side by side.
  if (repeats) {
    widths(ws, { Q: 12, R: 16, S: 16, T: 16 });
    (['Q', 'R', 'S', 'T'] as const).forEach((col, i) => {
      const c = put(
        ws,
        `${col}4`,
        ['Occurrences (obligations on the row)', 'Priced periods per occurrence (for a price per period, such as per year: the periods the price is paid for; otherwise 1)', 'SSP per occurrence, or per priced period ($)', 'Allocated per occurrence ($)'][i] as string,
        { bold: true, fill: GREY_HEADER, wrap: true, valign: 'top' },
      );
      c.border = BORDER;
    });
  }
  // The arithmetic of the allocation, shown so each step can be followed (see allocation-formulas.ts).
  widths(ws, { W: 16, X: 16, Y: 12 });
  (['W', 'X', 'Y'] as const).forEach((c, i) => {
    put(ws, `${c}4`, ['Calculation: unrounded share ($)', 'Calculation: rounded down to the cent ($)', 'Calculation: fraction of a cent rounded away'][i] as string, { size: 9, color: NOTE_GREY, fill: GREY_HEADER, wrap: true, valign: 'top' }).border = BORDER;
  });
  if (L.partial) {
    widths(ws, { V: 16 });
    put(ws, 'V4', 'Contract price per occurrence, or per priced period ($)', { bold: true, fill: GREY_HEADER, wrap: true, valign: 'top' }).border = BORDER;
  }
  if (L.units.length) {
    widths(ws, { U: 22 });
    put(ws, 'U4', 'Contract (allocated separately; change if a promise is paid for through another contract)', { bold: true, fill: GREY_HEADER, wrap: true, valign: 'top' }).border = BORDER;
  }
  const allocated = allocatedAmounts(r.analysis);
  const approach = r.analysis.transaction_price.allocation.approach;
  const priceRef = `'${SHEETS.contract}'!$B$${tpRow}`;
  const exception = approach === 'Allocation exception';
  // What each row's group shares. Ordinary: the transaction price (or the ASC 606 share) on the Contract Summary.
  // Counts left open: the consideration of the order the reviewer is allocating, entered under the total; while the
  // ASC 606 share is a blank input, that order waits for it. Several contracts: the consideration entered for the row's contract.
  const considerationRow = l + 4;
  // While the ASC 606 share is a blank input, an order or a contract waits for the reviewer to enter it there.
  const gated = (L.partial || L.units.length > 0) && splitPending(r.analysis);
  const orderBase = gated ? `IF(ISNUMBER(${priceRef}),$M$${considerationRow},"")` : `$M$${considerationRow}`;
  const unitBases = L.units.length ? { m: `$M$${L.units[0]!.baseRow}:$M$${L.units[L.units.length - 1]!.baseRow}`, t: `$U$${L.units[0]!.baseRow}:$U$${L.units[L.units.length - 1]!.baseRow}` } : null;
  // Until every row names a listed contract, no contract's rows are known to be complete, so nothing on the schedule is allocated.
  const unassigned = unitBases ? `ROWS($U$${f}:$U$${l})-SUMPRODUCT(COUNTIF(${unitBases.t},$U$${f}:$U$${l}))` : '';
  const groupOf = (row: number): { g: GroupRef; base: string } =>
    unitBases
      ? { g: { first: f, last: l, cell: `U${row}` }, base: `IF(${gated ? `OR(NOT(ISNUMBER(${priceRef})),${unassigned}>0)` : `${unassigned}>0`},"",IFERROR(INDEX(${unitBases.m},MATCH(U${row},${unitBases.t},0)),""))` }
      : { g: { first: f, last: l }, base: L.partial ? orderBase : priceRef };
  put(ws, 'A3', `Allocation approach: ${approach}`, { size: 9, bold: true });
  if (!pos.length) body(ws, `B${f}`, 'No ASC 606 performance obligations; see Scope on the Contract Summary tab.');
  else if (!counted.length) body(ws, `B${f}`, 'No performance obligation of this contract is identified yet; see the rows shown for reference below and the open items.');
  pos.forEach((po, i) => {
    const row = L.poRows[i] as number;
    const inAllocation = isCounted(po);
    const cadence = po.occurrence_note.trim();
    const noted = cadence ? ` (${cadence})` : '';
    const count = po.occurrences === 1 ? '' : po.occurrences === null ? ` — one obligation per occurrence${po.priced_periods === 1 ? noted : ''}; count to be entered` : ` × ${po.occurrences}${po.priced_periods === 1 ? noted : ''}`;
    // The periods a per-period price covers are a pricing quantity, said apart from the count of obligations.
    const periods = po.priced_periods === 1 ? '' : po.priced_periods === null ? ` — priced per period${noted}; priced periods to be entered` : ` — priced for ${po.priced_periods} periods${noted}`;
    const times = `${count}${periods}`;
    const name = `${poLabel(po)}${times}${po.promise_refs.length ? ` (${po.promise_refs.join(', ')})` : ''}`;
    // The template has no column for the PO's Precedera note: it goes in Source citation, on its own line.
    const citation = [
      join(po.source_citation, po.assumption_refs.length > 0 && `Assumptions ${po.assumption_refs.join(', ')}`),
      po.precedera_note.trim() && `Guidance: ${po.precedera_note.trim()}`,
    ]
      .filter(Boolean)
      .join('\n');
    body(ws, `A${row}`, po.po_number);
    body(ws, `B${row}`, text(name));
    body(ws, `C${row}`, po.series);
    body(ws, `D${row}`, po.pattern);
    body(ws, `E${row}`, text(po.measure_of_progress));
    body(ws, `F${row}`, isoToDate(po.period_start), { numFmt: DATE });
    body(ws, `G${row}`, text(po.period_start_driver));
    body(ws, `H${row}`, isoToDate(po.period_end), { numFmt: DATE });
    body(ws, `I${row}`, text(po.period_end_driver));
    // Months run from the first date to the last. A service priced per period can be covered for some periods and
    // not others, and two dates cannot show a gap, so its months are never taken from the dates: the reviewer enters
    // the months actually covered, and the monthly amount stays blank until then.
    if (inAllocation && po.priced_periods !== 1) {
      body(ws, `J${row}`, null, { numFmt: '0.0#', fill: YELLOW });
      ws.getCell(`J${row}`).dataValidation = { type: 'decimal', operator: 'greaterThanOrEqual', formulae: [0], allowBlank: true, showErrorMessage: true, errorTitle: 'Months', error: 'Enter the months of service actually covered, leaving out any gap between covered periods.' };
    } else body(ws, `J${row}`, { formula: monthsFormula(row) }, { numFmt: '0.0#' });
    if (inAllocation) {
      const repeated = isRepeated(po);
      const ownInput = repeated ? `S${row}` : `K${row}`;
      if (repeated) {
        // The row's weight is the SSP of one occurrence times the count. A count of 0 takes the row out of the
        // allocation without an SSP; a blank count means the count is not known yet.
        const n = po.occurrences;
        const units = pricedUnits(po);
        // The weight is count × priced periods × SSP; a 0 in the count or the periods takes the row out.
        const weight = `IF(Q${row}="","",IF(Q${row}=0,0,IF(R${row}="","",IF(R${row}=0,0,IF(S${row}="","",Q${row}*R${row}*S${row})))))`;
        body(ws, `K${row}`, { formula: weight, result: po.ssp === null || units === null ? undefined : po.ssp * units }, { color: GREEN, numFmt: CURRENCY });
        if (po.priced_periods === null) {
          body(ws, `R${row}`, null, { fill: YELLOW });
          ws.getCell(`R${row}`).dataValidation = { type: 'decimal', operator: 'greaterThanOrEqual', formulae: [0], allowBlank: true, showErrorMessage: true, errorTitle: 'Priced periods', error: 'Enter the number of periods the price is paid for in the order being allocated (2 for two years of an annual price), or 0 if this row is not part of it.' };
        } else body(ws, `R${row}`, po.priced_periods);
        if (n === null) {
          body(ws, `Q${row}`, null, { fill: YELLOW });
          ws.getCell(`Q${row}`).dataValidation = { type: 'whole', operator: 'greaterThanOrEqual', formulae: [0], allowBlank: true, showErrorMessage: true, errorTitle: 'Occurrences', error: 'Enter the number of deliveries in the order being allocated, or 0 if this row is not part of it.' };
        } else body(ws, `Q${row}`, n);
        body(ws, `S${row}`, po.ssp ?? null, { fill: YELLOW, numFmt: UNIT_RATE });
        // Kept at full precision: a small allocation over many occurrences is a fraction of a dollar each.
        body(ws, `T${row}`, { formula: `IF(OR(NOT(ISNUMBER(M${row})),NOT(ISNUMBER(Q${row})),Q${row}=0),"",M${row}/Q${row})`, result: allocated?.has(po.po_number) && n ? (allocated.get(po.po_number) as number) / n : undefined }, { numFmt: UNIT_RATE });
      } else {
        body(ws, `K${row}`, po.ssp ?? null, { fill: YELLOW, numFmt: CURRENCY });
        if (repeats) for (const col of ['Q', 'R', 'S', 'T']) body(ws, `${col}${row}`, null);
      }
      // The price the contract states for one occurrence. It sets the order's consideration; the SSP, which the
      // reviewer may change, only sets how that consideration is shared.
      // A derived figure is not a price the contract states for one occurrence, so it is never shown as one: the
      // contract's own price for such a row is the package price, used for whole packages only (see the default below).
      if (L.partial) body(ws, `V${row}`, po.ssp_source === 'contract_stated' ? po.ssp : null, { numFmt: UNIT_RATE });
      ws.getCell(ownInput).dataValidation = {
        type: 'decimal',
        operator: 'greaterThanOrEqual',
        formulae: [0],
        allowBlank: true,
        showErrorMessage: true,
        errorTitle: 'Standalone selling price',
        error: 'Enter the SSP as a number of zero or more.',
      };
      // A figure with no stated source is shown as such: it is not taken to be the contract's price.
      const sourceLabel =
        po.ssp_source === 'contract_derived' && po.ssp_package
          ? `Derived from a contract price: ${po.ssp_package.price.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 0 })} for ${po.ssp_package.units} (provisional; not a validated SSP)`
          : po.ssp_source
            ? (SSP_SOURCE_LABEL[po.ssp_source] ?? po.ssp_source)
            : po.ssp !== null
              ? SSP_SOURCE_UNKNOWN
              : null;
      body(ws, `L${row}`, sourceLabel, { fill: YELLOW });
      // An allocation exception is worked by the reviewer; otherwise every row uses the one routine.
      if (exception) body(ws, `M${row}`, 'See allocation basis', { size: 9, color: NOTE_GREY });
      else {
        const { g, base } = groupOf(row);
        body(ws, `W${row}`, { formula: rawShare(row, g, base) }, { size: 9, color: NOTE_GREY, numFmt: '#,##0.000000' });
        body(ws, `X${row}`, { formula: flooredShare(row) }, { size: 9, color: NOTE_GREY, numFmt: '#,##0.00' });
        body(ws, `Y${row}`, { formula: centFraction(row) }, { size: 9, color: NOTE_GREY, numFmt: '0.000000' });
        body(ws, `M${row}`, { formula: allocatedFormula(row, g, base), result: allocated?.get(po.po_number) }, { color: GREEN, numFmt: CENTS });
      }
      if (po.pattern === 'Over time' && po.progress_method === 'Time elapsed') {
        // A repeated row's months are one occurrence's, so its monthly amount is per occurrence too.
        const per = po.occurrences === 1 ? `M${row}` : `T${row}`;
        body(ws, `N${row}`, { formula: `IF(OR(J${row}="",NOT(ISNUMBER(${per})),J${row}=0),"",ROUND(${per}/J${row},2))` }, { numFmt: CENTS });
      } else {
        body(ws, `N${row}`, po.pattern === 'Over time' ? `n/a: ${po.progress_method.toLowerCase()} method` : null, { size: 9, color: NOTE_GREY });
      }
    } else {
      // Not an obligation of this contract: no SSP input, no allocation, no per-month amount.
      body(ws, `K${row}`, null);
      body(ws, `L${row}`, null);
      body(ws, `M${row}`, `No allocation: ${po.classification.toLowerCase()}`, { size: 9, color: NOTE_GREY });
      body(ws, `N${row}`, null);
    }
    body(ws, `O${row}`, text(citation));
    reviewer(ws, `P${row}`);
    if (L.units.length && inAllocation) {
      // The reviewer's to change: a promise paid for through another contract's price belongs with that contract.
      body(ws, `U${row}`, unitOf(po), { fill: YELLOW });
      ws.getCell(`U${row}`).dataValidation = { type: 'list', allowBlank: false, formulae: [`$U$${L.units[0]!.baseRow}:$U$${L.units[L.units.length - 1]!.baseRow}`], showErrorMessage: true, errorTitle: 'Contract', error: 'Choose one of the contracts listed under the total.' };
    }
    fitRow(ws, row, [
      { value: name, width: W.B },
      { value: po.measure_of_progress, width: W.E },
      { value: po.period_start_driver, width: W.G },
      { value: po.period_end_driver, width: W.I },
      { value: citation, width: W.O },
    ]);
  });
  const total = l + 1;
  // Said only when an allocation is actually computed on contract prices, not while it is still pending.
  const provisional = approach === 'Provisional: stated prices not validated' && allocationIsProvisional(r.analysis);
  put(ws, `B${total}`, provisional ? 'Total (provisional allocation on contract prices; replace with validated SSPs)' : 'Total', { bold: true });
  put(ws, `K${total}`, { formula: `SUM(K${f}:K${l})` }, { bold: true, numFmt: CURRENCY });
  const all: GroupRef = { first: f, last: l };
  const mRows = `M${f}:M${l}`;
  put(ws, `M${total}`, exception ? null : { formula: `IF(COUNT(${mRows})=0,"",SUM(${mRows}))` }, { bold: true, numFmt: CENTS });
  // OK certifies the arithmetic. Where a weight is a contract price, a figure derived from one or a figure with no
  // source, the check says so: the allocation ties, and it is still provisional until those SSPs are validated.
  // One row taking the whole amount needs no SSP, so there is nothing provisional to say about it.
  const okText = `IF(AND(SUMPRODUCT(ISNUMBER($K$${f}:$K$${l})*($K$${f}:$K$${l}<>0))>1,SUMPRODUCT(ISNUMBER(SEARCH("not a validated SSP",$L$${f}:$L$${l}))*ISNUMBER($K$${f}:$K$${l})*($K$${f}:$K$${l}<>0))>0),"OK (provisional: ties, on prices in column L that are not validated SSPs)","OK")`;
  const byUnit = L.units.length > 0 && !exception;
  const nonNegative = (cell: string, title: string) => {
    ws.getCell(cell).dataValidation = { type: 'decimal', operator: 'greaterThanOrEqual', formulae: [0], allowBlank: true, showErrorMessage: true, errorTitle: title, error: 'Enter an amount of zero or more.' };
  };
  // Rows are not added by hand: the other tabs and the summary would not follow.
  const insertNote = 'To add, remove or regroup obligations, revise the review in RevRec and export the workbook again.';
  if (byUnit) {
    const b1 = L.units[0]!.baseRow;
    const bk = L.units[L.units.length - 1]!.baseRow;
    const status = `N${b1}:N${bk}`;
    put(ws, `B${total + 1}`, 'Check: every row is in a listed contract, and each contract\'s rows add up to its consideration', { size: 9, color: NOTE_GREY });
    // OK certifies the whole schedule: every row belongs to a listed contract, every contract with rows or with
    // consideration is allocated and ties, and the rows together add up to all the consideration entered.
    put(
      ws,
      `M${total + 1}`,
      {
        formula: `${gated ? `IF(NOT(ISNUMBER(${priceRef})),"Enter the ASC 606 share on the Contract Summary first",` : '('}IF(${unassigned}>0,"CHECK: a row is not assigned to a listed contract, so nothing is allocated",IF(COUNTIF(${status},"CHECK*")+COUNTIF(${status},"Consideration entered*")>0,"CHECK: see each contract below",IF(AND(COUNTIF(${status},"OK")>0,COUNTIF(${status},"OK")+COUNTIF(${status},"No rows*")=${L.units.length},ROUND(SUM(${mRows})-SUM(M${b1}:M${bk}),2)=0),${gated ? `IF(SUM(M${b1}:M${bk})>${priceRef},"Exceeds the ASC 606 share by "&TEXT(SUM(M${b1}:M${bk})-${priceRef},"#,##0.00")&": confirm the excess is consideration beyond it",${okText})` : okText},"See each contract below"))))`,
      },
      { size: 9, color: NOTE_GREY },
    );
    put(ws, `B${total + 2}`, `Each contract is allocated separately, from the consideration entered for it on the lines below; none is built from SSPs: an amount already shown is the one the contract states. A contract has a line of its own only if it has consideration of its own: where a promise is paid for through another contract's price (a framework promise paid for through each order), choose that contract in column U so the promise shares that price. Enter an SSP for every row of a contract, and a count where the row has one; enter 0 for a row that is not part of the contract being allocated. A contract with one row needs no SSP. ${insertNote}`, { size: 9, color: NOTE_GREY });
    ws.getRow(total + 2).height = 64;
    for (const u of L.units) {
      const g: GroupRef = { first: f, last: l, cell: `$U$${u.baseRow}` };
      const m = `M${u.baseRow}`;
      // The amount the documents state for this contract is the starting point; it is never built from SSPs.
      const stated = statedConsideration(r.analysis, u.name);
      put(
        ws,
        `B${u.baseRow}`,
        stated === null
          ? `Consideration for: ${u.name} (enter the consideration of the contract being allocated; leave blank if this contract has none of its own)`
          : `Consideration for: ${u.name} (the amount the contract states, before any reduction not yet quantified; replace it with the net amount once known)`,
        { bold: true, wrap: true, valign: 'top' },
      );
      put(ws, m, stated, { bold: true, numFmt: CENTS, fill: YELLOW });
      ws.getCell(m).border = BORDER;
      nonNegative(m, 'Consideration');
      put(ws, `U${u.baseRow}`, u.name, { size: 9, color: NOTE_GREY });
      put(
        ws,
        `N${u.baseRow}`,
        {
          formula: `${gated ? `IF(NOT(ISNUMBER(${priceRef})),"Enter the ASC 606 share on the Contract Summary first",` : '('}IF(${rowCount(g)}=0,IF(AND(ISNUMBER(${m}),${m}<>0),"Consideration entered but no rows: clear it, or assign the rows it pays for","No rows in this contract"),IF(NOT(ISNUMBER(${m})),"No consideration entered: enter it, or move these rows to the contract whose price pays for them",IF(NOT(${rowsReady(g)}),"Not allocated: every row of this contract needs an SSP (enter 0 for a row not in it)",IF(ROUND(${groupSum('M', g)}-${m},2)=0,"OK","CHECK")))))`,
        },
        { size: 9, color: NOTE_GREY },
      );
      ws.getRow(u.baseRow).height = 39;
    }
  } else if (L.partial && !exception) {
    const cons = `$M$${considerationRow}`;
    const availRow = considerationRow + 1;
    const priced = hasTransactionPriceTotal(r.analysis) || splitPending(r.analysis);
    const avail = `$M$${availRow}`;
    put(ws, `B${total + 1}`, 'Check: allocated = consideration for the order being allocated', { size: 9, color: NOTE_GREY });
    const within = priced ? `IF(AND(ISNUMBER(${avail}),${cons}>${avail}),"Exceeds the amount available by "&TEXT(${cons}-${avail},"#,##0.00")&": confirm the excess is consideration beyond the commitment",${okText})` : okText;
    put(
      ws,
      `M${total + 1}`,
      {
        formula: `IF(NOT(ISNUMBER(${cons})),"Enter the consideration for the order being allocated",${gated ? `IF(NOT(ISNUMBER(${priceRef})),"Enter the ASC 606 share on the Contract Summary first",` : '('}IF(NOT(${rowsReady(all)}),"Not allocated: every row needs an SSP and a count${perPeriod ? ', and priced periods where the row has them' : ''} (enter a count of 0, or an SSP of 0, for a row not in this order)",IF(ROUND(SUM(${mRows})-${cons},2)<>0,"CHECK",${within}))))`,
      },
      { size: 9, color: NOTE_GREY },
    );
    put(ws, `B${total + 2}`, `The order's consideration comes from the contract's prices and the counts entered, or from the amount you enter; changing an SSP changes how it is shared, never its amount. Nothing is allocated while a row has no count or no SSP; enter a count of 0 for a row that is not part of this order.${perPeriod ? ' For a service priced per period, the count is the number of services (one series each) and column R is the number of periods the price is paid for: two years of an annual price is 1 and 2, not 2 and 1. Enter in column J the months actually covered, leaving out any gap.' : ''} ${insertNote}`, { size: 9, color: NOTE_GREY });
    ws.getRow(total + 2).height = 39;
    // The default: each row's count times the price the contract states for it. Blank when a row in the order has
    // no stated price, so the preparer enters the order's consideration.
    const terms: string[] = [];
    const known: string[] = [];
    counted.forEach((po, i) => {
      const row = L.poRows[i] as number;
      if (!isRepeated(po)) {
        terms.push(`IF(AND(ISNUMBER(K${row}),K${row}=0),0,V${row})`);
        known.push(`OR(AND(ISNUMBER(K${row}),K${row}=0),ISNUMBER(V${row}))`);
      } else if (po.ssp_source === 'contract_derived' && po.ssp_package) {
        // The contract prices the package, not one delivery: whole packages are priced at the package price, and
        // an order for part of a package has no contract price here, so its consideration is the preparer's to enter.
        const { price, units } = po.ssp_package;
        terms.push(`IF(OR(Q${row}=0,R${row}=0),0,Q${row}*R${row}/${units}*${price})`);
        known.push(`ISNUMBER(Q${row})`, `OR(Q${row}=0,ISNUMBER(R${row}))`, `OR(Q${row}=0,R${row}=0,MOD(Q${row}*R${row},${units})=0)`);
      } else {
        // Count × priced periods × the contract's price: two years of an annual price is twice that price.
        terms.push(`IF(OR(Q${row}=0,R${row}=0),0,Q${row}*R${row}*V${row})`);
        known.push(`ISNUMBER(Q${row})`, `OR(Q${row}=0,ISNUMBER(R${row}))`, `OR(Q${row}=0,R${row}=0,ISNUMBER(V${row}))`);
      }
    });
    put(ws, `B${considerationRow}`, 'Consideration for the order being allocated (default: each count × priced periods × the contract price in column V, where the contract states one for every row in the order, and the package price for whole packages where column L names one; otherwise enter it)', { bold: true, wrap: true, valign: 'top' });
    put(ws, `M${considerationRow}`, { formula: `IF(AND(${known.join(',')}),${terms.join('+')},"")` }, { bold: true, numFmt: CENTS, fill: YELLOW });
    ws.getCell(`M${considerationRow}`).border = BORDER;
    nonNegative(`M${considerationRow}`, 'Consideration');
    ws.getRow(considerationRow).height = 39;
    put(ws, `B${availRow}`, priced ? (splitPending(r.analysis) ? 'Amount available: the ASC 606 share on the Contract Summary' : 'Amount available: the transaction price') : 'No committed total: consideration arises as orders are placed', { size: 9, color: NOTE_GREY });
    if (priced) put(ws, `M${availRow}`, { formula: `IF(ISNUMBER(${priceRef}),${priceRef},"")` }, { numFmt: CENTS });
    put(ws, `B${availRow + 1}`, priced ? 'Remaining for future orders (amount available less this order, not below zero)' : '', { size: 9, color: NOTE_GREY });
    if (priced) put(ws, `M${availRow + 1}`, { formula: `IF(AND(ISNUMBER(${avail}),ISNUMBER(${cons})),MAX(0,${avail}-${cons}),"")` }, { numFmt: CENTS });
  } else {
    put(ws, `B${total + 1}`, 'Check: allocated = transaction price', { size: 9, color: NOTE_GREY });
    if (!exception) {
      put(ws, `M${total + 1}`, { formula: `IF(NOT(ISNUMBER(${priceRef})),"n/a",IF(NOT(${rowsReady(all)}),"Not allocated: every row needs an SSP",IF(ROUND(SUM(${mRows})-${priceRef},2)=0,${okText},"CHECK")))` }, { size: 9, color: NOTE_GREY });
    }
    put(ws, `B${total + 2}`, insertNote, { size: 9, color: NOTE_GREY });
  }
  if (L.poOtherBand) band(ws, L.poOtherBand, 'Shown for reference — not performance obligations of this contract (not counted; no allocation)', 'P');
  put(ws, `A${L.poCountRow}`, { formula: `COUNTA(A${f}:A${l})`, result: countedObligations(r.analysis).length }, { size: 9, color: NOTE_GREY });
  put(ws, `B${L.poCountRow}`, countedObligations(r.analysis).some((p) => p.occurrences !== 1) ? 'Row count (referenced by Contract Summary): Identified and Provisional rows only; each delivery on a repeated row is its own obligation' : 'PO count (referenced by Contract Summary): Identified and Provisional rows only', { size: 9, color: NOTE_GREY });
}

function overTime(wb: ExcelJS.Workbook, r: ContractReviewResult): void {
  const ws = wb.addWorksheet(SHEETS.overTime, { views: [{ state: 'frozen', xSplit: 2, ySplit: 4, showGridLines: false }] });
  const W = { A: 6, B: 34, C: 10, D: 36, E: 10, F: 36, G: 10, H: 36, I: 16, J: 26 };
  widths(ws, W);
  title(
    ws,
    'Over-time recognition criteria (ASC 606-10-25-27) and measure of progress',
    'A PO is satisfied over time if any one criterion is met; otherwise point in time (25-30). Material rights are assessed under 55-42 and are not run through this test.',
  );
  headerRow(
    ws,
    4,
    ['PO #', 'Performance obligation', '(a) Simultaneous receipt & consumption', 'Basis', '(b) Creates/enhances asset customer controls', 'Basis', '(c) No alternative use AND enforceable right to payment', 'Basis', 'Conclusion', REVIEWER_COMMENTS],
    68.65,
  );
  r.analysis.performance_obligations
    .filter((po) => po.pattern !== 'Material right' && !po.is_material_right)
    .forEach((po, i) => {
      const row = 5 + i;
      const t = po.over_time_test;
      body(ws, `A${row}`, po.po_number);
      body(ws, `B${row}`, text(poLabel(po)));
      body(ws, `C${row}`, t.a_simultaneous.conclusion);
      body(ws, `D${row}`, text(t.a_simultaneous.basis));
      body(ws, `E${row}`, t.b_asset_controlled.conclusion);
      body(ws, `F${row}`, text(t.b_asset_controlled.basis));
      body(ws, `G${row}`, t.c_no_alt_use_and_right_to_payment.conclusion);
      body(ws, `H${row}`, text(t.c_no_alt_use_and_right_to_payment.basis));
      body(ws, `I${row}`, po.pattern);
      reviewer(ws, `J${row}`);
      fitRow(ws, row, [
        { value: po.name, width: W.B },
        { value: t.a_simultaneous.basis, width: W.D },
        { value: t.b_asset_controlled.basis, width: W.F },
        { value: t.c_no_alt_use_and_right_to_payment.basis, width: W.H },
      ]);
    });
}

export function unverifiedQuoteLine(r: ContractReviewResult): string | undefined {
  const missing = r.quote_checks.filter((q) => q.status === 'not_found').length;
  if (!missing) return undefined;
  return `${missing} of ${r.quote_checks.length} source quotes could not be found word for word in the named document. The conclusions they support are kept but unverified; see the Source Quotes tab.`;
}

function assumptions(wb: ExcelJS.Workbook, r: ContractReviewResult): void {
  const a = r.analysis;
  const ws = wb.addWorksheet(SHEETS.assumptions, { views: [{ state: 'frozen', ySplit: 3, showGridLines: false }] });
  const W = { A: 8, B: 50, C: 20, D: 44, E: 12, F: 14, G: 24 };
  widths(ws, W);
  title(
    ws,
    'Assumptions made and open items for reviewer',
    'Each assumption names the conclusion it supports and how to resolve it. Change the assumption, and the referenced conclusion needs to be revisited.',
  );
  band(ws, 4, 'Assumptions (facts the bundle does not establish)', 'G');
  headerRow(ws, 5, ['Ref', 'Assumption', 'Affects', 'How to resolve', null, null, REVIEWER_COMMENTS]);
  let row = 6;
  for (const x of a.assumptions) {
    body(ws, `A${row}`, text(x.ref));
    body(ws, `B${row}`, text(x.text));
    body(ws, `C${row}`, text(x.affects));
    body(ws, `D${row}`, text(x.resolve_by));
    body(ws, `E${row}`, null);
    body(ws, `F${row}`, null);
    ws.mergeCells(`D${row}:F${row}`);
    reviewer(ws, `G${row}`);
    fitRow(ws, row, [{ value: x.text, width: W.B }, { value: x.affects, width: W.C }, { value: x.resolve_by, width: W.D + W.E + W.F }]);
    row++;
  }
  if (!a.assumptions.length) {
    body(ws, `A${row}`, '—');
    body(ws, `B${row}`, 'No assumptions recorded.');
    for (const c of ['C', 'D', 'E', 'F']) body(ws, `${c}${row}`, null);
    ws.mergeCells(`D${row}:F${row}`);
    reviewer(ws, `G${row}`);
    row++;
  }
  row++;
  band(ws, row, 'Open items (resolve before relying on the draft)', 'G');
  row++;
  put(
    ws,
    `A${row}`,
    'Priority — Blocking: a document or fact is missing (named in the item) and no defensible provisional conclusion can be reached without it. Material judgment: a conclusion is drawn; the item names the outcome if the judgment goes the other way. Confirmation: expected to hold; confirm the fact or file the evidence. Administrative: housekeeping.',
    { size: 9, color: NOTE_GREY, wrap: true, valign: 'top' },
  );
  ws.mergeCells(`A${row}:G${row}`);
  ws.getRow(row).height = 27;
  row++;
  headerRow(ws, row, ['Ref', 'Open item', 'Affects', 'Suggested action', 'Priority', 'Owner', 'Resolved? / date']);
  row++;
  const rank = (p: string) => Math.max(0, (OPEN_ITEM_PRIORITIES as readonly string[]).indexOf(p));
  const items: { ref: string; text: string; affects: string; action: string; priority: string }[] = a.open_items
    .map((o) => ({
      ...o,
      text: [o.text, o.priority === 'Blocking' && o.missing_document.trim() && `Missing document: ${o.missing_document.trim()}`, o.alternative_outcome.trim() && `If it goes the other way: ${o.alternative_outcome.trim()}`]
        .filter(Boolean)
        .join('\n'),
    }))
    .sort((x, y) => rank(x.priority) - rank(y.priority));
  const qv = unverifiedQuoteLine(r);
  if (qv) {
    items.push({
      ref: 'QV',
      text: qv,
      affects: 'Source Quotes',
      action: 'Check each Not found quote against the source document before relying on the conclusion it supports.',
      priority: 'Confirmation',
    });
  }
  for (const o of items) {
    body(ws, `A${row}`, text(o.ref));
    body(ws, `B${row}`, text(o.text));
    body(ws, `C${row}`, text(o.affects));
    body(ws, `D${row}`, text(o.action));
    body(ws, `E${row}`, o.priority);
    reviewer(ws, `F${row}`);
    reviewer(ws, `G${row}`);
    fitRow(ws, row, [{ value: o.text, width: W.B }, { value: o.affects, width: W.C }, { value: o.action, width: W.D }]);
    row++;
  }
  if (!items.length) {
    body(ws, `A${row}`, '—');
    body(ws, `B${row}`, 'No open items.');
    for (const c of ['C', 'D', 'E']) body(ws, `${c}${row}`, null);
    reviewer(ws, `F${row}`);
    reviewer(ws, `G${row}`);
  }
  // Automated check results are not part of the workbook: they are shown on the results screen and kept in the run record.
}

/** A short label for what a quote supports, from the refs in the analysis. */
export function supportLabel(a: Analysis, ref: string): string {
  const cut = (s: string) => (s.length > 90 ? `${s.slice(0, 87)}...` : s);
  const p = a.promises.find((x) => x.ref === ref);
  if (p) return cut(`${ref} — ${p.description}`);
  const po = /^PO\s*#?\s*(\d+)\s+(start|end)$/i.exec(ref.trim());
  if (po) {
    const ob = a.performance_obligations.find((x) => x.po_number === Number(po[1]));
    return cut(`PO ${po[1]} period ${po[2]!.toLowerCase()}${ob ? ` — ${ob.name}` : ''}`);
  }
  const tp = /^TP:\s*(.+)$/i.exec(ref.trim());
  if (tp) return cut(`Transaction price — ${tp[1]}`);
  const s1 = /^Step\s*1\s*\(([a-e])\)$/i.exec(ref.trim());
  if (s1) return cut(`Step 1 ${CRITERIA_LABELS[s1[1]!.toLowerCase()] ?? `(${s1[1]})`}`);
  if (/^material right$/i.test(ref.trim())) return 'Material right conclusion';
  return cut(ref);
}

function sourceQuotes(wb: ExcelJS.Workbook, r: ContractReviewResult): void {
  const ws = wb.addWorksheet(SHEETS.quotes, { views: [{ state: 'frozen', ySplit: 4, showGridLines: false }] });
  const W = { A: 40, B: 36, C: 22, D: 70, E: 12 };
  widths(ws, W);
  title(
    ws,
    'Source quotes — verbatim evidence behind each conclusion',
    'Each quote was checked word for word against the extracted text of the named document (only whitespace, quotation marks, dashes, letter case and line-break hyphens are normalized). A quote marked Not found is not evidence: check the conclusion it supports against the document.',
    'A2:E2',
    35.05,
  );
  headerRow(ws, 4, ['Supports', 'Document', 'Location', 'Quote', 'Status']);
  if (!r.quote_checks.length) {
    body(ws, 'A5', 'No quotes were returned for this review.');
    for (const c of ['B', 'C', 'D', 'E']) body(ws, `${c}5`, null);
    return;
  }
  r.quote_checks.forEach((q, i) => {
    const row = 5 + i;
    const found = q.status === 'verified';
    const label = supportLabel(r.analysis, q.ref);
    body(ws, `A${row}`, label);
    body(ws, `B${row}`, text(q.matchedDocument ?? q.document));
    body(ws, `C${row}`, found ? text(q.location) : '');
    body(ws, `D${row}`, text(found ? q.quote : `Not found in the document: ${q.quote}`), found ? {} : { italic: true, color: NOTE_GREY });
    body(ws, `E${row}`, found ? 'Verified' : 'Not found', { bold: !found });
    fitRow(ws, row, [{ value: label, width: W.A }, { value: q.document, width: W.B }, { value: q.quote, width: W.D }]);
  });
}

// ---- entry point ----------------------------------------------------------------------------

/** Whether the review retrieved anything from the library, so the Technical References tab has content. */
export function hasTechnicalReferences(r: ContractReviewResult): boolean {
  return (r.guidance.queries?.length ?? 0) > 0 || (r.guidance.entry_ids?.length ?? 0) > 0;
}

/**
 * Provenance of the library guidance: version, the entries fetched, the searches that found them
 * and the conclusion each entry supports. The analysis tabs cite ASC paragraphs only; entry IDs
 * appear here and nowhere else.
 */
function technicalReferences(wb: ExcelJS.Workbook, r: ContractReviewResult): void {
  const ws = wb.addWorksheet(SHEETS.references, { views: [{ showGridLines: false }] });
  const W = { A: 12, B: 10, C: 50, D: 40, E: 50 };
  widths(ws, W);
  title(
    ws,
    'Technical references — Precedera Technical Library entries behind this review',
    'The analysis tabs cite Codification paragraphs. This tab records where the interpretive guidance came from: the library version, each entry retrieved, the search that found it and the conclusion it supports. A conclusion not listed here rests on the Codification paragraphs it cites.',
    'A2:E2',
    35.05,
  );
  const g = r.guidance;
  const queries = g.queries ?? [];
  put(ws, 'A4', 'Library version', { bold: true });
  put(ws, 'C4', g.library_version ?? 'Not recorded for this review');
  put(ws, 'A5', 'Searches / entries', { bold: true });
  put(ws, 'C5', `${g.searches} search${g.searches === 1 ? '' : 'es'}; ${g.entries_fetched} entr${g.entries_fetched === 1 ? 'y' : 'ies'} retrieved`);
  let row = 7;
  band(ws, row, 'Entries retrieved', 'E');
  row++;
  headerRow(ws, row, ['Entry ID', 'Family', 'Entry', 'Retrieved for', 'Supports (conclusion in this review)']);
  row++;
  const known = new Map((g.entries ?? []).map((e) => [e.id, e]));
  const ids = g.entry_ids?.length ? g.entry_ids : [...known.keys()];
  for (const id of ids) {
    const e = known.get(id);
    const forIssues = queries.filter((q) => q.selected.includes(id)).map((q) => q.issue).join('; ');
    const supports = r.analysis.library_references.filter((x) => x.entry_id === id).map((x) => x.conclusion).join('; ');
    body(ws, `A${row}`, id);
    body(ws, `B${row}`, e?.family ?? (/^([A-Z]+)-/.exec(id)?.[1] ?? ''));
    body(ws, `C${row}`, text(e?.title ?? ''));
    body(ws, `D${row}`, text(forIssues));
    body(ws, `E${row}`, text(supports || 'Retrieved; not cited for a specific conclusion'));
    fitRow(ws, row, [{ value: e?.title ?? '', width: W.C }, { value: forIssues, width: W.D }, { value: supports, width: W.E }]);
    row++;
  }
  if (!ids.length) {
    body(ws, `A${row}`, '—');
    body(ws, `C${row}`, 'No entries were retrieved.');
    for (const c of ['B', 'D', 'E']) body(ws, `${c}${row}`, null);
    row++;
  }
  row++;
  band(ws, row, 'Library searches', 'E');
  row++;
  headerRow(ws, row, ['#', 'Family', 'Issue', 'Search', 'Entries selected']);
  row++;
  queries.forEach((q, i) => {
    const selected = q.ok ? (q.selected.length ? q.selected.join(', ') : `None of ${q.candidates.length} candidates`) : `Search failed${q.error ? `: ${q.error}` : ''}`;
    body(ws, `A${row}`, i + 1);
    body(ws, `B${row}`, q.family ?? 'REV');
    body(ws, `C${row}`, text(q.issue));
    body(ws, `D${row}`, text(q.query));
    body(ws, `E${row}`, text(selected));
    fitRow(ws, row, [{ value: q.issue, width: W.C }, { value: q.query, width: W.D }, { value: selected, width: W.E }]);
    row++;
  });
}

export async function renderWorkbook(input: ContractReviewResult): Promise<Uint8Array> {
  const upgraded = upgradeResult(input);
  // Counted obligations first, so every tab lists them in the PO Schedule's order.
  const r = { ...upgraded, analysis: sortObligations(upgraded.analysis) };
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Precedera RevRec';
  wb.title = 'Revenue Contract Review Checklist (ASC 606)';
  wb.calcProperties = { fullCalcOnLoad: true };
  const L = layoutFor(r.analysis);
  execSummary(wb, r, L);
  contractSummary(wb, r, L);
  promises(wb, r);
  poSchedule(wb, r, L);
  overTime(wb, r);
  assumptions(wb, r);
  sourceQuotes(wb, r);
  if (hasTechnicalReferences(r)) technicalReferences(wb, r);
  for (const ws of wb.worksheets) {
    ws.pageSetup = { orientation: 'portrait', paperSize: 9, fitToWidth: 1, fitToHeight: 0, fitToPage: false };
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

export function workbookFileName(r: ContractReviewResult): string {
  const base = (r.analysis.contract.customer || 'Contract').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'Contract';
  const date = (r.analysis.contract.run_date || '').slice(0, 10).replace(/[^0-9-]/g, '');
  return `${base}_Revenue_Checklist${date ? `_${date}` : ''}.xlsx`;
}

export async function renderFiles(r: ContractReviewResult): Promise<RenderedFile[]> {
  return [
    {
      fileName: workbookFileName(r),
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      data: await renderWorkbook(r),
    },
  ];
}
