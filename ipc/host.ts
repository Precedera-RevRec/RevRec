// Host services behind the IPC handlers: providers, sign-ins, intake, runs and saving.
// Written against injected dependencies so it can be tested without Electron.

import { randomBytes, randomUUID } from 'node:crypto';
import {
  ExtractionError,
  describeGuidanceFailure,
  describeModelError,
  isGuidanceError,
  isProxyError,
  extractDocument,
  getWorkflow,
  isModelError,
  prepareResume,
  runWorkflow,
  suggestsProviderSwitch,
  describeWorkflow,
  WORKFLOWS,
  type DocumentText,
  type ModelClient,
  type RunRecord,
} from '../engine';
import type { ContractReviewResult } from '../engine/workflows/contract-review/schemas';
import { upgradeResult } from '../engine/workflows/contract-review/upgrade';
import { allocatedAmounts, allocationIsProvisional, countedObligations, describeCheckLocation, quantifiedSubtotal, splitPending, transactionPriceTotal } from '../engine/workflows/contract-review/checks';
import { COUNTED_PO_CLASSIFICATIONS } from '../engine/workflows/contract-review/schemas';
import { GaapMcpClient } from '../knowledge/gaap-mcp';
import { inquiriesAvailable } from '../knowledge/parse';
import {
  COMPATIBLE_PRESETS,
  PROVIDER_LABELS,
  asModelClient,
  createKeyProvider,
  createPlanProvider,
  keyHint,
  validateBaseUrl,
  type KeyProviderConfig,
  type ModelProvider,
  type ProviderDeps,
} from '../providers';
import type { ChatGPTAuth } from '../auth/chatgpt';
import { SignInError } from '../auth/chatgpt';
import type { CredentialStore } from '../auth/credential-store';
import type { PrecederaAuth } from '../auth/precedera';
import type { Settings } from '../auth/settings';
import type { RunStore } from '../history/run-store';
import { summarize } from '../history/run-store';
import type {
  Disclosure,
  DisclosureLine,
  IntakeFile,
  IntakeResult,
  ModelOption,
  ProviderKindName,
  ProviderSummary,
  RunDetailDto,
  RunProgressDto,
  RunSummaryDto,
  Selection,
  StartRunInput,
} from './contract';

export const PLAN_SOURCE = 'chatgpt-plan';
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const INTAKE_TTL_MS = 60 * 60_000;
const MAX_BUILT_CACHE = 5;

/** The draft's Precedera notes, in the order the workbook shows them, without empty ones. */
/** Counts each conclusion status across the draft, for the results screen. */
function statusCounts(a: ContractReviewResult['analysis']): Record<string, number> {
  const all = [
    a.scope.status,
    ...a.step1.criteria.map((c) => c.status),
    a.step1.combination.status,
    a.step1.modification.status,
    ...a.performance_obligations.map((p) => p.status),
    ...a.transaction_price.components.map((c) => c.status),
    a.other.principal_agent.status,
    a.other.material_right.status,
    a.other.financing.status,
  ];
  const out: Record<string, number> = {};
  for (const s of all) out[s] = (out[s] ?? 0) + 1;
  return out;
}

function guidanceNotes(a: ContractReviewResult['analysis']): { area: string; topic: string; note: string }[] {
  const notes = [
    ...a.step1.criteria.map((c) => ({ area: 'Step 1: the contract', topic: `(${c.id}) ${c.label}`, note: c.precedera_note })),
    { area: 'Step 1: the contract', topic: 'Contract combination (606-10-25-9)', note: a.step1.combination.precedera_note },
    { area: 'Step 1: the contract', topic: 'Contract modification (606-10-25-10)', note: a.step1.modification.precedera_note },
    ...a.performance_obligations.map((po) => ({ area: 'Performance obligations', topic: `PO ${po.po_number}: ${po.name}`, note: po.precedera_note })),
    ...a.transaction_price.components.map((c) => ({ area: 'Transaction price', topic: c.component, note: c.precedera_note })),
  ];
  return notes.map((n) => ({ ...n, note: n.note.trim() })).filter((n) => n.note);
}

export interface TestedModel {
  provider: string;
  model: string;
}

