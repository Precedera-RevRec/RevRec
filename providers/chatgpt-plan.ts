// ChatGPT plan usage through Sign in with ChatGPT: the user's own plan pays for inference.
// Requests go from this machine straight to api.openai.com/v1/responses with the user's OAuth
// access token. Never through any server of ours, never to chatgpt.com/backend-api.

import { ModelError } from '../engine/errors';
import type { ModelResult } from '../engine/model';
import { errorFrom, fetchOf, joinUrl, networkError, readError, withRetries, type ErrorInfo } from './http';
import { OPENAI_BASE, buildResponsesBody, readResponsesStream, unsupportedParam, type StreamFailure } from './openai-responses';
import { sanitizePlanRequest } from './plan-sanitizer';
import type { ModelInfo, ModelProvider, ProviderDeps, ProviderRequest } from './types';

const ID = 'chatgpt-plan';
const LABEL = 'ChatGPT plan';

/** What the host gives the provider. Tokens stay in the host's credential store. */
export interface PlanAuth {
  /** A valid access token, refreshed by the host when near expiry. */
  getAccessToken(): Promise<string>;
  /** Refresh now (after a 401). Throws ModelError('sign_in_required') on a terminal refresh error. */
  forceRefresh(): Promise<string>;
  /** False when the user signed in but did not grant chatgpt.tokens.use.direct. */
  planEnabled(): boolean;
}

/** Maps plan-route errors (Errors and recovery page) to the common error kinds. */
export function mapPlanError(info: Partial<ErrorInfo> & { message: string }): ModelError {
  const code = info.code ?? '';
  switch (code) {
    case 'subscription_sharing_usage_limit_exceeded':
      return errorFrom('usage_limit', ID, LABEL, info, 'You have reached a ChatGPT usage limit for your plan or for this app.');
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable':
      return errorFrom('unavailable', ID, LABEL, info, 'ChatGPT plan usage is temporarily unavailable.');
    case 'subscription_sharing_user_not_eligible':
      return errorFrom('plan_not_eligible', ID, LABEL, info, 'This ChatGPT account is not eligible for plan usage in this app.');
    case 'subscription_sharing_unsupported_capability':
      return errorFrom('unsupported', ID, LABEL, info, `The ChatGPT plan route did not accept part of the request${info.param ? ` (${info.param})` : ''}.`);
    case 'subscription_sharing_route_not_supported':
      return errorFrom('unsupported', ID, LABEL, info, 'The ChatGPT plan route does not support this request.');
    case 'subscription_sharing_invalid_user':
      return errorFrom('bad_key', ID, LABEL, info, 'ChatGPT did not accept the sign-in for this request. Check the selected account in Settings.');
    case 'chatpass_v2_scope_not_authorized':
    case 'chatpass_v2_invalid_authorization_context':
      return errorFrom('missing_scope', ID, LABEL, info, 'Permission to use your ChatGPT plan was not granted for this app.');
    case 'context_length_exceeded':
      return errorFrom('context_length', ID, LABEL, info);
  }
  if (info.status === 401) return errorFrom('bad_key', ID, LABEL, info, 'ChatGPT rejected the sign-in or plan permission. Check the selected account in Settings.');
  if (info.status === 403) return errorFrom('plan_not_eligible', ID, LABEL, info, `ChatGPT blocked the request: ${info.message.slice(0, 200)}`);
  if (info.status === 429) return errorFrom('usage_limit', ID, LABEL, info, 'You have reached a ChatGPT usage limit for your plan or for this app.');
  if (info.status === 503 || (info.status && info.status >= 500)) return errorFrom('unavailable', ID, LABEL, info);
  if (info.status === 400) return errorFrom('unsupported', ID, LABEL, info);
  return errorFrom('unknown', ID, LABEL, info);
}

export class ChatGPTPlanProvider implements ModelProvider {
  readonly kind = ID;
  readonly label = LABEL;
  /** Whether text.format json_schema is accepted on this route; learned at run time. */
  private jsonSchemaAccepted = true;
  /** Settings the plan route rejected this session; left out of later requests instead of rediscovered. */
  private droppedParams = new Set<string>();

  constructor(
    readonly instanceId: string,
    private auth: PlanAuth,
    private deps: ProviderDeps = {},
  ) {}

