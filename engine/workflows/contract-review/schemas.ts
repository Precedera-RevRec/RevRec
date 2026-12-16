// zod schemas for every model output in the contract review. The analysis schema (version 2.0)
// is defined here once; the JSON Schema the models see is generated from it, field descriptions
// included. Saved runs in version 1.0 are upgraded on load (see upgrade.ts).

import { z } from 'zod';
import { EXTRACTOR_STRUCTURED_SCHEMA } from './extractor-schema';

const str = z.string();
const nstr = z.string().nullable();
const yesNoNa = z.enum(['Yes', 'No', 'n/a']);

// ---- Contract Fact Extractor -------------------------------------------------------------

export const ExtractedFacts = z.object({
  parties: z.array(str),
  arrangement_type: str,
  key_terms: str,
  accounting_flags: z.array(str),
  documents: z.array(z.object({ name: str, date: nstr, executed_evidence: str })),
  effective_date: nstr,
  stated_term: str,
  renewal_terms: nstr,
  termination_terms: nstr,
  payment_terms: str,
  promises: z.array(z.object({ description: str, source_doc: str, source_section: str })),
  pricing: z.array(
    z.object({
      description: str,
      type: z.enum(['fixed', 'usage', 'milestone', 'bonus', 'penalty', 'discount', 'credit']),
      amount_as_stated: str,
      clause: str,
    }),
  ),
  options_and_rights: z.array(str),
  hosting_or_delivery_model: z.enum(['hosted', 'on-prem', 'hybrid', 'unclear']),
  user_facts_restated: str,
  // Optional in the flow's schema.
  assumptions: str.optional(),
  conflicts: str.optional(),
  industry: str.optional(),
  instrument_features: str.optional(),
  performance_obligations: str.optional(),
  rights_options: str.optional(),
  risk_control: str.optional(),
  roles: z.array(str).optional(),
  variable_elements: str.optional(),
});
export type ExtractedFacts = z.infer<typeof ExtractedFacts>;
export const EXTRACTED_FACTS_JSON_SCHEMA = EXTRACTOR_STRUCTURED_SCHEMA as unknown as Record<string, unknown>;

// ---- Query Drafter and Entry Selector ------------------------------------------------------

/**
 * Library families a search may name. REV is the default. The others are searched only when the
 * contract has a feature that revenue guidance does not settle: an embedded lease (LSE), equity
 * granted to or by the customer (SBC), guarantees, indemnities and loss contingencies (CTG, a
 * public family), debt, equity and derivative features (DBE), and business combinations (BCM).
 */
export const GUIDANCE_FAMILIES = ['REV', 'LSE', 'SBC', 'CTG', 'DBE', 'BCM'] as const;
export type GuidanceFamily = (typeof GUIDANCE_FAMILIES)[number];
export const DEFAULT_GUIDANCE_FAMILY: GuidanceFamily = 'REV';

export const QueryDraft = z.object({
  issues: z.array(z.object({ issue: str, features: z.array(str), family: z.enum(GUIDANCE_FAMILIES).optional(), query: str })),
});
export type QueryDraft = z.infer<typeof QueryDraft>;

/** At most this many library searches drafted before the analysis; each search uses one Precedera inquiry. */
export const MAX_SEARCHES = 8;
/** At most this many library entries selected from those searches. */
export const MAX_ENTRIES = 20;
/** At most this many further searches the reviewer may ask for, on questions the retrieved entries do not address. */
export const MAX_REVIEWER_SEARCHES = 2;
/** At most this many entries fetched for each reviewer search. */
export const PER_REVIEWER_SEARCH = 3;

export const ReviewerRequests = z.object({
  requests: z.array(z.object({ issue: str, reason: str, family: z.enum(GUIDANCE_FAMILIES).optional(), query: str })),
});
export type ReviewerRequests = z.infer<typeof ReviewerRequests>;
export const REVIEWER_REQUESTS_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['requests'],
  properties: {
    requests: {
      type: 'array',
      description: `Zero to ${MAX_REVIEWER_SEARCHES} library searches, most consequential first. Empty when the retrieved entries cover what the review needs.`,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['issue', 'reason', 'family', 'query'],
        properties: {
          issue: { type: 'string', description: 'Short label for the accounting question.' },
          reason: { type: 'string', description: 'The conclusion in the draft that turns on it, in one sentence.' },
          family: { type: 'string', enum: [...GUIDANCE_FAMILIES], description: 'The library family to search. REV unless the question is settled by guidance outside revenue recognition.' },
          query: { type: 'string', description: 'A 6 to 14 word search in accounting terms.' },
        },
      },
    },
  },
};

