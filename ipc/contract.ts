// The typed contract between the renderer and the main process. Plain data only: no secrets
// ever cross it (keys go in once, from a password field, and only their last four characters
// come back).

import type { WorkflowDescriptor } from '../engine/workflow';

export type ProviderKindName = 'openai-api-key' | 'anthropic' | 'gemini' | 'openai-compatible';

export interface ProviderSummary {
  instanceId: string;
  kind: ProviderKindName | 'chatgpt-plan';
  label: string;
  keyHint?: string;
  baseUrl?: string;
  available: boolean;
}

export interface ModelOption {
  id: string;
  label: string;
  tested: boolean;
  contextLimit?: number;
}

export interface ModelChoice {
  source: string;
  model: string;
}

export interface Selection {
  analyze?: ModelChoice;
  review?: ModelChoice;
}

export interface ChatGPTStatusDto {
  signedIn: boolean;
  email?: string;
  planEnabled: boolean;
  showWelcome: boolean;
  accounts: { sub: string; email?: string; active: boolean; signedIn: boolean }[];
}

export interface PrecederaStatusDto {
  connected: boolean;
  mode?: 'oauth' | 'api_key';
  email?: string;
  pendingSignIn: boolean;
  guidanceEnabled: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  license: string;
  firstRunDone: boolean;
  storeBuild: boolean;
}

export type ExternalLink = 'privacy' | 'support' | 'report-problem' | 'chatgpt-usage' | 'chatgpt-settings' | 'precedera-purchase' | 'precedera-account' | 'source';

export interface IntakeFile {
  name: string;
  data: Uint8Array;
}

export interface IntakeResult {
  intakeId: string;
  documents: { name: string; kind: 'pdf' | 'docx'; pages: number; characters: number }[];
  errors: { name: string; message: string; code: string }[];
}

/** One line of the pre-run disclosure. `warn` lines are notices the user should not miss. */
export interface DisclosureLine {
  text: string;
  tone?: 'warn';
  /** A link that ends the line: `label` is the link text, `rest` follows it. */
  link?: { label: string; rest: string; action: 'connect-precedera' | 'precedera-purchase' };
}

export interface Disclosure {
  /** Plain sentences naming who receives what. Shown before each run. */
  lines: DisclosureLine[];
  ready: boolean;
  problem?: string;
}

export interface StartRunInput {
  intakeId: string;
  workflowId: string;
  fields: Record<string, string>;
  selection: Selection;
  useGuidance: boolean;
}

export type RunStepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';

export interface RunProgressDto {
  runId: string;
  stepId: string;
  status?: RunStepStatus;
  note?: string;
}

export interface RunSummaryDto {
  id: string;
  title: string;
  createdAt: string;
  status: 'running' | 'failed' | 'completed' | 'cancelled';
  sample: boolean;
  documents: string[];
  provider?: string;
}

/** Supported, Conditional, Unresolved or Not applicable. */
export type ConclusionStatus = string;

export interface RunPreviewDto {
  executiveSummary: string;
  scope: {
    conclusion: string;
    status: ConclusionStatus;
    customerBasis: string;
    basis: string;
    otherGuidance: { component: string; guidance: string; basis: string; separation: string; remainingWork: string }[];
  };
  /** How many conclusions carry each status, across scope, Step 1, POs, price components and other. */
  statusCounts: Record<string, number>;
  /** Empty for runs saved before the vendor field existed. */
  vendor: string;
  arrangementId: string | null;
  statedTerm: string;
  /** The enforceable term under 606-10-25-3. */
  enforceableTerm: string;
  effectiveDate: string | null;
  renewalTerms: string | null;
  terminationTerms: string | null;
  paymentTerms: string;
  documents: { name: string; date: string | null; executedEvidence: string }[];
  performanceObligations: {
    poNumber: number;
    name: string;
    /** Identified, Provisional, Alternative scenario or Future contract. Only the first two are counted. */
    classification: string;
    counted: boolean;
    /** Number of deliveries the row covers; 1 unless the same thing is delivered repeatedly; null when repeated and the count is not established. */
    occurrences: number | null;
    occurrenceNote: string;
    pattern: string;
    progressMethod: string;
    measureOfProgress: string;
    status: ConclusionStatus;
    periodStart: string | null;
    periodEnd: string | null;
    ssp: number | null;
    sspSource: string | null;
    /** The amount the workbook allocates to this PO, when it can be computed. */
    allocated: number | null;
    sourceCitation: string;
    precederaNote: string;
  }[];
  transactionPrice: {
    /** Determined, Estimated, Pending allocation, or a status without a total. */
    status: string;
    /** The transaction price, or null when its status carries no total. */
    total: number | null;
    /** True while the figure is the whole arrangement's consideration and the ASC 606 share is not separated. */
    pendingSplit: boolean;
    /** Sum of the included components that have amounts; a subtotal when total is null. */
    quantified: number;
    totalNote: string;
    components: {
      component: string;
      type: string;
      amount: number | null;
      /** A rate or unit price without a committed quantity, as text. */
      rate: string | null;
      includedInTotal: boolean;
      constraint: string;
      status: ConclusionStatus;
      basis: string;
      assumptionRef: string | null;
    }[];
    allocation: { approach: string; basis: string; provisional: boolean };
  };
  materialRight: { identified: boolean; status: ConclusionStatus; basis: string };
  financing: { conclusion: string; status: ConclusionStatus; basis: string };
  /** Consistency checks still failing on the final draft. */
  /** `where` names the tab and item in the reader's terms; `location` is the path in the analysis, kept for support. */
  checks: { severity: 'error' | 'warning'; code: string; location: string; where: string; message: string }[];
  assumptions: { ref: string; text: string; affects: string; resolveBy: string }[];
  openItems: { ref: string; text: string; affects: string; action: string; priority: string; alternativeOutcome: string; missingDocument: string }[];
  /** The draft's Precedera notes, in workbook order: Step 1, performance obligations, transaction price. */
  guidanceNotes: { area: string; topic: string; note: string }[];
  /** `document` is the name the model gave; `matchedDocument` is the file the quote was found in. */
  quoteChecks: { ref: string; document: string; matchedDocument?: string; quote: string; status: 'verified' | 'not_found'; location: string }[];
}

