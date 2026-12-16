// Builds each step's prompt from prompt-text.ts. Instructions go in the system message; documents,
// facts, retrieved guidance and earlier model output go in the user message, each inside its own
// tags, so outside content never sits among the instructions.

import * as T from './prompt-text';
import { ANALYSIS_JSON_SCHEMA, REVISED_ANALYSIS_JSON_SCHEMA, REVISED_SECTIONS_JSON_SCHEMA } from './schemas';

export { EVIDENCE_QUOTES_INSTRUCTION, GUIDANCE_NOT_USED, ISSUE_LIST_NOT_USED, NO_CHECK_ISSUES, NO_ENTRIES_RETRIEVED, NO_SEARCHES_NEEDED, VENDOR_INSTRUCTION } from './prompt-text';

/** Fills {{name}} slots. Throws on a missing value so a prompt never goes out half-filled. */
export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{([a-zA-Z]+)\}\}/g, (_m, name: string) => {
    const v = vars[name];
    if (v === undefined) throw new Error(`Prompt slot {{${name}}} has no value`);
    return v;
  });
}

/** Compact JSON with one-space indents (the form the schema has always been sent in). */
export function pyJsonDumps(obj: unknown): string {
  return JSON.stringify(obj, null, 1);
}

const SCHEMA_TEXT = pyJsonDumps(ANALYSIS_JSON_SCHEMA);
const REVISED_SCHEMA_TEXT = pyJsonDumps(REVISED_ANALYSIS_JSON_SCHEMA);
const REVISED_SECTIONS_SCHEMA_TEXT = pyJsonDumps(REVISED_SECTIONS_JSON_SCHEMA);

export interface PromptPair {
  system: string;
  user: string;
}

export function extractorPrompt(v: { contractText: string; userFacts: string }): PromptPair {
  return { system: T.EXTRACTOR_SYSTEM, user: fill(T.EXTRACTOR_USER, v) };
}

export function queryDrafterPrompt(v: { userFacts: string; formattedFacts: string; contractText: string }): PromptPair {
  return { system: T.QUERY_DRAFTER_SYSTEM, user: fill(T.QUERY_DRAFTER_USER, v) };
}

export function entrySelectorPrompt(v: { formattedFacts: string; shortlistsText: string }): PromptPair {
  return { system: T.ENTRY_SELECTOR_SYSTEM, user: fill(T.ENTRY_SELECTOR_USER, v) };
}

export function analyzerPrompt(v: {
  currentDate: string;
  contractText: string;
  extractedFactsJson: string;
  userFacts: string;
  retrievedGuidance: string;
}): PromptPair {
  return {
    system: fill(T.ANALYZER_SYSTEM, { currentDate: v.currentDate, analysisSchema: SCHEMA_TEXT }),
    user: fill(T.ANALYZER_USER, v),
  };
}

export function schemaFixPrompt(v: { validationErrors: string; failedJson: string; revision?: boolean }): PromptPair {
  return {
    system: fill(T.SCHEMA_FIX_SYSTEM, { analysisSchema: v.revision ? REVISED_SCHEMA_TEXT : SCHEMA_TEXT }),
    user: fill(T.SCHEMA_FIX_USER, { validationErrors: v.validationErrors, failedJson: v.failedJson }),
  };
}

/** The corrections for mechanical contradictions the automated checks still find after revision. */
export function checkRepairPrompt(v: { checkErrors: string; draftJson: string }): PromptPair {
  return { system: fill(T.CHECK_REPAIR_SYSTEM, { analysisSchema: SCHEMA_TEXT }), user: fill(T.CHECK_REPAIR_USER, v) };
}

export function reviewerRequestsPrompt(v: { formattedFacts: string; retrievedEntries: string; draftJson: string }): PromptPair {
  return { system: T.REVIEWER_REQUESTS_SYSTEM, user: fill(T.REVIEWER_REQUESTS_USER, v) };
}

export function reviewerPrompt(v: {
  retrievedGuidance: string;
  issueList: string;
  userFacts: string;
  formattedFacts: string;
  contractText: string;
  automatedChecks: string;
  draftJson: string;
}): PromptPair {
  return { system: T.REVIEWER_SYSTEM, user: fill(T.REVIEWER_USER, v) };
}

export function reviserPrompt(v: {
  currentDate: string;
  retrievedGuidance: string;
  userFacts: string;
  formattedFacts: string;
  contractText: string;
  corrections: string;
  draftJson: string;
  /** The fallback: ask for the whole analysis instead of the changed sections. */
  full?: boolean;
}): PromptPair {
  const { full, ...vars } = v;
  return {
    system: fill(T.REVISER_SYSTEM, {
      currentDate: v.currentDate,
      outputRule: full ? T.REVISER_OUTPUT_FULL : T.REVISER_OUTPUT_SECTIONS,
      carryRule: full ? '' : T.REVISER_CARRY_SECTIONS,
      quotesRule: full ? '' : T.REVISER_QUOTES_SECTIONS,
      analysisSchema: full ? REVISED_SCHEMA_TEXT : REVISED_SECTIONS_SCHEMA_TEXT,
    }),
    user: fill(T.REVISER_USER, vars),
  };
}

export function summaryWriterPrompt(v: { computed: string; finalJson: string }): PromptPair {
  return { system: T.SUMMARY_WRITER_SYSTEM, user: fill(T.SUMMARY_WRITER_USER, v) };
}