export const QUERY_DRAFT_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['issues'],
  properties: {
    issues: {
      type: 'array',
      description: `One entry per consequential issue that needs a library search, most consequential first: zero to ${MAX_SEARCHES}.`,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['issue', 'features', 'family', 'query'],
        properties: {
          issue: { type: 'string', description: 'Short label for the accounting issue.' },
          features: { type: 'array', items: { type: 'string' }, description: 'The contract facts that raise the issue.' },
          family: {
            type: 'string',
            enum: [...GUIDANCE_FAMILIES],
            description: 'The library family to search. REV unless the issue is settled by guidance outside revenue recognition.',
          },
          query: { type: 'string', description: 'A 6 to 14 word search in accounting terms.' },
        },
      },
    },
  },
};

export const EntrySelection = z.object({ ids: z.array(str) });
export const ENTRY_SELECTION_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['ids'],
  properties: {
    ids: { type: 'array', items: { type: 'string' }, description: `Entry IDs to fetch, most important first, at most ${MAX_ENTRIES}.` },
  },
};

// ---- Analysis (schema version 2.0) ----------------------------------------------------------

export const STATUSES = ['Supported', 'Conditional', 'Unresolved', 'Not applicable'] as const;
const status = z
  .enum(STATUSES)
  .describe(
    'Supported: the documents or user facts establish it. Conditional: it depends on a stated assumption or an unresolved fact (reference the assumption). Unresolved: the information is not enough for a reliable conclusion. Not applicable: evaluated and does not apply.',
  );
const ref = nstr.describe('Assumption ref (A1, A2, ...) this conclusion depends on, or null.');
const criterion = z.object({ conclusion: yesNoNa, basis: str });

export const EvidenceQuoteSchema = z.object({ ref: str, document: str, quote: str });

export const SCOPE_CONCLUSIONS = ['Within ASC 606', 'Partly within ASC 606', 'Outside ASC 606'] as const;
export const PATTERNS = ['Over time', 'Point in time', 'Material right'] as const;
export const PROGRESS_METHODS = ['Time elapsed', 'Input', 'Output', 'Not applicable'] as const;
/**
 * Assessment pending: the constraint applies to this variable amount and the facts needed to assess
 * it (order-level history, estimates) are not in the documents. It is neither a passed constraint nor
 * a full one, and a price with such a component is not Determined.
 */
export const CONSTRAINTS = ['n/a', 'Not constrained', 'Partially constrained', 'Fully constrained', 'Allocated to distinct periods (32-40)', 'Assessment pending'] as const;
/**
 * Where a row of the PO schedule stands. Identified: a performance obligation of this contract.
 * Provisional: an obligation of this contract whose separate identification rests on a stated
 * assumption. Both are counted and allocated to. Alternative scenario (a row that exists only under
 * a reading the draft did not adopt) and Future contract (separately priced optional goods or
 * services with no material right) are shown for reference and are not counted. There is no
 * "pending" classification: a promise the contract makes is always a counted row.
 */
export const PO_CLASSIFICATIONS = ['Identified', 'Provisional', 'Alternative scenario', 'Future contract'] as const;
export type PoClassification = (typeof PO_CLASSIFICATIONS)[number];
export const COUNTED_PO_CLASSIFICATIONS: readonly PoClassification[] = ['Identified', 'Provisional'];

/**
 * What the transaction price figure is. The figure is the sum of the included components that
 * have amounts, shown whenever there is one. Determined: fixed by the contract. Estimated: includes
 * an estimate of variable consideration. Partially quantified: the stated amounts are summed and a
 * component that belongs in the price has no amount yet. Pending allocation: the figure is the
 * arrangement's consideration, part of which belongs to a component under other guidance; the
 * ASC 606 share is not yet separated, so nothing is allocated to performance obligations until
 * the reviewer enters it. Without a total: Unit pricing only (rates without committed quantities,
 * shown as rates), No fixed minimum (all consideration depends on future usage or orders) and
 * Insufficient information (the pricing document is missing).
 */
