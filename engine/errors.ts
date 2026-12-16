// Common error types. Every provider maps its own errors to these kinds, and the UI
// handles only these kinds, so no provider-specific handling leaks out of providers/.

export type ModelErrorKind =
  | 'bad_key' // key or token rejected
  | 'quota' // account out of credit or quota
  | 'rate_limit' // too many requests; retry later
  | 'context_length' // input too long for the model
  | 'usage_limit' // ChatGPT plan usage limit (plan or per-app)
  | 'plan_not_eligible' // ChatGPT plan cannot be used for this request or account
  | 'missing_scope' // signed in, but plan usage permission was not granted
  | 'sign_in_required' // tokens unusable; the user must sign in again
  | 'unsupported' // a request feature the provider or model does not accept
  | 'unavailable' // provider temporarily unavailable (5xx)
  | 'network' // could not reach the provider
  | 'proxy_auth' // the network's proxy server asked for a username and password
  | 'proxy_blocked' // the network's proxy server would not connect to the provider
  | 'invalid_output' // model output failed validation after the allowed retry
  | 'incomplete' // model stopped before finishing (output limit, refusal)
  | 'cancelled'
  | 'unknown';

export class ModelError extends Error {
  readonly kind: ModelErrorKind;
  readonly providerId: string;
  readonly retryAfterMs?: number;
  /** Provider's own code or param, for diagnostics only. Never contains secrets. */
  readonly detail?: string;
  readonly status?: number;

  constructor(
    kind: ModelErrorKind,
    message: string,
    opts: { providerId: string; retryAfterMs?: number; detail?: string; status?: number } = { providerId: 'unknown' },
  ) {
    super(message);
    this.name = 'ModelError';
    this.kind = kind;
    this.providerId = opts.providerId;
    this.retryAfterMs = opts.retryAfterMs;
    this.detail = opts.detail;
    this.status = opts.status;
  }
}

/**
 * A refusal from the network's proxy server, raised by the app's fetch (ipc/net-fetch.ts):
 * `auth` when it asks for a username and password (which the app can't supply), `blocked` when it
 * won't open a connection to the host.
 */
export type ProxyProblem = 'auth' | 'blocked';

export function proxyMessage(problem: ProxyProblem, host: string): string {
  return problem === 'auth'
    ? "Your network's proxy server asked for a username and password, which Precedera RevRec can't supply yet. Ask your IT team to let the app through with your Windows sign-in, or use a network without that proxy."
    : `Your network's proxy server would not connect to ${host}. Ask your IT team to allow ${host}, or use a network without that proxy.`;
}

export class ProxyError extends Error {
  readonly problem: ProxyProblem;
  readonly host: string;
  constructor(problem: ProxyProblem, host: string) {
    super(proxyMessage(problem, host));
    this.name = 'ProxyError';
    this.problem = problem;
    this.host = host;
  }
}

export function isProxyError(e: unknown): e is ProxyError {
  return e instanceof Error && e.name === 'ProxyError' && ['auth', 'blocked'].includes((e as ProxyError).problem);
}

/** The ModelError for a proxy refusal. Its message names the host, which the user's IT team needs. */
export function proxyModelError(e: ProxyError, providerId: string): ModelError {
  return new ModelError(e.problem === 'auth' ? 'proxy_auth' : 'proxy_blocked', e.message, { providerId, detail: e.host });
}

export function isModelError(e: unknown): e is ModelError {
  return e instanceof Error && (e as ModelError).name === 'ModelError' && typeof (e as ModelError).kind === 'string';
}

/** Kinds where offering a switch to an API-key provider is the useful next step. */
export function suggestsProviderSwitch(kind: ModelErrorKind): boolean {
  return ['usage_limit', 'plan_not_eligible', 'missing_scope', 'sign_in_required', 'quota', 'bad_key', 'context_length', 'unsupported'].includes(kind);
}

/** A plain-language message for each kind. Provider names are filled in by the caller. */
export function describeErrorKind(kind: ModelErrorKind, provider: string): string {
  switch (kind) {
    case 'bad_key':
      return `${provider} rejected the key or sign-in. Check the key in Settings, or sign in again.`;
    case 'quota':
      return `${provider} reports that the account is out of credit or quota.`;
    case 'rate_limit':
      return `${provider} is limiting requests right now. Wait a minute, then resume.`;
    case 'context_length':
      return `The documents are too long for the selected model. Choose a model with a larger context window or split the bundle. Nothing was truncated.`;
    case 'usage_limit':
      return `You have reached a ChatGPT usage limit for this app or your plan. You can review limits in ChatGPT settings, wait and resume, or switch to an API key.`;
    case 'plan_not_eligible':
      return `Your ChatGPT plan can't be used for this request. You can switch to an API key.`;
    case 'missing_scope':
      return `You're signed in with ChatGPT, but permission to use your plan wasn't granted. Grant it in Settings, or use an API key.`;
    case 'sign_in_required':
      return `Your ChatGPT sign-in has ended. Sign in again in Settings.`;
    case 'unsupported':
      return `${provider} did not accept part of the request for this model. Try another model.`;
    case 'unavailable':
      return `${provider} is temporarily unavailable. Resume in a few minutes.`;
    case 'network':
      return `Could not reach ${provider}. Check your internet connection, then resume.`;
    case 'proxy_auth':
      return proxyMessage('auth', provider);
    case 'proxy_blocked':
      return `Your network's proxy server would not connect to ${provider}. Ask your IT team to allow it, or use a network without that proxy.`;
    case 'invalid_output':
      return `The model's answer did not match the required format, even after a retry. Resume to try again, or choose another model.`;
    case 'incomplete':
      return `The model stopped before finishing its answer. Resume to try again, or choose another model.`;
    case 'cancelled':
      return 'The run was cancelled.';
    default:
      return `Something went wrong with ${provider}.`;
  }
}

/**
 * The message to show for a model error. Proxy refusals keep their own message, which names the
 * blocked host; every other kind gets the plain-language text above.
 */
export function describeModelError(kind: ModelErrorKind, provider: string, message?: string): string {
  if ((kind === 'proxy_auth' || kind === 'proxy_blocked') && message) return message;
  return describeErrorKind(kind, provider);
}
