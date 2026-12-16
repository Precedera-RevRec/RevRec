// The Workflow interface. Contract review is the first implementation; a later workflow is a
// new folder under engine/workflows/ with no changes to the host, providers or knowledge layers.
// Deliberately small: no plugins, no config-driven workflows, no branching step engine.

import type { z } from 'zod';
import type { DocumentText } from './extract/types';
import type { GuidanceClient } from './guidance';
import type { ModelClient } from './model';

export interface FieldDecl {
  id: string;
  label: string;
  kind: 'text' | 'paragraph' | 'date';
  required: boolean;
  help?: string;
  placeholder?: string;
}

export interface InputDecl {
  files: { accept: string[]; multiple: boolean; maxFiles: number; label: string; help?: string };
  fields: FieldDecl[];
}

export interface WorkflowInputs {
  documents: DocumentText[];
  fields: Record<string, string>;
}

/** The two model roles a workflow can use. "review" may be a different provider. */
export interface WorkflowModels {
  analyze: ModelClient;
  review: ModelClient;
}

export interface StepContext {
  inputs: WorkflowInputs;
  models: WorkflowModels;
  /** Present only when the capability is available (the user connected an account). */
  guidance?: GuidanceClient;
  /** Outputs of the steps that already ran, by step id. */
  outputs: Readonly<Record<string, unknown>>;
  signal: AbortSignal;
  /** Sub-status text shown under the step name. */
  note(message: string): void;
}

export interface StepDecl<Out = unknown> {
  id: string;
  /** Shown as progress. */
  label: string;
  /** Which model role the step calls, or "code" for a step that calls no model. */
  role: 'analyze' | 'review' | 'code' | 'guidance';
  /** Human-readable description of the prompt or rule this step applies. */
  prompt: string;
  /** zod schema for the step's output; the runner validates every step's output against it. */
  output: z.ZodType<Out>;
  /** A step that needs a capability is skipped when it is unavailable. */
  requires?: 'guidance';
  run(ctx: StepContext): Promise<Out>;
}

export interface RenderedFile {
  fileName: string;
  mimeType: string;
  data: Uint8Array;
}

export interface WorkflowCapabilities {
  guidanceSearch: boolean;
  reviewPass: boolean;
}

export interface Workflow<Final = unknown> {
  id: string;
  title: string;
  description: string;
  inputs: InputDecl;
  steps: StepDecl[];
  capabilities: WorkflowCapabilities;
  /** The final validated JSON. */
  outputSchema: z.ZodType<Final>;
  /** Brings final JSON saved by an earlier version of the app to the current shape. Pure. */
  upgrade?: (raw: unknown) => Final;
  /** Builds the final JSON from the step outputs once every step has run. */
  finalize(outputs: Record<string, unknown>, inputs: WorkflowInputs): Final;
  /** From final JSON to one or more files. Pure: no model calls. */
  render(final: Final, inputs: WorkflowInputs): Promise<RenderedFile[]>;
  /** Every model call's input as text, for the pre-send context-length check. */
  largestPromptChars(inputs: WorkflowInputs): number;
}

/** What the UI needs to draw the inputs and the progress list. Plain data, safe for IPC. */
export interface WorkflowDescriptor {
  id: string;
  title: string;
  description: string;
  inputs: InputDecl;
  steps: { id: string; label: string; requires?: 'guidance'; role: StepDecl['role'] }[];
  capabilities: WorkflowCapabilities;
}

export function describeWorkflow(w: Workflow): WorkflowDescriptor {
  return {
    id: w.id,
    title: w.title,
    description: w.description,
    inputs: w.inputs,
    steps: w.steps.map((s) => ({ id: s.id, label: s.label, requires: s.requires, role: s.role })),
    capabilities: w.capabilities,
  };
}