export const TP_STATUSES = ['Determined', 'Estimated', 'Pending allocation', 'Partially quantified', 'Unit pricing only', 'No fixed minimum', 'Insufficient information'] as const;
export type TpStatus = (typeof TP_STATUSES)[number];
export const TP_STATUSES_WITH_TOTAL: readonly TpStatus[] = ['Determined', 'Estimated', 'Pending allocation', 'Partially quantified'];

/**
 * Open item tiers. Blocking: a contract document or fact is missing and no defensible provisional
 * conclusion can be reached without it; the item names it. Where a provisional conclusion was reached the
 * item is a Material judgment (the document could change it) or a Confirmation. Proof that an event
 * occurred, and documents for transactions not yet entered into, are Confirmations. Material judgment: a conclusion is drawn and a different answer would change the
 * amount or timing of revenue; the item names that alternative outcome. Confirmation: the
 * conclusion is expected to hold; a fact needs confirming or evidence needs filing.
 * Administrative: housekeeping that does not affect recognition.
 */
export const OPEN_ITEM_PRIORITIES = ['Blocking', 'Material judgment', 'Confirmation', 'Administrative'] as const;
export type OpenItemPriority = (typeof OPEN_ITEM_PRIORITIES)[number];

export const ALLOCATION_APPROACHES = [
  'Not required: one performance obligation',
  /** One counted row that stands for repeated identical deliveries: each delivery is its own obligation and takes an equal share. */
  'Equal allocation across identical obligations',
  'Relative standalone selling price',
  'Provisional: stated prices not validated',
  'Pending: standalone selling prices needed',
  'Allocation exception',
] as const;

