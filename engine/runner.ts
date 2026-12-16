// The single runner for any workflow: executes steps in order against the selected providers,
// validates each step's output, reports progress, and checkpoints the run record so a run can
// resume after a failure (with the same or another provider) without repeating finished steps.

import { ModelError, isModelError, type ModelErrorKind } from './errors';
import type { GuidanceClient } from './guidance';
import type { ModelClient, ModelRequest } from './model';
import type { Workflow, WorkflowInputs, WorkflowModels } from './workflow';

export interface ProviderStamp {
  providerId: string;
  providerLabel: string;
  model: string;
}

export interface StepRecord {
  status: 'done' | 'skipped' | 'failed';
  output?: unknown;
  startedAt?: string;
  finishedAt?: string;
  provider?: ProviderStamp;
  error?: { kind: string; message: string };
  notes?: string[];
  /** One line per request the step sent to a model: which request, when, how long, and how it ended. No prompt or answer text. */
  modelCalls?: ModelCallRecord[];
}

export interface ModelCallRecord {
  /** The request's name (the JSON schema name), or "text" for a prose request. */
  request: string;
  role: 'analyze' | 'review';
  model: string;
  startedAt: string;
  durationMs: number;
  ok: boolean;
  error?: string;
  inputChars: number;
  outputChars?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface RunRecord {
  version: 1;
  id: string;
  workflowId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  status: 'running' | 'failed' | 'completed' | 'cancelled';
  /** Bundled demonstration run; renders with no key and no sign-in. */
  sample?: boolean;
  inputs: WorkflowInputs;
  providers?: { analyze: ProviderStamp; review: ProviderStamp };
  guidanceEnabled: boolean;
  steps: Record<string, StepRecord>;
  final?: unknown;
  error?: { kind: string; message: string; stepId?: string };
  /** Host-side request log: exactly what was sent to the guidance library, and format warnings. */
  audit?: {
    guidanceCalls?: { tool: string; arguments: Record<string, unknown>; ok: boolean; inquiriesUsed?: number; at: string }[];
    formatWarning?: string;
    account?: string;
  };
}

export type ProgressEvent =
  | { type: 'step'; stepId: string; status: 'running' | 'done' | 'skipped' | 'failed'; note?: string }
  | { type: 'note'; stepId: string; note: string }
  | { type: 'delta'; stepId: string; chars: number };

export interface RunOptions {
  workflow: Workflow;
  record: RunRecord;
  models: WorkflowModels;
  guidance?: GuidanceClient;
  signal: AbortSignal;
  onProgress?: (e: ProgressEvent) => void;
  /** Called after each step and at the end; the host persists the record. */
  onCheckpoint?: (record: RunRecord) => Promise<void> | void;
  now?: () => Date;
}

function stamp(c: ModelClient): ProviderStamp {
  return { providerId: c.providerId, providerLabel: c.providerLabel, model: c.model };
}

/** Fails before sending when a provider reports a context limit the input would exceed. */
export async function checkContext(workflow: Workflow, inputs: WorkflowInputs, models: WorkflowModels): Promise<void> {
  const tokens = Math.ceil(workflow.largestPromptChars(inputs) / 3.5);
  for (const client of new Set([models.analyze, models.review])) {
    const limit = await client.contextLimit().catch(() => undefined);
    if (limit && tokens > limit) {
      throw new ModelError(
        'context_length',
        `The documents need about ${tokens.toLocaleString('en-US')} tokens per request, more than the ${limit.toLocaleString('en-US')} that ${client.model} accepts. Choose a model with a larger context window or split the bundle. Nothing was truncated.`,
        { providerId: client.providerId },
      );
    }
  }
}

export async function runWorkflow(opts: RunOptions): Promise<RunRecord> {
  const { workflow, record, models, guidance, signal } = opts;
  const now = opts.now ?? (() => new Date());
  const emit = opts.onProgress ?? (() => {});
  const checkpoint = async () => {
    record.updatedAt = now().toISOString();
    await opts.onCheckpoint?.(record);
  };

  record.status = 'running';
  record.error = undefined;
  record.providers = { analyze: stamp(models.analyze), review: stamp(models.review) };
  await checkpoint();

  await checkContext(workflow, record.inputs, models).catch(async (e) => {
    record.status = 'failed';
    record.error = { kind: (e as ModelError).kind ?? 'unknown', message: (e as Error).message };
    await checkpoint();
    throw e;
  });

  const outputs: Record<string, unknown> = {};
  for (const [id, s] of Object.entries(record.steps)) if (s.status === 'done') outputs[id] = s.output;

  for (const step of workflow.steps) {
    const prior = record.steps[step.id];
    if (prior && (prior.status === 'done' || prior.status === 'skipped')) {
      emit({ type: 'step', stepId: step.id, status: prior.status });
      continue;
    }
    if (step.requires === 'guidance' && !guidance) {
      record.steps[step.id] = { status: 'skipped' };
      emit({ type: 'step', stepId: step.id, status: 'skipped' });
      continue;
    }
    if (signal.aborted) {
      record.status = 'cancelled';
      await checkpoint();
      throw new ModelError('cancelled', 'The run was cancelled.', { providerId: 'runner' });
    }
    const startedAt = now().toISOString();
    const notes: string[] = [];
    const modelCalls: ModelCallRecord[] = [];
    emit({ type: 'step', stepId: step.id, status: 'running' });
    try {
      const note = (m: string) => {
        if (notes.includes(m)) return;
        notes.push(m);
        emit({ type: 'note', stepId: step.id, note: m });
      };
      const out = await step.run({
        inputs: record.inputs,
        // Provider notes (how a request had to be adapted) become step notes.
        models: { analyze: forwardingNotes(models.analyze, note, 'analyze', modelCalls, now), review: forwardingNotes(models.review, note, 'review', modelCalls, now) },
        guidance,
        outputs,
        signal,
        note,
      });
      const checked = step.output.safeParse(out);
      if (!checked.success) {
        throw new ModelError('invalid_output', `Step "${step.label}" produced output that failed validation.`, {
          providerId: 'runner',
          detail: checked.error.message,
        });
      }
      outputs[step.id] = checked.data;
      const provider =
        step.role === 'analyze' ? stamp(models.analyze) : step.role === 'review' ? stamp(models.review) : undefined;
      record.steps[step.id] = { status: 'done', output: checked.data, startedAt, finishedAt: now().toISOString(), provider, notes: notes.length ? notes : undefined, modelCalls: modelCalls.length ? modelCalls : undefined };
      emit({ type: 'step', stepId: step.id, status: 'done' });
      await checkpoint();
    } catch (e) {
      const kind: ModelErrorKind = signal.aborted ? 'cancelled' : isModelError(e) ? e.kind : 'unknown';
      const message = (e as Error).message ?? String(e);
      record.steps[step.id] = { status: 'failed', startedAt, finishedAt: now().toISOString(), error: { kind, message }, notes: notes.length ? notes : undefined, modelCalls: modelCalls.length ? modelCalls : undefined };
      record.status = kind === 'cancelled' ? 'cancelled' : 'failed';
      record.error = { kind, message, stepId: step.id };
      emit({ type: 'step', stepId: step.id, status: 'failed', note: message });
      await checkpoint();
      throw e;
    }
  }

  const final = workflow.finalize(outputs, record.inputs);
  const checked = workflow.outputSchema.safeParse(final);
  if (!checked.success) {
    record.status = 'failed';
    record.error = { kind: 'invalid_output', message: 'The final result failed validation.' };
    await checkpoint();
    throw new ModelError('invalid_output', 'The final result failed validation.', { providerId: 'runner', detail: checked.error.message });
  }
  record.final = checked.data;
  record.status = 'completed';
  await checkpoint();
  return record;
}

/** Clears failed and later steps so a resumed run repeats only what did not finish. */
export function prepareResume(record: RunRecord, workflow: Workflow): RunRecord {
  let clearing = false;
  for (const step of workflow.steps) {
    const s = record.steps[step.id];
    if (!s || s.status === 'failed') clearing = true;
    if (clearing) delete record.steps[step.id];
  }
  record.error = undefined;
  record.final = undefined;
  return record;
}

/** Wraps a model client so the notes on each result reach the step's note callback and each request is logged on the step. */
function forwardingNotes(client: ModelClient, note: (m: string) => void, role: 'analyze' | 'review', log: ModelCallRecord[], now: () => Date): ModelClient {
  return new Proxy(client, {
    get(target, key, receiver) {
      if (key !== 'complete') return Reflect.get(target, key, receiver);
      return async (request: ModelRequest) => {
        const started = now();
        const entry: ModelCallRecord = {
          request: request.json?.name ?? 'text',
          role,
          model: target.model,
          startedAt: started.toISOString(),
          durationMs: 0,
          ok: false,
          inputChars: request.system.length + request.user.length,
        };
        log.push(entry);
        try {
          const result = await target.complete(request);
          entry.ok = true;
          entry.outputChars = result.text.length;
          entry.inputTokens = result.usage?.inputTokens;
          entry.outputTokens = result.usage?.outputTokens;
          for (const n of result.notes ?? []) note(n);
          return result;
        } catch (e) {
          entry.error = ((e as Error).message ?? String(e)).slice(0, 300);
          throw e;
        } finally {
          entry.durationMs = now().getTime() - started.getTime();
        }
      };
    },
  });
}
