// Sign in with ChatGPT for open-source apps, with ChatGPT plan usage.
// Endpoints and parameters come from OpenAI's sign-in, accounts-and-sessions, token reference and
// errors pages (read December 1, 2026). The hard constraints this file enforces:
// - tokens come only from the documented OAuth flow (no passwords, cookies or backend-api calls)
// - tokens stay on this device in the encrypted credential store and are never logged
// - the sign-in page opens in the system browser; the callback is a 127.0.0.1 listener
// - plan usage is used only when chatgpt.tokens.use.direct was granted

import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, customFetch, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { ModelError, isProxyError, proxyModelError } from '../engine/errors';
import type { PlanAuth } from '../providers';
import type { CredentialStore } from './credential-store';
import { generateHostId, isValidHostId } from './host-id';
import { startLoopback } from './loopback';
import type { ChatGPTAccount, Settings } from './settings';

export const OPENAI_AUTH = {
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  revoke: 'https://auth.openai.com/api/accounts/oauth/revoke',
  jwks: 'https://auth.openai.com/.well-known/jwks.json',
  resource: 'https://api.openai.com/v1',
};
export const REGISTRATION_CLIENT_ID = 'dynamic_agent_client';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
export const SCOPES = ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', PLAN_SCOPE];
export const CALLBACK_PATH = '/auth/callback';
export const FIRST_REGISTRATION_PORT = 1455;
/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 5 * 60_000;
const TERMINAL_REFRESH_ERRORS = ['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'];

export interface ChatGPTTokens {
  idToken: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  savedAt: number;
}

export interface ChatGPTStatus {
  signedIn: boolean;
  email?: string;
  planEnabled: boolean;
  accounts: { sub: string; email?: string; active: boolean; signedIn: boolean }[];
  showWelcome: boolean;
}

export interface SignInResult {
  email?: string;
  planEnabled: boolean;
  newRegistration: boolean;
}

export interface ChatGPTDeps {
  settings: Settings;
  store: CredentialStore;
  openExternal: (url: string) => Promise<void>;
  appName: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Replaced in tests with a local key set. */
  jwks?: JWTVerifyGetKey;
  ports?: { first: number[]; later: number[] };
  sleep?: (ms: number) => Promise<void>;
}

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const tokenKey = (sub: string) => `chatgpt:${sub}`;

export class SignInError extends Error {
  constructor(
    readonly code: 'access_denied' | 'state_mismatch' | 'client_mismatch' | 'registration_incomplete' | 'exchange_failed' | 'id_token_invalid' | 'account_mismatch' | 'port_busy' | 'cancelled',
    message: string,
  ) {
    super(message);
    this.name = 'SignInError';
  }
}

export class ChatGPTAuth implements PlanAuth {
  private refreshing?: Promise<string>;
  private pending?: AbortController;
  private cachedPlanEnabled = false;
  private jwks: JWTVerifyGetKey;

  constructor(private deps: ChatGPTDeps) {
    // The key set download goes through the same fetch as everything else (system proxy aware).
    this.jwks = deps.jwks ?? createRemoteJWKSet(new URL(OPENAI_AUTH.jwks), deps.fetch ? { [customFetch]: deps.fetch } : {});
    this.cachedPlanEnabled = this.activeAccount()?.planEnabled ?? false;
  }

  private get fetch() {
    return this.deps.fetch ?? fetch;
  }
  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  /** Creates the host ID once per install, before the first sign-in. */
  hostId(): string {
    const s = this.deps.settings.get();
    if (isValidHostId(s.chatgpt.hostId)) return s.chatgpt.hostId;
    const id = generateHostId();
    this.deps.settings.update((x) => {
      x.chatgpt.hostId = id;
    });
    return id;
  }

  activeAccount(): ChatGPTAccount | undefined {
    const s = this.deps.settings.get();
    return s.chatgpt.accounts.find((a) => a.sub === s.chatgpt.activeSub);
  }