export const Analysis = z.object({
  schema_version: z.literal('2.0'),
  contract: z.object({
    vendor: str.describe('The selling entity whose revenue this review covers, by name as the documents state it, not a defined term.'),
    customer: str.describe('The buyer, by name as the documents state it.'),
    arrangement_id: nstr,
    documents: z.array(z.object({ name: str, date: nstr, executed_evidence: str })),
    effective_date: nstr,
    stated_term: str,
    enforceable_term: str.describe(
      'The period of present enforceable rights and obligations under 606-10-25-3, with the provision it rests on; the stated term when no termination right shortens it.',
    ),
    renewal_terms: nstr,
    termination_terms: nstr,
    payment_terms: str,
    run_date: str,
  }),
  scope: z.object({
    conclusion: z.enum(SCOPE_CONCLUSIONS),
    status,
    customer_basis: str.describe('Whether the counterparty is a customer under 606-10-15-3, with evidence.'),
    basis: str.describe('The scope analysis: exceptions considered under 606-10-15-2 and why the arrangement is or is not within ASC 606.'),
    other_guidance: z
      .array(
        z.object({
          component: str.describe('The part of the arrangement outside ASC 606.'),
          guidance: str.describe('The Topic that applies, for example "ASC 842 (embedded lease)".'),
          basis: str,
          separation: str.describe('How consideration is separated and measured between this component and the ASC 606 components (606-10-15-4), or why that cannot yet be done.'),
          remaining_work: str.describe('The accounting this review does not perform for the component.'),
        }),
      )
      .describe('One entry per component outside ASC 606; empty when the whole arrangement is within ASC 606.'),
    assumption_ref: ref,
  }),
  step1: z.object({
    criteria: z
      .array(
        z.object({
          id: z.enum(['a', 'b', 'c', 'd', 'e']),
          label: str,
          conclusion: z.enum(['Met', 'Not met', 'Unclear']),
          status,
          evidence: str,
          precedera_note: str,
          assumption_ref: ref,
        }),
      )
      .min(5)
      .max(5),
    combination: z.object({ conclusion: z.enum(['Combined', 'Separate', 'n/a']), status, evidence: str, precedera_note: str }),
    modification: z.object({ present: z.boolean(), status, evidence: str, precedera_note: str }),
  }),
  promises: z.array(
    z.object({
      ref: str,
      description: str,
      source: str,
      capable_of_distinct: yesNoNa,
      capable_basis: str,
      distinct_in_context: yesNoNa,
      context_basis: str,
      immaterial_in_context: z.boolean(),
      po_ref: z.number().int().nullable().describe('The PO number this promise belongs to; null only for a promise outside ASC 606.'),
      not_in_po_reason: nstr.describe('Why po_ref is null; otherwise null.'),
    }),
  ),
  performance_obligations: z
    .array(
      z.object({
        po_number: z.number().int(),
        name: str,
        classification: z
          .enum(PO_CLASSIFICATIONS)
          .describe(
            'Identified or Provisional for every promise the contract makes (Provisional when its separate identification rests on a stated assumption); both are counted and allocated to. Alternative scenario: a row that exists only under a reading not adopted. Future contract: separately priced optional goods or services with no material right. The last two are not counted.',
          ),
        promise_refs: z.array(str),
        is_material_right: z.boolean(),
        series: z.enum(['Yes', 'No']),
        pattern: z.enum(PATTERNS).describe('Material right for an option that conveys a material right; otherwise the 25-27 conclusion. Always one of these: where a fact is open, the pattern the written terms best support, with status Conditional.'),
        progress_method: z
          .enum(PROGRESS_METHODS)
          .describe('For an over-time PO, the measure of progress: Time elapsed means even recognition over the period. Not applicable for point in time and material rights.'),
        measure_of_progress: str,
        period_start: nstr.describe('ISO date the documents or a stated assumption support, or null.'),
        period_start_driver: str,
        period_end: nstr.describe('ISO date the documents or a stated assumption support, or null.'),
        period_end_driver: str,
        status,
        occurrences: z
          .number()
          .int()
          .min(1)
          .nullable()
          .describe(
            'How many performance obligations the row stands for. For a good or service delivered repeatedly where each delivery is its own obligation: the number of deliveries the transaction price pays for (for example 20 for a quarterly data extract over a five-year price); null when the deliveries repeat but the documents do not establish how many the price covers (the mix depends on later orders or SOWs): the reviewer enters it. 1 for an obligation that is not repeated, and 1 for a single service provided over time, however many periods it runs or is priced for: the periods of one service are never a count of obligations (see priced_periods). One row covers all the occurrences: never one row per delivery.',
          ),
        priced_periods: z
          .number()
          .positive()
          .nullable()
          .describe(
            'For a service whose ssp is a price per period (an annual fee for hosted access): the number of those periods each occurrence is priced for under the transaction price (5 for an annual price under a five-year price); null when the documents do not establish it (the periods depend on later orders or SOWs): the reviewer enters it. 1 for everything else. The row is weighted by ssp × priced_periods × occurrences. It is a pricing quantity only: it never changes how many obligations the row stands for.',
          ),
        occurrence_note: str.describe('When the deliveries repeat, the cadence in a few words (for example "4 per annual data package"); when the price is per period, the period (for example "per contract year"); empty when occurrences and priced_periods are both 1.'),
        contract_unit: str.describe('The contract this obligation is allocated within, when the bundle holds more than one for allocation: a short name such as "Master agreement" or "Each Site order". Empty when every obligation belongs to one contract.'),
        ssp: z.number().nullable().describe('Standalone selling price of one occurrence (the whole obligation when occurrences is 1), or null.'),
        ssp_source: z
          .enum(['user_supplied', 'contract_stated', 'contract_derived'])
          .nullable()
          .describe('Where the ssp comes from. contract_stated: a price the contract itself states for this obligation. contract_derived: worked out from a contract price by the analysis (an even share of a price that covers several deliveries). user_supplied: given in the user facts.'),
        ssp_package: z
          .object({
            price: z.number().positive().describe('The price the contract states for the whole package.'),
            units: z.number().int().min(2).describe('The number of occurrences that price covers.'),
          })
          .nullable()
          .describe('Only when ssp_source is contract_derived: the contract price the ssp was derived from and how many occurrences it covers (an $11,000,000 annual package of 4 quarterly deliveries is price 11000000, units 4). The contract states the package price, not a price for one occurrence, so the workbook uses it as an order\'s consideration only for whole packages. null otherwise.'),
        source_citation: str,
        precedera_note: str,
        assumption_refs: z.array(str),
        over_time_test: z.object({
          a_simultaneous: criterion,
          b_asset_controlled: criterion,
          c_no_alt_use_and_right_to_payment: z.object({ conclusion: z.enum(['Yes / Yes', 'Yes / No', 'No', 'n/a']), basis: str }),
        }),
      }),
    )
    .describe('ASC 606 performance obligations; empty only when the arrangement is outside ASC 606.'),
  transaction_price: z.object({
    components: z.array(
      z.object({
        component: str,
        type: z.enum(['fixed', 'variable', 'financing', 'noncash', 'payable_to_customer']),
        amount: z
          .number()
          .nullable()
          .describe(
            'The amount included in the transaction price (for a partially constrained amount, the portion not constrained). For an excluded item, the stated amount for reference. null only when the documents and user facts give no number (a rate without a committed quantity, an amount not stated): never 0 for an amount that is not known, and never a unit price or rate.',
          ),
        rate: nstr.describe('For a rate or unit price without a committed quantity, the rate as short text (for example "$640 per pack"); null otherwise. A rate is never entered in amount.'),
        included_in_total: z.boolean(),
        constraint: z.enum(CONSTRAINTS).describe('For variable consideration, the constraint conclusion (606-10-32-11, 32-12), or the 32-40 allocation to the distinct periods it relates to; Assessment pending when the constraint applies and the estimate it needs is not in the documents; n/a otherwise.'),
        status,
        basis: str,
        precedera_note: str,
        assumption_ref: ref,
      }),
    ),
    asc606_share_established: z
      .boolean()
      .describe(
        'true when every included amount pays only for the ASC 606 performance obligations. false when any included amount also pays for a component under other guidance (a lease, a collaboration unit) and the ASC 606 share has not been separated: the workbook then shows the figure as arrangement consideration and allocates nothing until the reviewer enters the ASC 606 share. A gross amount can be fully known while its ASC 606 share is not.',
      ),
    status: z
      .enum(TP_STATUSES)
      .describe(
        'Describes the total, which is the sum of the included components that have amounts. Determined: fixed by the contract. Estimated: includes estimated variable consideration. Pending allocation: total consideration known, split between ASC 606 and other guidance not yet made. Partially quantified: stated amounts are summed; a component that belongs in the price has no amount yet. No total: Unit pricing only (rates without committed quantities), No fixed minimum (all consideration depends on future usage or orders), Insufficient information (pricing document missing).',
      ),
    total_note: str,
    contract_consideration: z
      .array(
        z.object({
          contract_unit: str.describe('A contract named in the obligations\' contract_unit, spelled the same way.'),
          amount: z.number().nullable().describe('The fixed consideration the documents state for that contract alone (an order form\'s committed fees), gross of any reduction not yet quantified. null when the documents state none (an order not yet placed, unit pricing). Never a sum of standalone selling prices.'),
          basis: str.describe('Where the amount is stated, and any reduction that belongs to this contract and is not yet in the amount.'),
        }),
      )
      .describe('One entry for each contract named in contract_unit when the obligations are allocated within more than one contract; empty otherwise.'),
    allocation: z.object({
      approach: z.enum(ALLOCATION_APPROACHES),
      basis: str.describe('Why this approach, including any allocation exception considered (606-10-32-36 through 32-41).'),
    }),
  }),
  other: z.object({
    principal_agent: z.object({ conclusion: str, status, basis: str }),
    material_right: z.object({ identified: z.boolean(), status, basis: str, assumption_ref: ref }),
    financing: z.object({
      conclusion: str.describe('Whether a significant financing component exists, per obligation where it matters (606-10-32-15 through 32-20).'),
      status,
      basis: str,
    }),
    contract_costs_340_40: z.object({ conclusion: str, basis: str, open_item_ref: nstr }),
    contract_balances: z.object({ conclusion: str, basis: str }),
    practical_expedients: str,
  }),
  assumptions: z.array(z.object({ ref: str, text: str, affects: str, resolve_by: str })),
  open_items: z.array(
    z.object({
      ref: str,
      text: str,
      affects: str,
      action: str,
      priority: z.enum(OPEN_ITEM_PRIORITIES),
      missing_document: str.describe(
        'For a Blocking item, the contract document or fact that is missing and without which no defensible provisional conclusion can be reached: the agreement an amendment amends, a referenced exhibit that alone sets price or scope, a withheld term the conclusion turns on. Empty for other tiers. Evidence that an event occurred (an effective date, closing, delivery, go-live, acceptance) and documents for transactions not yet entered into are not Blocking: those items are Confirmations, or Material judgments where they could change a conclusion reached.',
      ),
      alternative_outcome: str.describe(
        'For a Material judgment item, the different accounting outcome if the judgment goes the other way, stated concretely (for example "over time instead of point in time" or "price falls by the $10M anniversary fee"). Empty for other tiers. An item with no nameable alternative outcome is a Confirmation.',
      ),
    }),
  ),
  library_references: z
    .array(
      z.object({
        entry_id: str.describe('ID of a retrieved library entry, exactly as in its passage heading (for example REV-123).'),
        conclusion: str.describe('The conclusion in this analysis the entry supports, named by its place (for example "PO 2 distinctness" or "Usage fee constraint").'),
      }),
    )
    .describe('One row per retrieved library entry relied on and the conclusion it supports. Empty when no entries were retrieved or none was relied on. This is the only place entry IDs appear.'),
  evidence_quotes: z.array(EvidenceQuoteSchema),
});
export type Analysis = z.infer<typeof Analysis>;
export type PerformanceObligation = Analysis['performance_obligations'][number];

