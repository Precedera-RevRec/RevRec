// Contract review, the first Workflow. Drop in a contract bundle; get back the revenue
// recognition checklist.

import type { Workflow, WorkflowInputs } from '../../workflow';
import { renderFiles } from './render';
import { reviserPrompt } from './prompts';
import { ContractReviewResult, MAX_ENTRIES, MAX_REVIEWER_SEARCHES, PER_REVIEWER_SEARCH, type GuidanceSummary } from './schemas';
import { upgradeResult } from './upgrade';
import { CONTRACT_REVIEW_STEPS, contractText, type GuidanceOut, type ReviewerPull, type ReviseOut, type VerifyOut } from './steps';
import type { ReviewOutcome } from './schemas';

/**
 * Prompt text beyond the contract and user facts in the largest call, the Reviser: its instructions
 * and schema (measured), plus allowances for the structured facts, up to MAX_ENTRIES library entries
 * (about 3,100 characters each, 3,300 at most, plus headings), the reviewer's findings and the draft
 * (the bundled sample's draft is about 24,000 characters). Used only for the pre-send context check.
 */
const ALLOWANCE = { facts: 20_000, perEntry: 4_000, findings: 10_000, draft: 70_000 };
const reviserTemplate = reviserPrompt({ currentDate: '2026-01-01', retrievedGuidance: '', userFacts: '', formattedFacts: '', contractText: '', corrections: '', draftJson: '' });
export const LARGEST_CALL_OVERHEAD_CHARS =
  reviserTemplate.system.length + reviserTemplate.user.length + ALLOWANCE.facts + (MAX_ENTRIES + MAX_REVIEWER_SEARCHES * PER_REVIEWER_SEARCH) * ALLOWANCE.perEntry + ALLOWANCE.findings + ALLOWANCE.draft;

function finalize(outputs: Record<string, unknown>): ContractReviewResult {
  const verify = outputs.verify as VerifyOut;
  const review = outputs.review as ReviewOutcome | undefined;
  const revise = outputs.revise as ReviseOut | undefined;
  const g = outputs['assemble-guidance'] as GuidanceOut | undefined;
  const pulled = (outputs.review as { pulled?: ReviewerPull } | undefined)?.pulled;
  const summary = (outputs.summary as { executive_summary: string }).executive_summary;
  const guidance: GuidanceSummary = g
    ? {
        used: g.status === 'used' || g.status === 'partial' || !!pulled?.entry_ids.length,
        status: g.status,
        notice: g.notice,
        searches: g.searches + (pulled?.searches ?? 0),
        searches_failed: g.searches_failed + (pulled?.searches_failed ?? 0),
        fetch_calls: g.fetch_calls + (pulled?.fetch_calls ?? 0),
        entries_fetched: g.chunk_count + (pulled?.entry_ids.length ?? 0),
        entry_ids: [...g.entry_ids, ...(pulled?.entry_ids ?? [])],
        duplicates_removed: g.duplicates_removed,
        duration_ms: g.duration_ms,
        queries: [...g.queries, ...(pulled?.queries ?? [])],
        entries: [...(g.entries ?? []), ...(pulled?.entries ?? [])],
        library_version: g.library_version,
        coverage_report: g.coverage_report,
        account: pulled?.account ?? g.account,
      }
    : { used: false, status: 'off', searches: 0, fetch_calls: 0, entries_fetched: 0, coverage_report: '' };
  const notes: string[] = [];
  if (verify.normalized) notes.push(`normalized_fields=${verify.normalized}`);
  if (revise?.note) notes.push(revise.note);
  return {
    schema_version: '2.0',
    analysis: verify.analysis,
    executive_summary: summary,
    quote_checks: verify.quote_checks,
    review: {
      status: review?.status ?? 'review_failed',
      revised: !!revise?.revised,
      report: review?.report ?? '',
      responses: revise?.responses ?? [],
    },
    guidance,
    checks: verify.checks,
    notes,
  };
}

export const contractReview: Workflow<ContractReviewResult> = {
  id: 'contract-review',
  title: 'Contract review',
  description:
    'Reviews a customer contract bundle under ASC 606 and drafts the revenue recognition checklist as an Excel workbook: scope, promises, performance obligations, timing and period, transaction price and allocation, assumptions and open items, with a verified contract quote behind each conclusion.',
  inputs: {
    files: {
      accept: ['.pdf', '.docx'],
      multiple: true,
      maxFiles: 10,
      label: 'Contract documents',
      help: 'The master agreement, order forms, SOWs and amendments for one arrangement. PDF with a text layer, or Word (.docx).',
    },
    fields: [
      {
        id: 'user_facts',
        label: 'Facts not in the documents (optional)',
        kind: 'paragraph',
        required: false,
        placeholder: 'For example: standalone selling prices, the customer\'s credit history, or the date access was provisioned.',
        help: 'Kept separate from document facts and cited as "User-supplied".',
      },
      { id: 'current_date', label: 'Review date', kind: 'date', required: true },
    ],
  },
  steps: CONTRACT_REVIEW_STEPS,
  capabilities: { guidanceSearch: true, reviewPass: true },
  outputSchema: ContractReviewResult,
  upgrade: upgradeResult,
  finalize: (outputs) => finalize(outputs),
  render: (final) => renderFiles(final),
  largestPromptChars: (inputs: WorkflowInputs) => contractText({ inputs }).length + (inputs.fields.user_facts ?? '').length + LARGEST_CALL_OVERHEAD_CHARS,
};

export { ContractReviewResult } from './schemas';
export { renderWorkbook, workbookFileName } from './render';
