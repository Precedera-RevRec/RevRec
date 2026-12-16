import type { ModelRequest } from '../engine/model';

/**
 * When a step asked for structured output but the provider or route cannot apply it, the schema
 * goes into the instruction instead. The engine validates the answer against the schema in code
 * either way. Steps that already carry their schema in the prompt set structured: false and are
 * left alone.
 */
export function systemWithSchema(req: ModelRequest, structuredApplied: boolean): string {
  if (!req.json || !req.json.structured || structuredApplied) return req.system;
  return `${req.system}\n\nReturn only one JSON object, with no other text, that validates against this JSON Schema:\n${JSON.stringify(req.json.schema)}`;
}