  private requirePlan(): void {
    if (!this.auth.planEnabled()) {
      throw new ModelError('missing_scope', "You're signed in with ChatGPT, but permission to use your plan wasn't granted.", { providerId: ID });
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    this.requirePlan();
    const res = await this.authorized((token) =>
      fetchOf(this.deps)(joinUrl(OPENAI_BASE, 'models'), { headers: { Authorization: `Bearer ${token}` }, signal }),
    );
    if (!res.ok) throw mapPlanError(await readError(res));
    const j = (await res.json()) as { models?: { slug: string; display_name?: string; visibility?: string }[]; data?: { id: string }[] };
    // The plan route returns `models` with slug, display_name and visibility; keep server order.
    if (Array.isArray(j.models)) {
      return j.models.filter((m) => m.visibility === 'list').map((m) => ({ id: m.slug, label: m.display_name ?? m.slug }));
    }
    return (j.data ?? []).map((m) => ({ id: m.id, label: m.id }));
  }

  async contextLimit(): Promise<number | undefined> {
    return undefined;
  }

  async streamResponse(req: ProviderRequest): Promise<ModelResult> {
    this.requirePlan();
    return withRetries(
      async () => {
        for (let attempt = 0; attempt < 4; attempt++) {
          const raw = buildResponsesBody(req, { structured: this.jsonSchemaAccepted });
          const { body } = sanitizePlanRequest(raw);
          const left = [...this.droppedParams].filter((k) => k in body);
          for (const k of left) delete body[k];
          try {
            const result = await this.send(body, req);
            const notes = [
              ...(req.json?.structured && !this.jsonSchemaAccepted
                ? ['The ChatGPT plan did not accept structured output, so the JSON format was given in the prompt and checked in code.']
                : []),
              ...left.map((k) => `The ChatGPT plan did not accept the "${k}" setting, so it was left out.`),
            ];
            return notes.length > 0 ? { ...result, notes } : result;
          } catch (e) {
            const err = e as ModelError & { param?: string };
            // subscription_sharing_unsupported_capability: remove what error.param names and send a different body.
            if (err.kind === 'unsupported' && err.param && !this.droppedParams.has(err.param) && !['model', 'input', 'instructions'].includes(err.param)) {
              if (err.param === 'text') this.jsonSchemaAccepted = false; // JSON is then requested in the prompt and validated in code
              else this.droppedParams.add(err.param);
              continue;
            }
            throw e;
          }
        }
        throw new ModelError('unsupported', 'The ChatGPT plan route did not accept the request.', { providerId: ID });
      },
      // Usage limits are never retried automatically; outages get bounded backoff.
      { retryKinds: ['unavailable', 'network'], sleep: this.deps.sleep, signal: req.signal },
    );
  }

  /** Sends with the current token; on a 401, refreshes once and retries. */
  private async authorized(send: (token: string) => Promise<Response>): Promise<Response> {
    let res: Response;
    try {
      res = await send(await this.auth.getAccessToken());
      if (res.status === 401) {
        await res.body?.cancel().catch(() => {});
        res = await send(await this.auth.forceRefresh());
      }
    } catch (e) {
      throw networkError(ID, e, LABEL);
    }
    return res;
  }

  private async send(body: Record<string, unknown>, req: ProviderRequest): Promise<ModelResult> {
    const res = await this.authorized((token) =>
      fetchOf(this.deps)(joinUrl(OPENAI_BASE, 'responses'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(body),
        signal: req.signal,
      }),
    );
    if (!res.ok || !res.body) {
      const info = await readError(res);
      throw Object.assign(mapPlanError(info), { param: info.code === 'subscription_sharing_unsupported_capability' || info.status === 400 ? unsupportedParam(info) : undefined });
    }
    try {
      return await readResponsesStream(res.body, req, (f: StreamFailure) => this.streamError(f), ID);
    } catch (e) {
      throw networkError(ID, e, LABEL);
    }
  }

  private streamError(f: StreamFailure): ModelError {
    if (f.incomplete) return new ModelError('incomplete', `ChatGPT stopped before finishing (${f.code ?? 'incomplete'}).`, { providerId: ID, detail: f.code });
    return mapPlanError({ code: f.code, message: f.message, param: f.param });
  }
}