export interface HostDeps {
  settings: Settings;
  store: CredentialStore;
  runs: RunStore;
  chatgpt: ChatGPTAuth;
  precedera: PrecederaAuth;
  appVersion: string;
  testedModels: TestedModel[];
  emit: (e: RunProgressDto) => void;
  saveFile: (defaultName: string, data: Uint8Array) => Promise<{ saved: boolean; path?: string }>;
  providerDeps?: ProviderDeps;
  /** fetch for the GAAP MCP client; the Electron host passes its system-proxy-aware fetch. */
  guidanceFetch?: typeof fetch;
  now?: () => Date;
}

const apiKeyKey = (id: string) => `apikey:${id}`;
const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export class Host {
  private intakes = new Map<string, { docs: DocumentText[]; at: number }>();
  private active = new Map<string, AbortController>();
  /** Workbooks built at the end of a run, ready to save. Rebuilt from the run record when absent. */
  private built = new Map<string, { fileName: string; data: Uint8Array }>();
  /** The last account check, so the pre-run disclosure does not call the library on every change. */
  private accountCheck?: { key: string; at: number; result: Promise<{ ok: boolean; account?: string; inquiriesAvailable?: boolean; message?: string }> };

  constructor(private d: HostDeps) {}

  private now() {
    return this.d.now?.() ?? new Date();
  }

  // ---- providers ---------------------------------------------------------------------------

  async listProviders(): Promise<ProviderSummary[]> {
    const s = this.d.settings.get();
    const plan = await this.d.chatgpt.status();
    const out: ProviderSummary[] = [];
    if (plan.signedIn) out.push({ instanceId: PLAN_SOURCE, kind: 'chatgpt-plan', label: plan.email ? `ChatGPT plan (${plan.email})` : 'ChatGPT plan', available: plan.planEnabled });
    for (const p of s.providers) out.push({ instanceId: p.instanceId, kind: p.kind, label: p.label, keyHint: p.keyHint, baseUrl: p.baseUrl, available: p.hasKey || p.kind === 'openai-compatible' });
    return out;
  }

  async addProvider(input: { kind: ProviderKindName; label?: string; key: string; baseUrl?: string }): Promise<ProviderSummary> {
    const key = input.key.trim();
    if (input.kind !== 'openai-compatible' && !key) throw new Error('Enter an API key.');
    if (/\s/.test(key)) throw new Error('The key contains spaces. Paste it again.');
    const baseUrl = input.kind === 'openai-compatible' ? validateBaseUrl(input.baseUrl ?? '') : undefined;
    const instanceId = `${input.kind}-${randomBytes(4).toString('hex')}`;
    const cfg: KeyProviderConfig = {
      instanceId,
      kind: input.kind,
      label: (input.label?.trim() || PROVIDER_LABELS[input.kind]).slice(0, 60),
      baseUrl,
      hasKey: !!key,
      keyHint: key ? keyHint(key) : undefined,
    };
    if (key) await this.d.store.set(apiKeyKey(instanceId), key);
    this.d.settings.update((s) => {
      s.providers.push(cfg);
    });
    return { instanceId, kind: cfg.kind, label: cfg.label, keyHint: cfg.keyHint, baseUrl, available: true };
  }

  async removeProvider(instanceId: string): Promise<void> {
    await this.d.store.delete(apiKeyKey(instanceId));
    this.d.settings.update((s) => {
      s.providers = s.providers.filter((p) => p.instanceId !== instanceId);
      if (s.selection?.analyze?.source === instanceId) s.selection.analyze = undefined;
      if (s.selection?.review?.source === instanceId) s.selection.review = undefined;
    });
  }

  provider(source: string): ModelProvider {
    if (source === PLAN_SOURCE) return createPlanProvider(this.d.chatgpt, this.d.providerDeps);
    const cfg = this.d.settings.get().providers.find((p) => p.instanceId === source);
    if (!cfg) throw new Error('That provider is no longer set up. Choose another in Settings.');
    return createKeyProvider(cfg, () => this.d.store.get(apiKeyKey(cfg.instanceId)), this.d.providerDeps);
  }

  /** Checks a key by listing models: a wrong key gives a clear message for every provider. */
  async testProvider(instanceId: string): Promise<{ ok: boolean; message: string }> {
    try {
      const models = await this.provider(instanceId).listModels();
      return { ok: true, message: `Connected. ${models.length} model${models.length === 1 ? '' : 's'} available.` };
    } catch (e) {
      return { ok: false, message: isModelError(e) ? describeModelError(e.kind, this.label(instanceId), e.message) : (e as Error).message };
    }
  }

  private label(source: string): string {
    if (source === PLAN_SOURCE) return 'ChatGPT';
    return this.d.settings.get().providers.find((p) => p.instanceId === source)?.label ?? 'The provider';
  }

  private kindOf(source: string): string {
    if (source === PLAN_SOURCE) return PLAN_SOURCE;
    return this.d.settings.get().providers.find((p) => p.instanceId === source)?.kind ?? 'unknown';
  }

  async models(source: string): Promise<ModelOption[]> {
    const kind = this.kindOf(source);
    const tested = new Set(this.d.testedModels.filter((t) => t.provider === kind).map((t) => t.model));
    const list = await this.provider(source).listModels();
    const opts = list.map((m) => ({ id: m.id, label: m.label, tested: tested.has(m.id), contextLimit: m.contextLimit }));
    // Tested pairs first, otherwise in the provider's order.
    return [...opts.filter((o) => o.tested), ...opts.filter((o) => !o.tested)];
  }

  isTested(choice: { source: string; model: string }): boolean {
    const kind = this.kindOf(choice.source);
    return this.d.testedModels.some((t) => t.provider === kind && t.model === choice.model);
  }

  presets() {
    return COMPATIBLE_PRESETS.map((p) => ({ ...p }));
  }

  /**
   * The saved selection, with defaults filled in: Analyze uses the ChatGPT plan when it is
   * enabled, otherwise the first saved key; Review defaults to a different provider from Analyze
   * when the user has keys for two providers.
   */
  async selection(): Promise<Selection> {
    const s = this.d.settings.get();
    const providers = (await this.listProviders()).filter((p) => p.available);
    const valid = (src?: string) => !!src && providers.some((p) => p.instanceId === src);
    const sel: Selection = { ...s.selection };
    if (!valid(sel.analyze?.source)) sel.analyze = providers[0] ? { source: providers[0].instanceId, model: '' } : undefined;
    if (!valid(sel.review?.source) && sel.analyze) {
      const aKind = this.kindOf(sel.analyze.source);
      const other = providers.find((p) => p.instanceId !== sel.analyze?.source && this.kindOf(p.instanceId) !== aKind && !(aKind === PLAN_SOURCE && p.kind === 'openai-api-key'));
      sel.review = other ? { source: other.instanceId, model: '' } : { ...sel.analyze };
    }
    return sel;
  }

  setSelection(sel: Selection): Selection {
    this.d.settings.update((s) => {
      s.selection = sel;
    });
    return sel;
  }

  // ---- intake and disclosure ---------------------------------------------------------------

  async intake(files: IntakeFile[]): Promise<IntakeResult> {
    for (const [id, v] of this.intakes) if (Date.now() - v.at > INTAKE_TTL_MS) this.intakes.delete(id);
    const docs: DocumentText[] = [];
    const errors: IntakeResult['errors'] = [];
    const names = new Set<string>();
    for (const f of files) {
      if (f.data.byteLength > MAX_FILE_BYTES) {
        errors.push({ name: f.name, code: 'too_large', message: `${f.name} is larger than 50 MB.` });
        continue;
      }
      if (names.has(f.name)) {
        errors.push({ name: f.name, code: 'duplicate', message: `${f.name} was added twice.` });
        continue;
      }
      names.add(f.name);
      try {
        docs.push(await extractDocument(f.name, new Uint8Array(f.data)));
      } catch (e) {
        const code = e instanceof ExtractionError ? e.code : 'unreadable';
        errors.push({ name: f.name, code, message: (e as Error).message });
      }
    }
    const intakeId = randomUUID();
    this.intakes.set(intakeId, { docs, at: Date.now() });
    return {
      intakeId,
      documents: docs.map((d) => ({ name: d.name, kind: d.kind, pages: d.kind === 'pdf' ? d.segments.length : 0, characters: d.text.length })),
      errors,
    };
  }

  /** Names every party that will receive anything, before the run starts. */
  async disclose(sel: Selection, useGuidance: boolean): Promise<Disclosure> {
    const lines: DisclosureLine[] = [];
    const missing = !sel.analyze?.source || !sel.analyze.model || !sel.review?.source || !sel.review.model;
    if (missing) return { lines, ready: false, problem: 'Choose a provider and model for Analyze and for Review.' };
    const a = sel.analyze!;
    const r = sel.review!;
    lines.push({ text: `The contract text and any facts you enter will be sent to ${this.label(a.source)} (${a.model}) to extract facts and analyze the contract.` });
    if (r.source !== a.source || r.model !== a.model) lines.push({ text: `The same text will be sent to ${this.label(r.source)} (${r.model}) for the review step.` });
    else lines.push({ text: 'The review step uses the same provider and model.' });
    lines.push(await this.guidanceLine(useGuidance));
    lines.push({ text: 'The files themselves stay on this computer; only their extracted text goes to your model provider.' });
    // One untested-model note per distinct pair (once when Analyze and Review use the same model).
    const pairs = new Map([a, r].map((c) => [`${c.source}\u0000${c.model}`, c]));
    for (const c of pairs.values()) {
      if (!this.isTested(c)) lines.push({ text: `Note: ${this.label(c.source)} with ${c.model} has not been tested with this app.` });
    }
    return { lines, ready: true };
  }

  /**
   * The guidance line of the disclosure. When lookup will not run, it says so and why, instead of
   * leaving the line out: no account, lookup switched off, or no inquiries left.
   */
  private async guidanceLine(useGuidance: boolean): Promise<DisclosureLine> {
    const generalKnowledge =
      "accounting conclusions will rely on the model's general knowledge of ASC 606, which may be outdated or imprecise.";
    const status = await this.d.precedera.status();
    if (!status.connected) {
      return {
        text: `No guidance lookup: ${generalKnowledge}`,
        tone: 'warn',
        link: { label: 'Connect a Precedera account', rest: ' to add interpretive accounting guidance.', action: 'connect-precedera' },
      };
    }
    if (!useGuidance) return { text: `No guidance lookup: ${generalKnowledge}`, tone: 'warn' };
    const check = await this.cachedAccountCheck(`${status.mode ?? ''}|${status.email ?? ''}`);
    if (check.ok && check.inquiriesAvailable === false) {
      return {
        text: `Guidance lookup will be skipped: your Precedera account has no inquiries left (no plan, balance or trial inquiries), so ${generalKnowledge}`,
        tone: 'warn',
        link: { label: 'Add inquiries', rest: ' to add interpretive accounting guidance.', action: 'precedera-purchase' },
      };
    }
    if (!check.ok) {
      return { text: `Could not confirm your Precedera account, so guidance lookup may be skipped. ${check.message ?? ''}`.trim(), tone: 'warn' };
    }
    return { text: 'Only short search queries (at most ten) and the selected entry IDs go to the Precedera library. No contract text, facts or file names.' };
  }

  /** The account check, reused for two minutes for the same account. */
  private cachedAccountCheck(key: string) {
    const now = this.now().getTime();
    if (!this.accountCheck || this.accountCheck.key !== key || now - this.accountCheck.at > 120_000) {
      this.accountCheck = { key, at: now, result: this.fetchAccount() };
    }
    return this.accountCheck.result;
  }

  // ---- runs ------------------------------------------------------------------------------------

  private client(choice: { source: string; model: string }): ModelClient {
    return asModelClient(this.provider(choice.source), choice.model);
  }

  async start(input: StartRunInput): Promise<{ runId: string }> {
    const workflow = getWorkflow(input.workflowId);
    if (!workflow) throw new Error('Unknown workflow.');
    const intake = this.intakes.get(input.intakeId);
    if (!intake || !intake.docs.length) throw new Error('Add at least one readable document first.');
    if (!input.selection.analyze?.model || !input.selection.review?.model) throw new Error('Choose a model for Analyze and for Review.');
    const status = await this.d.precedera.status();
    const now = this.now();
    const record: RunRecord = {
      version: 1,
      id: `${now.toISOString().replace(/[:.]/g, '-')}_${randomBytes(3).toString('hex')}`,
      workflowId: workflow.id,
      title: intake.docs.map((d) => d.name).join(', ').slice(0, 120),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      status: 'running',
      inputs: {
        documents: intake.docs,
        fields: { user_facts: input.fields.user_facts ?? '', current_date: input.fields.current_date || localDate(now) },
      },
      guidanceEnabled: input.useGuidance && status.connected,
      steps: {},
    };
    this.intakes.delete(input.intakeId);
    await this.d.runs.save(record);
    this.d.settings.update((s) => {
      s.selection = input.selection;
    });
    void this.execute(record, input.selection);
    return { runId: record.id };
  }

  async resume(runId: string, selection?: Selection): Promise<void> {
    const record = await this.d.runs.get(runId);
    const workflow = record && getWorkflow(record.workflowId);
    if (!record || !workflow || record.sample) throw new Error('That run cannot be resumed.');
    if (this.active.has(runId)) return;
    prepareResume(record, workflow);
    await this.d.runs.save(record);
    void this.execute(record, selection ?? (await this.selection()));
  }

  cancel(runId: string): void {
    this.active.get(runId)?.abort();
  }

  private async execute(record: RunRecord, sel: Selection): Promise<void> {
    const workflow = getWorkflow(record.workflowId)!;
    const abort = new AbortController();
    this.active.set(record.id, abort);
    const emit = (e: Omit<RunProgressDto, 'runId'>) => this.d.emit({ runId: record.id, ...e });
    let guidance: GaapMcpClient | undefined;
    try {
      if (record.guidanceEnabled) {
        record.audit ??= {};
        guidance = new GaapMcpClient(this.d.precedera, {
          appVersion: this.d.appVersion,
          fetch: this.d.guidanceFetch,
          onCall: (c) => {
            record.audit!.guidanceCalls ??= [];
            record.audit!.guidanceCalls.push({ tool: c.tool, arguments: c.arguments, ok: c.ok, inquiriesUsed: c.inquiriesUsed, at: this.now().toISOString() });
            if (c.account) record.audit!.account = c.account;
          },
          onFormatWarning: (v) => {
            record.audit!.formatWarning = `The Precedera library uses response format ${v}; this version of the app was built for format 1. Results may be incomplete; update the app.`;
          },
        });
      }
      await runWorkflow({
        workflow,
        record,
        models: { analyze: this.client(sel.analyze!), review: this.client(sel.review!) },
        guidance,
        signal: abort.signal,
        onProgress: (e) => {
          if (e.type === 'step') emit({ stepId: e.stepId, status: e.status, note: e.note });
          else if (e.type === 'note') emit({ stepId: e.stepId, note: e.note });
        },
        onCheckpoint: (r) => this.d.runs.save(r),
      });
      // The workbook is built as the run's last step, so the run shows it as ready to save.
      if (record.status === 'completed') await this.buildWorkbook(record, emit);
    } catch {
      // The runner recorded the failure on the record; the UI reads it from there.
    } finally {
      await guidance?.close();
      this.active.delete(record.id);
      emit({ stepId: '*', note: record.status });
    }
  }

  async listRuns(): Promise<RunSummaryDto[]> {
    return (await this.d.runs.list()).map((s) => ({ id: s.id, title: s.title, createdAt: s.createdAt, status: s.status, sample: s.sample, documents: s.documents, provider: s.provider }));
  }

  async getRun(runId: string): Promise<RunDetailDto | undefined> {
    const r = await this.d.runs.get(runId);
    if (!r) return undefined;
    const s = summarize(r);
    const steps: RunDetailDto['steps'] = {};
    for (const [id, st] of Object.entries(r.steps)) steps[id] = { status: st.status, notes: st.notes, error: st.error?.message };
    const final = r.final ? upgradeResult(r.final) : undefined;
    const kind = r.error?.kind;
    const providerLabel = r.providers?.analyze.providerLabel ?? 'The provider';
    const calls = r.audit?.guidanceCalls ?? [];
    return {
      id: s.id,
      title: s.title,
      createdAt: s.createdAt,
      status: this.active.has(r.id) ? 'running' : r.status === 'running' ? 'failed' : r.status,
      sample: s.sample,
      documents: s.documents,
      provider: s.provider,
      workflowId: r.workflowId,
      steps,
      error: r.error
        ? {
            kind: r.error.kind,
            message: kind && kind !== 'unknown' ? describeModelError(kind as never, providerLabel, r.error.message) : r.error.message,
            stepId: r.error.stepId,
            suggestSwitch: suggestsProviderSwitch(kind as never),
          }
        : undefined,
      result: final
        ? {
            customer: final.analysis.contract.customer,
            performanceObligations: countedObligations(final.analysis).length,
            quotesVerified: final.quote_checks.filter((q) => q.status === 'verified').length,
            quotesTotal: final.quote_checks.length,
            reviewStatus: final.review.status,
            guidance: {
              used: final.guidance.used,
              status: final.guidance.status ?? (final.guidance.used ? 'used' : 'off'),
              notice: final.guidance.notice,
              searches: final.guidance.searches,
              searchesFailed: final.guidance.searches_failed ?? 0,
              fetchCalls: final.guidance.fetch_calls,
              entries: final.guidance.entries_fetched,
              account: final.guidance.account,
              libraryVersion: final.guidance.library_version,
              queries: (final.guidance.queries ?? []).map((q) => ({ issue: q.issue, family: q.family ?? 'REV', byReviewer: q.requested_by === 'reviewer', query: q.query, ok: q.ok, candidates: q.candidates.length, selected: q.selected })),
            },
            preview: {
              executiveSummary: final.executive_summary ?? '',
              scope: {
                conclusion: final.analysis.scope.conclusion,
                status: final.analysis.scope.status,
                customerBasis: final.analysis.scope.customer_basis,
                basis: final.analysis.scope.basis,
                otherGuidance: final.analysis.scope.other_guidance.map((g) => ({
                  component: g.component,
                  guidance: g.guidance,
                  basis: g.basis,
                  separation: g.separation,
                  remainingWork: g.remaining_work,
                })),
              },
              statusCounts: statusCounts(final.analysis),
              materialRight: { identified: final.analysis.other.material_right.identified, status: final.analysis.other.material_right.status, basis: final.analysis.other.material_right.basis },
              financing: { ...final.analysis.other.financing },
              // Warnings are prompts for the review step; the results screen lists contradictions only.
              checks: (final.checks ?? []).filter((c) => c.severity === 'error').map((c) => ({ ...c, where: describeCheckLocation(final.analysis, c.location) })),
              vendor: final.analysis.contract.vendor ?? '',
              arrangementId: final.analysis.contract.arrangement_id,
              statedTerm: final.analysis.contract.stated_term,
              enforceableTerm: final.analysis.contract.enforceable_term,
              effectiveDate: final.analysis.contract.effective_date,
              renewalTerms: final.analysis.contract.renewal_terms,
              terminationTerms: final.analysis.contract.termination_terms,
              paymentTerms: final.analysis.contract.payment_terms,
              documents: final.analysis.contract.documents.map((doc) => ({
                name: doc.name,
                date: doc.date,
                executedEvidence: doc.executed_evidence,
              })),
              performanceObligations: final.analysis.performance_obligations.map((po) => ({
                poNumber: po.po_number,
                name: po.name,
                classification: po.classification,
                occurrences: po.occurrences,
                occurrenceNote: po.occurrence_note,
                counted: COUNTED_PO_CLASSIFICATIONS.includes(po.classification),
                pattern: po.pattern,
                progressMethod: po.progress_method,
                measureOfProgress: po.measure_of_progress,
                status: po.status,
                periodStart: po.period_start,
                periodEnd: po.period_end,
                ssp: po.ssp,
                sspSource: po.ssp_source,
                allocated: allocatedAmounts(final.analysis)?.get(po.po_number) ?? null,
                sourceCitation: po.source_citation,
                precederaNote: po.precedera_note,
              })),
              transactionPrice: {
                status: final.analysis.transaction_price.status,
                total: transactionPriceTotal(final.analysis),
                pendingSplit: splitPending(final.analysis),
                quantified: quantifiedSubtotal(final.analysis),
                totalNote: final.analysis.transaction_price.total_note,
                components: final.analysis.transaction_price.components.map((c) => ({
                  component: c.component,
                  type: c.type,
                  amount: c.amount,
                  rate: c.rate ?? null,
                  includedInTotal: c.included_in_total,
                  constraint: c.constraint,
                  status: c.status,
                  basis: c.basis,
                  assumptionRef: c.assumption_ref,
                })),
                allocation: { ...final.analysis.transaction_price.allocation, provisional: allocationIsProvisional(final.analysis) },
              },
              assumptions: final.analysis.assumptions.map((a) => ({
                ref: a.ref,
                text: a.text,
                affects: a.affects,
                resolveBy: a.resolve_by,
              })),
              openItems: final.analysis.open_items.map((o) => ({
                ref: o.ref,
                text: o.text,
                affects: o.affects,
                action: o.action,
                priority: o.priority,
                alternativeOutcome: o.alternative_outcome,
                missingDocument: o.missing_document,
              })),
              quoteChecks: final.quote_checks.map((q) => ({
                ref: q.ref,
                document: q.document,
                matchedDocument: q.matchedDocument,
                quote: q.quote,
                status: q.status,
                location: q.location,
              })),
              guidanceNotes: guidanceNotes(final.analysis),
            },
          }
        : undefined,
      usage: calls.length ? { inquiriesUsed: calls.reduce((n, c) => n + (c.inquiriesUsed ?? 0), 0), account: r.audit?.account } : undefined,
      formatWarning: r.audit?.formatWarning,
    };
  }

  /**
   * The run's last step: renders the workbook from the finished result (no model calls). A failure
   * here fails the run with the reason, instead of surfacing only when the user clicks Save.
   */
  private async buildWorkbook(record: RunRecord, emit: (e: Omit<RunProgressDto, 'runId'>) => void): Promise<void> {
    emit({ stepId: 'build', status: 'running' });
    try {
      const file = await this.renderWorkbook(record);
      if (!file) throw new Error('The workflow produced no file.');
      this.built.delete(record.id);
      this.built.set(record.id, file);
      while (this.built.size > MAX_BUILT_CACHE) {
        const oldest = this.built.keys().next().value;
        if (oldest !== undefined) this.built.delete(oldest);
      }
      emit({ stepId: 'build', status: 'done' });
    } catch (e) {
      record.status = 'failed';
      record.error = { kind: 'unknown', message: `The workbook could not be built: ${(e as Error).message}`, stepId: 'build' };
      await this.d.runs.save(record);
      emit({ stepId: 'build', status: 'failed' });
    }
  }

  private async renderWorkbook(r: RunRecord) {
    const workflow = getWorkflow(r.workflowId);
    if (!r.final || !workflow) return undefined;
    const [file] = await workflow.render(workflow.outputSchema.parse(workflow.upgrade ? workflow.upgrade(r.final) : r.final), r.inputs);
    return file;
  }

  /** Saves the workbook built at the end of the run (rebuilt from the run record for older runs). */
  async saveWorkbook(runId: string): Promise<{ saved: boolean; path?: string; message?: string }> {
    let file = this.built.get(runId);
    if (!file) {
      const r = await this.d.runs.get(runId);
      if (!r?.final) return { saved: false, message: 'This run has no finished result to save.' };
      file = await this.renderWorkbook(r);
      if (!file) return { saved: false, message: 'Nothing to save.' };
    }
    return this.d.saveFile(file.fileName, file.data);
  }

  async removeRun(runId: string): Promise<void> {
    if (this.active.has(runId)) throw new Error('Cancel the run before deleting it.');
    this.built.delete(runId);
    await this.d.runs.delete(runId);
  }

  workflows() {
    return WORKFLOWS.map(describeWorkflow);
  }

  // ---- sign-in wrappers that turn errors into messages ----------------------------------------

  /**
   * Asks the GAAP MCP for the account's balance line (list_families, never charged). Confirms the
   * saved sign-in or key works, and shows the user what they have left.
   */
  async precederaAccount(): Promise<{ ok: boolean; account?: string; inquiriesAvailable?: boolean; message?: string }> {
    // A check from Settings (for example after adding inquiries) also refreshes the one the
    // pre-run disclosure uses.
    const status = await this.d.precedera.status();
    const result = this.fetchAccount();
    this.accountCheck = { key: `${status.mode ?? ''}|${status.email ?? ''}`, at: this.now().getTime(), result };
    return result;
  }

  private async fetchAccount(): Promise<{ ok: boolean; account?: string; inquiriesAvailable?: boolean; message?: string }> {
    const client = new GaapMcpClient(this.d.precedera, { appVersion: this.d.appVersion, fetch: this.d.guidanceFetch });
    try {
      const { account } = await client.accountStatus();
      return { ok: true, account, inquiriesAvailable: inquiriesAvailable(account) };
    } catch (e) {
      return { ok: false, message: isGuidanceError(e) ? describeGuidanceFailure(e).replace(' This review continued without guidance.', '') : (e as Error).message };
    } finally {
      await client.close();
    }
  }

  async chatgptSignIn(opts: { addAccount?: boolean; reconsent?: boolean } = {}) {
    try {
      const r = await this.d.chatgpt.signIn(opts);
      return { ok: true, planEnabled: r.planEnabled, message: r.planEnabled ? undefined : "You're signed in, but permission to use your ChatGPT plan wasn't granted. You can grant it, or use an API key." };
    } catch (e) {
      return { ok: false, message: e instanceof SignInError || isProxyError(e) ? (e as Error).message : `Sign-in failed: ${(e as Error).message}` };
    }
  }
}
