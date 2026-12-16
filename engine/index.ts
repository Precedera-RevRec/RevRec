// Public surface of the accounting engine. No Electron or Node-only APIs live here:
// bytes and text in, JSON and file buffers out.

import { contractReview } from './workflows/contract-review';
import type { Workflow } from './workflow';

export * from './errors';
export * from './model';
export * from './json';
export * from './guidance';
export * from './quotes';
export * from './workflow';
export * from './runner';
export { extractDocument, joinDocuments, ExtractionError, kindOf, ACCEPTED_EXTENSIONS } from './extract';
export type { DocumentText, TextSegment } from './extract';
export { contractReview };
export type { ContractReviewResult } from './workflows/contract-review/schemas';

/** Workflows compiled into the app. Add a new one here after creating its folder under workflows/. */
export const WORKFLOWS: Workflow[] = [contractReview as Workflow];

export function getWorkflow(id: string): Workflow | undefined {
  return WORKFLOWS.find((w) => w.id === id);
}