export interface RunDetailDto extends RunSummaryDto {
  workflowId: string;
  steps: Record<string, { status: RunStepStatus; notes?: string[]; error?: string }>;
  error?: { kind: string; message: string; stepId?: string; suggestSwitch: boolean };
  result?: {
    customer: string;
    performanceObligations: number;
    quotesVerified: number;
    quotesTotal: number;
    reviewStatus: string;
    guidance: {
      used: boolean;
      /** off, none_needed, no_results, partial, failed or used. */
      status: string;
      notice?: string;
      searches: number;
      searchesFailed: number;
      fetchCalls: number;
      entries: number;
      account?: string;
      libraryVersion?: string;
      queries: { issue: string; family: string; byReviewer?: boolean; query: string; ok: boolean; candidates: number; selected: string[] }[];
    };
    preview?: RunPreviewDto;
  };
  usage?: { inquiriesUsed: number; account?: string };
  formatWarning?: string;
}

export interface RevRecApi {
  app: {
    info(): Promise<AppInfo>;
    completeFirstRun(): Promise<void>;
    open(link: ExternalLink): Promise<void>;
  };
  providers: {
    list(): Promise<ProviderSummary[]>;
    add(input: { kind: ProviderKindName; label?: string; key: string; baseUrl?: string }): Promise<ProviderSummary>;
    remove(instanceId: string): Promise<void>;
    test(instanceId: string): Promise<{ ok: boolean; message: string }>;
    models(source: string): Promise<ModelOption[]>;
    presets(): Promise<{ id: string; label: string; baseUrl: string }[]>;
    selection(): Promise<Selection>;
    setSelection(sel: Selection): Promise<Selection>;
  };
  chatgpt: {
    status(): Promise<ChatGPTStatusDto>;
    signIn(opts?: { addAccount?: boolean; reconsent?: boolean }): Promise<{ ok: boolean; message?: string; planEnabled?: boolean }>;
    cancelSignIn(): Promise<void>;
    signOut(): Promise<{ revoked: boolean }>;
    welcomeShown(): Promise<void>;
  };
  precedera: {
    status(): Promise<PrecederaStatusDto>;
    connect(): Promise<{ ok: boolean; message?: string }>;
    completeWithUrl(url: string): Promise<{ ok: boolean; message?: string }>;
    cancel(): Promise<void>;
    disconnect(): Promise<{ authServerRevoked: boolean; serverRevoked: boolean }>;
    setApiKey(key: string | null): Promise<void>;
    setGuidanceEnabled(enabled: boolean): Promise<void>;
    /** The account's balance line from the library (a free call); also confirms the sign-in works. */
    account(): Promise<{ ok: boolean; account?: string; inquiriesAvailable?: boolean; message?: string }>;
  };
  workflows: {
    list(): Promise<WorkflowDescriptor[]>;
  };
  runs: {
    pickFiles(): Promise<IntakeFile[]>;
    intake(files: IntakeFile[]): Promise<IntakeResult>;
    disclose(selection: Selection, useGuidance: boolean): Promise<Disclosure>;
    start(input: StartRunInput): Promise<{ runId: string }>;
    resume(runId: string, selection?: Selection): Promise<void>;
    cancel(runId: string): Promise<void>;
    list(): Promise<RunSummaryDto[]>;
    get(runId: string): Promise<RunDetailDto | undefined>;
    saveWorkbook(runId: string): Promise<{ saved: boolean; path?: string; message?: string }>;
    remove(runId: string): Promise<void>;
    onProgress(cb: (e: RunProgressDto) => void): () => void;
  };
}

/** Channel names: one per method, "<group>:<method>". */
export const PROGRESS_CHANNEL = 'runs:progress';

export type { WorkflowDescriptor };