export const REVIEW_RESPONSES = ['Applied', 'Partly applied', 'Not applied'] as const;
export const ReviewResponse = z.object({
  finding: z.number().int().describe('The finding number in REVIEWER CORRECTIONS.'),
  response: z.enum(REVIEW_RESPONSES),
  reason: str.describe('One sentence; required when the finding was not applied or only partly applied.'),
});
export type ReviewResponse = z.infer<typeof ReviewResponse>;
/** The Reviser returns the full analysis plus a response to each finding. */
export const RevisedAnalysis = Analysis.extend({ review_responses: z.array(ReviewResponse) });
/**
 * What the Reviser normally returns: a response to each finding and only the top-level sections it
 * changed, each written out in full. A section it leaves out stays exactly as drafted.
 */
export const RevisedSections = Analysis.partial().extend({ review_responses: z.array(ReviewResponse) });
export type RevisedSections = z.infer<typeof RevisedSections>;
/** The sections a revision can replace, in the order they appear in the analysis. */
export const REVISABLE_SECTIONS = ['contract', 'scope', 'step1', 'promises', 'performance_obligations', 'transaction_price', 'other', 'assumptions', 'open_items', 'library_references', 'evidence_quotes'] as const;

/** JSON Schema for a model, from zod: no $schema line and no integer range noise. */
export function modelJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const out = z.toJSONSchema(schema, { target: 'draft-2020-12' }) as Record<string, unknown>;
  delete out.$schema;
  const strip = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(strip);
    if (!node || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (o.type === 'integer' && o.minimum === Number.MIN_SAFE_INTEGER) delete o.minimum;
    if (o.type === 'integer' && o.maximum === Number.MAX_SAFE_INTEGER) delete o.maximum;
    Object.values(o).forEach(strip);
  };
  strip(out);
  return out;
}