  async status(): Promise<ChatGPTStatus> {
    const s = this.deps.settings.get();
    const accounts = await Promise.all(
      s.chatgpt.accounts.map(async (a) => ({ sub: a.sub, email: a.email, active: a.sub === s.chatgpt.activeSub, signedIn: await this.deps.store.has(tokenKey(a.sub)) })),
    );
    const active = accounts.find((a) => a.active && a.signedIn);
    const planEnabled = !!active && !!this.activeAccount()?.planEnabled;
    return { signedIn: !!active, email: active?.email, planEnabled, accounts, showWelcome: planEnabled && !s.chatgpt.welcomeShown };
  }

  markWelcomeShown(): void {
    this.deps.settings.update((s) => {
      s.chatgpt.welcomeShown = true;
    });
  }

  cancelSignIn(): void {
    this.pending?.abort();
  }

  /**
   * Runs the browser sign-in. With no saved registration (or addAccount), registers a new client
   * with dynamic_agent_client; otherwise reuses the account's issued client_id. `reconsent`
   * repeats consent to grant plan usage after it was declined.
   */
  async signIn(opts: { addAccount?: boolean; reconsent?: boolean } = {}): Promise<SignInResult> {
    this.pending?.abort();
    const abort = new AbortController();
    this.pending = abort;
    const hostId = this.hostId();
    const account = opts.addAccount ? undefined : this.activeAccount();
    const newRegistration = !account;
    const clientId = account?.clientId ?? REGISTRATION_CLIENT_ID;

    const ports = this.deps.ports ?? { first: [FIRST_REGISTRATION_PORT], later: [FIRST_REGISTRATION_PORT, 0] };
    let loop;
    try {
      loop = await startLoopback({ path: CALLBACK_PATH, ports: newRegistration ? ports.first : ports.later, signal: abort.signal, appName: this.deps.appName });
    } catch (e) {
      throw new SignInError(
        'port_busy',
        newRegistration
          ? `Sign in with ChatGPT needs port ${FIRST_REGISTRATION_PORT} on this computer for the first sign-in, and it is in use. Close the program using it and try again.`
          : (e as Error).message,
      );
    }

    const state = b64url(randomBytes(32));
    const nonce = b64url(randomBytes(32));
    const verifier = b64url(randomBytes(32));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: loop.redirectUri,
      scope: SCOPES.join(' '),
      resource: OPENAI_AUTH.resource,
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      ext_agent_host_id: hostId,
    });
    if (newRegistration) params.set('agent_name_hint', this.deps.appName);
    if (opts.reconsent) params.set('prompt', 'consent');
    if (account) {
      const tokens = await this.deps.store.getJson<ChatGPTTokens>(tokenKey(account.sub));
      if (tokens?.idToken) params.set('id_token_hint', tokens.idToken);
      if (account.email) params.set('login_hint', account.email);
    }

    let cb: URLSearchParams;
    try {
      await this.deps.openExternal(`${OPENAI_AUTH.authorize}?${params.toString()}`);
      cb = await loop.callback;
    } catch (e) {
      loop.close();
      throw new SignInError('cancelled', (e as Error).message);
    } finally {
      if (this.pending === abort) this.pending = undefined;
    }

    if (cb.get('state') !== state) throw new SignInError('state_mismatch', 'The sign-in response did not match this request. Try again.');
    if (cb.get('error')) {
      throw new SignInError('access_denied', cb.get('error') === 'access_denied' ? 'Sign-in was cancelled in the browser.' : `Sign-in failed: ${cb.get('error')}.`);
    }
    const code = cb.get('code');
    const returnedClient = cb.get('client_id');
    let issuedClientId: string;
    if (newRegistration) {
      if (!returnedClient || returnedClient === REGISTRATION_CLIENT_ID) {
        throw new SignInError('registration_incomplete', 'ChatGPT did not finish registering this app. Try signing in again.');
      }
      issuedClientId = returnedClient;
    } else {
      if (returnedClient && returnedClient !== clientId) throw new SignInError('client_mismatch', 'The sign-in response named a different app registration. Try again.');
      issuedClientId = clientId;
    }
    if (!code) throw new SignInError('exchange_failed', 'The sign-in response had no authorization code.');

    const tokenRes = await this.fetch(OPENAI_AUTH.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: issuedClientId,
        code,
        code_verifier: verifier,
        redirect_uri: loop.redirectUri,
        resource: OPENAI_AUTH.resource,
      }).toString(),
    });
    if (!tokenRes.ok) {
      const body = (await tokenRes.json().catch(() => ({}))) as { error?: string };
      throw new SignInError('exchange_failed', body.error === 'invalid_grant' ? 'The sign-in code expired. Try signing in again.' : 'ChatGPT did not complete the sign-in. Try again.');
    }
    const t = (await tokenRes.json()) as { access_token: string; refresh_token: string; id_token: string; expires_in?: number; scope?: string };
    if (!t.id_token || !t.access_token) throw new SignInError('exchange_failed', 'ChatGPT returned an incomplete sign-in.');

    let sub: string;
    let email: string | undefined;
    try {
      const { payload } = await jwtVerify(t.id_token, this.jwks, { issuer: OPENAI_AUTH.issuer, audience: issuedClientId, currentDate: new Date(this.now()) });
      if (payload.nonce !== nonce) throw new Error('nonce mismatch');
      if (!payload.sub) throw new Error('no subject');
      sub = payload.sub;
      email = typeof payload.email === 'string' ? payload.email : undefined;
    } catch (e) {
      // The key set download can be refused by a proxy; that is not a bad sign-in.
      if (isProxyError(e)) throw e;
      throw new SignInError('id_token_invalid', 'The ChatGPT sign-in could not be verified. Try again.');
    }
    if (account && account.sub !== sub) {
      throw new SignInError('account_mismatch', 'You signed in with a different ChatGPT account than the one selected. Use "Add another account" to add it.');
    }

    // A valid ID token alone does not authorize plan usage: check the granted scopes.
    const scopes = (t.scope ?? '').split(/\s+/).filter(Boolean);
    const planEnabled = scopes.includes(PLAN_SCOPE);
    await this.deps.store.setJson(tokenKey(sub), {
      idToken: t.id_token,
      accessToken: t.access_token,
      refreshToken: t.refresh_token,
      expiresAt: this.now() + (t.expires_in ?? 3600) * 1000,
      scopes,
      savedAt: this.now(),
    } satisfies ChatGPTTokens);
    this.deps.settings.update((s) => {
      const existing = s.chatgpt.accounts.find((a) => a.sub === sub);
      if (existing) {
        existing.email = email ?? existing.email;
        existing.planEnabled = planEnabled;
        existing.clientId = issuedClientId;
      } else {
        s.chatgpt.accounts.push({ sub, email, clientId: issuedClientId, planEnabled });
      }
      s.chatgpt.activeSub = sub;
    });
    this.cachedPlanEnabled = planEnabled;
    return { email, planEnabled, newRegistration };
  }

  // ---- PlanAuth -----------------------------------------------------------------------------

  planEnabled(): boolean {
    return this.cachedPlanEnabled;
  }

  async getAccessToken(): Promise<string> {
    const acct = this.activeAccount();
    if (!acct) throw new ModelError('sign_in_required', 'Sign in with ChatGPT in Settings.', { providerId: 'chatgpt-plan' });
    const t = await this.deps.store.getJson<ChatGPTTokens>(tokenKey(acct.sub));
    if (!t) throw new ModelError('sign_in_required', 'Sign in with ChatGPT in Settings.', { providerId: 'chatgpt-plan' });
    if (t.expiresAt - this.now() > REFRESH_MARGIN_MS) return t.accessToken;
    return this.forceRefresh();
  }

  /** Refreshes the session. Serialized so concurrent requests never race a rotating refresh token. */
  forceRefresh(): Promise<string> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<string> {
    const acct = this.activeAccount();
    if (!acct) throw new ModelError('sign_in_required', 'Sign in with ChatGPT in Settings.', { providerId: 'chatgpt-plan' });
    const t = await this.deps.store.getJson<ChatGPTTokens>(tokenKey(acct.sub));
    if (!t?.refreshToken) throw new ModelError('sign_in_required', 'Sign in with ChatGPT in Settings.', { providerId: 'chatgpt-plan' });
    let res: Response;
    try {
      res = await this.fetch(OPENAI_AUTH.token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        // Saved client_id (never dynamic_agent_client); scope is omitted on refresh.
        body: new URLSearchParams({ grant_type: 'refresh_token', client_id: acct.clientId, refresh_token: t.refreshToken, resource: OPENAI_AUTH.resource }).toString(),
      });
    } catch (e) {
      // A temporary network failure never deletes credentials.
      if (isProxyError(e)) throw proxyModelError(e, 'chatgpt-plan');
      throw new ModelError('network', 'Could not reach ChatGPT to renew the sign-in.', { providerId: 'chatgpt-plan' });
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; error_code?: string };
      const code = body.error ?? body.error_code ?? '';
      if (TERMINAL_REFRESH_ERRORS.includes(code) || code === 'invalid_client') {
        // Clear the unusable tokens; keep the account, its client ID and the host ID for re-sign-in.
        await this.deps.store.delete(tokenKey(acct.sub));
        throw new ModelError('sign_in_required', 'Your ChatGPT sign-in has ended. Sign in again in Settings.', { providerId: 'chatgpt-plan', detail: code });
      }
      throw new ModelError('unavailable', 'ChatGPT could not renew the sign-in right now. Try again shortly.', { providerId: 'chatgpt-plan', status: res.status });
    }
    const n = (await res.json()) as { access_token: string; refresh_token?: string; id_token?: string; expires_in?: number; scope?: string };
    const scopes = n.scope ? n.scope.split(/\s+/).filter(Boolean) : t.scopes;
    // Replace access token, expiry, scopes and the rotated refresh token together.
    await this.deps.store.setJson(tokenKey(acct.sub), {
      idToken: n.id_token ?? t.idToken,
      accessToken: n.access_token,
      refreshToken: n.refresh_token ?? t.refreshToken,
      expiresAt: this.now() + (n.expires_in ?? 3600) * 1000,
      scopes,
      savedAt: this.now(),
    } satisfies ChatGPTTokens);
    const planEnabled = scopes.includes(PLAN_SCOPE);
    if (planEnabled !== acct.planEnabled) {
      this.deps.settings.update((s) => {
        const a = s.chatgpt.accounts.find((x) => x.sub === acct.sub);
        if (a) a.planEnabled = planEnabled;
      });
    }
    this.cachedPlanEnabled = planEnabled;
    return n.access_token;
  }

  /**
   * Signs out: revokes the refresh token first, then clears the tokens. The account's client ID
   * and the host ID are kept for a later sign-in. Returns whether revocation was confirmed.
   */
  async signOut(): Promise<{ revoked: boolean }> {
    const acct = this.activeAccount();
    if (!acct) return { revoked: true };
    const t = await this.deps.store.getJson<ChatGPTTokens>(tokenKey(acct.sub));
    let revoked = !t;
    if (t?.refreshToken) {
      const sleep = this.deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
      for (let attempt = 0; attempt < 3 && !revoked; attempt++) {
        try {
          const res = await this.fetch(OPENAI_AUTH.revoke, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: t.refreshToken, token_type_hint: 'refresh_token', client_id: acct.clientId }).toString(),
          });
          if (res.ok) revoked = true;
          else if (res.status < 500) break;
        } catch {
          // network failure: retry with backoff
        }
        if (!revoked) await sleep(1000 * 2 ** attempt);
      }
    }
    await this.deps.store.delete(tokenKey(acct.sub));
    this.cachedPlanEnabled = false;
    return { revoked };
  }
}