export const ANALYSIS_JSON_SCHEMA = modelJsonSchema(Analysis);
export const REVISED_ANALYSIS_JSON_SCHEMA = modelJsonSchema(RevisedAnalysis);
export const REVISED_SECTIONS_JSON_SCHEMA = modelJsonSchema(RevisedSections);

// ---- Reviewer ----------------------------------------------------------------------------

export const REVIEW_CATEGORIES = [
  'scope',
  'fact_contradiction',
  'misapplied_guidance',
  'unsupported_assumption',
  'library_conflict',
  'internal_inconsistency',
  'calculation_error',
  'coverage_gap',
  'citation',
  'format',
] as const;

export const ReviewFinding = z.object({
  severity: z.enum(['critical', 'minor']),
  category: z.enum(REVIEW_CATEGORIES),
  location: str,
  finding: str,
  fix: str,
});
export type ReviewFinding = z.infer<typeof ReviewFinding>;

/** The Reviewer's own reading of the sources, written before its findings to limit anchoring on the draft. */
export const INDEPENDENT_SUMMARY_FIELDS = ['scope', 'enforceable_term', 'performance_obligations', 'transaction_price', 'recognition_patterns'] as const;
export const IndependentSummary = z.object(Object.fromEntries(INDEPENDENT_SUMMARY_FIELDS.map((k) => [k, str])) as Record<(typeof INDEPENDENT_SUMMARY_FIELDS)[number], typeof str>);
export type IndependentSummary = z.infer<typeof IndependentSummary>;

export const ReviewOutcome = z.object({
  parse_ok: z.boolean(),
  independent_summary: IndependentSummary.nullable().optional(),
  status: z.enum(['no_findings', 'findings', 'review_failed']),
  findings: z.array(ReviewFinding),
  corrections: str,
  report: str,
});
export type ReviewOutcome = z.infer<typeof ReviewOutcome>;

export const REVIEW_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['independent_summary', 'has_critical', 'findings'],
  properties: {
    independent_summary: {
      type: 'object',
      additionalProperties: false,
      required: [...INDEPENDENT_SUMMARY_FIELDS],
      description: 'Your own determination from the sources, written before the findings and without relying on the draft.',
      properties: Object.fromEntries(INDEPENDENT_SUMMARY_FIELDS.map((k) => [k, { type: 'string' }])),
    },
    has_critical: { type: 'boolean' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'category', 'location', 'finding', 'fix'],
        properties: {
          severity: { type: 'string', enum: ['critical', 'minor'] },
          category: { type: 'string', enum: [...REVIEW_CATEGORIES] },
          location: { type: 'string' },
          finding: { type: 'string' },
          fix: { type: 'string' },
        },
      },
    },
  },
};

// ---- Quote checks and the final result ----------------------------------------------------

export const QuoteCheckSchema = z.object({
  ref: str,
  document: str,
  quote: str,
  status: z.enum(['verified', 'not_found']),
  location: str,
  matchedDocument: str.optional(),
});

/**
 * How guidance lookup went. off: not run (no account, box unticked or no inquiries).
 * none_needed: the drafter found no issue that needed a search. no_results: searches ran but no
 * entry was fetched. partial: some searches or fetches failed but entries were used. failed: the
 * lookup stopped before any entry was used. used: entries were fetched and used.
 */
export const GUIDANCE_STATUSES = ['off', 'none_needed', 'no_results', 'partial', 'failed', 'used'] as const;

export const GuidanceQueryLog = z.object({
  issue: str,
  /** 'reviewer' for a search the reviewer asked for; absent for the searches drafted before the analysis. */
  requested_by: z.enum(['reviewer']).optional(),
  /** Family searched; absent in runs saved before families other than REV could be searched. */
  family: str.optional(),
  query: str,
  ok: z.boolean(),
  candidates: z.array(str),
  selected: z.array(str),
  error: str.optional(),
});

export const GuidanceSummary = z.object({
  used: z.boolean(),
  /** Optional in runs saved before December 2026; derived on load. */
  status: z.enum(GUIDANCE_STATUSES).optional(),
  /** Why guidance did not run or stopped, shown to the user. */
  notice: str.optional(),
  searches: z.number().int(),
  searches_failed: z.number().int().optional(),
  fetch_calls: z.number().int(),
  entries_fetched: z.number().int(),
  entry_ids: z.array(str).optional(),
  /** Fetched entries with their titles, for the workbook's technical references. */
  entries: z.array(z.object({ id: str, family: str, title: str })).optional(),
  /** Library version the server declared on its responses, when it gave one. */
  library_version: str.optional(),
  duplicates_removed: z.number().int().optional(),
  duration_ms: z.number().optional(),
  queries: z.array(GuidanceQueryLog).optional(),
  coverage_report: str,
  account: str.optional(),
});
export type GuidanceSummary = z.infer<typeof GuidanceSummary>;

/** A deterministic check on the analysis: errors are mechanical contradictions; warnings need a look. */
export const AutomatedCheck = z.object({
  severity: z.enum(['error', 'warning']),
  code: str,
  location: str,
  message: str,
});
export type AutomatedCheck = z.infer<typeof AutomatedCheck>;

export const ContractReviewResult = z.object({
  schema_version: z.literal('2.0'),
  analysis: Analysis,
  executive_summary: str,
  quote_checks: z.array(QuoteCheckSchema),
  review: z.object({
    status: z.enum(['no_findings', 'findings', 'review_failed']),
    revised: z.boolean(),
    report: str,
    /** The Reviser's response to each finding (for debugging and evaluation; not in the workbook). */
    responses: z.array(ReviewResponse).optional(),
  }),
  guidance: GuidanceSummary,
  /** Checks still failing on the final analysis. */
  checks: z.array(AutomatedCheck).optional(),
  notes: z.array(str),
});
export type ContractReviewResult = z.infer<typeof ContractReviewResult>;
