// Precedera account sign-in for guidance lookup, through the GAAP MCP server's OAuth flow and the
// MCP TypeScript SDK's client auth helpers: discover the server's authorization metadata, authorize
// with PKCE as Precedera's own registered desktop client (or, without one, register dynamically),
// receive the callback on a 127.0.0.1 listener with its own port (separate from the ChatGPT listener).
//
// The registered client is a WorkOS Connect OAuth application "managed by" Precedera, public (PKCE,
// no secret), with redirect http://127.0.0.1/callback (any port). AuthKit shows no consent page for
// it, so users don't see the "unverified application" warning that dynamically registered clients
// with a loopback redirect get. Access tokens last five minutes, so the bearer is
// refreshed before each call and the old refresh token is discarded after every refresh.
// Independent of Sign in with ChatGPT: a user can have either, both or neither.

import { randomBytes } from 'node:crypto';
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { isProxyError } from '../engine/errors';
import type { GuidanceAuth } from '../knowledge/gaap-mcp';
import { GAAP_MCP_URL, RenewalUnavailableError } from '../knowledge/gaap-mcp';
import type { CredentialStore } from './credential-store';
import { startLoopback, type Loopback } from './loopback';
import type { Settings } from './settings';

/**
 * Callback path registered with the Precedera authorization server (WorkOS AuthKit).
 * Any port on 127.0.0.1 is accepted, but the scheme, host and path
 * must match the registered redirect, and localhost is refused (tested on production 2026-12-01).
 */
export const PRECEDERA_CALLBACK_PATH = '/callback';
export const PRECEDERA_REVOKE_URL = 'https://mcp.precedera.com/oauth/revoke';
const TOKEN_KEY = 'precedera:oauth';
const API_KEY = 'precedera:api_key';
/** Refresh when less than this remains; with five-minute tokens that means before every call. */
const REFRESH_MARGIN_MS = 4.5 * 60_000;

interface StoredTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

export interface PrecederaStatus {
  connected: boolean;
  mode?: 'oauth' | 'api_key';
  email?: string;
  pendingSignIn: boolean;
}

export interface PrecederaDeps {
  settings: Settings;
  store: CredentialStore;
  openExternal: (url: string) => Promise<void>;
  appName: string;
  fetch?: typeof fetch;
  now?: () => number;
  serverUrl?: string;
  /** Precedera's registered desktop client ID (app.config.json). Without it, the app registers itself. */
  clientId?: string;
}

interface Pending {
  loop: Loopback;
  state: string;
  verifier: string;
  redirectUri: string;
  abort: AbortController;
}

export class PrecederaAuth implements GuidanceAuth {
  private pending?: Pending;
  private refreshing?: Promise<string>;

  constructor(private deps: PrecederaDeps) {}

  private get serverUrl() {
    return this.deps.serverUrl ?? GAAP_MCP_URL;
  }
  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  // A proxy refusal (ProxyError from the app's fetch) passes through the MCP SDK's discovery,
  // registration and token calls unchanged, so the Settings screen shows its message.
  private get fetchFn() {
    return this.deps.fetch ?? fetch;
  }

  async status(): Promise<PrecederaStatus> {
    const s = this.deps.settings.get().precedera;
    const has = s.mode === 'api_key' ? await this.deps.store.has(API_KEY) : await this.deps.store.has(TOKEN_KEY);
    return { connected: has, mode: has ? s.mode : undefined, email: s.email, pendingSignIn: !!this.pending };
  }

  /** Starts sign-in in the system browser. Resolves when the loopback callback completes it. */
  async connect(): Promise<PrecederaStatus> {
    this.cancel();
    const info = await discoverOAuthServerInfo(this.serverUrl, { fetchFn: this.fetchFn });
    const abort = new AbortController();
    const loop = await startLoopback({ path: PRECEDERA_CALLBACK_PATH, ports: [0], signal: abort.signal, appName: this.deps.appName });
    let clientInformation = this.deps.settings.get().precedera.clientInformation as Parameters<typeof startAuthorization>[1]['clientInformation'] | undefined;
    if (this.deps.clientId) {
      // A new sign-in always uses the registered client. A sign-in made earlier with a dynamically
      // registered client keeps refreshing with that client until the user connects again.
      clientInformation = { client_id: this.deps.clientId };
      const saved = clientInformation;
      this.deps.settings.update((s) => {
        s.precedera.clientInformation = saved as unknown as Record<string, unknown>;
      });
    } else if (!clientInformation) {
      clientInformation = await registerClient(info.authorizationServerUrl, {
        metadata: info.authorizationServerMetadata,
        fetchFn: this.fetchFn,
        clientMetadata: {
          client_name: this.deps.appName,
          redirect_uris: [loop.redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          application_type: 'native',
        } as Parameters<typeof registerClient>[1]['clientMetadata'],
      });
      const saved = clientInformation;
      this.deps.settings.update((s) => {
        s.precedera.clientInformation = saved as unknown as Record<string, unknown>;
      });
    }
    const state = randomBytes(24).toString('base64url');
    const { authorizationUrl, codeVerifier } = await startAuthorization(info.authorizationServerUrl, {
      metadata: info.authorizationServerMetadata,
      clientInformation,
      redirectUrl: loop.redirectUri,
      scope: 'openid profile email offline_access',
      state,
      resource: new URL(this.serverUrl),
    });
    this.pending = { loop, state, verifier: codeVerifier, redirectUri: loop.redirectUri, abort };
    await this.deps.openExternal(authorizationUrl.toString());
    const params = await loop.callback;
    return this.finish(params);
  }

  /**
   * Fallback when the browser callback cannot reach the app (sign-in finished on a phone, or local
   * callbacks are blocked): the user pastes the URL the browser ended on.
   */
  async completeWithPastedUrl(pasted: string): Promise<PrecederaStatus> {
    let url: URL;
    try {
      url = new URL(pasted.trim());
    } catch {
      throw new Error('Paste the full address from the browser, starting with http.');
    }
    return this.finish(url.searchParams);
  }

  cancel(): void {
    this.pending?.abort.abort();
    this.pending = undefined;
  }

  private async finish(params: URLSearchParams): Promise<PrecederaStatus> {
    const p = this.pending;
    if (!p) throw new Error('No Precedera sign-in is in progress. Start again with Connect.');
    if (params.get('state') !== p.state) throw new Error('The sign-in response did not match this request. Try again.');
    if (params.get('error')) {
      this.cancel();
      throw new Error(params.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : `Sign-in failed: ${params.get('error')}.`);
    }
    const code = params.get('code');
    if (!code) throw new Error('The sign-in response had no authorization code.');
    const info = await discoverOAuthServerInfo(this.serverUrl, { fetchFn: this.fetchFn });
    const clientInformation = this.deps.settings.get().precedera.clientInformation as unknown as Parameters<typeof exchangeAuthorization>[1]['clientInformation'];
    const tokens = await exchangeAuthorization(info.authorizationServerUrl, {
      metadata: info.authorizationServerMetadata,
      clientInformation,
      authorizationCode: code,
      codeVerifier: p.verifier,
      redirectUri: p.redirectUri,
      resource: new URL(this.serverUrl),
      fetchFn: this.fetchFn,
    });
    await this.saveTokens(tokens);
    const email = emailFromIdToken((tokens as { id_token?: string }).id_token);
    this.deps.settings.update((s) => {
      s.precedera.mode = 'oauth';
      if (email) s.precedera.email = email;
    });
    p.loop.close();
    this.pending = undefined;
    return this.status();
  }

  private async saveTokens(t: { access_token: string; refresh_token?: string; expires_in?: number }, previous?: StoredTokens): Promise<void> {
    // Rotation: the old refresh token is discarded; it is replaced in the same write.
    await this.deps.store.setJson(TOKEN_KEY, {
      accessToken: t.access_token,
      refreshToken: t.refresh_token ?? previous?.refreshToken,
      expiresAt: this.now() + (t.expires_in ?? 300) * 1000,
    } satisfies StoredTokens);
  }

  // ---- GuidanceAuth ----------------------------------------------------------------------------

  async getBearer(): Promise<string> {
    if (this.deps.settings.get().precedera.mode === 'api_key') {
      const key = await this.deps.store.get(API_KEY);
      if (!key) throw new Error('No Precedera API key saved.');
      return key;
    }
    const t = await this.deps.store.getJson<StoredTokens>(TOKEN_KEY);
    if (!t) throw new Error('Not connected to Precedera.');
    if (t.expiresAt - this.now() > REFRESH_MARGIN_MS) return t.accessToken;
    return this.forceRefresh();
  }

  forceRefresh(): Promise<string> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<string> {
    if (this.deps.settings.get().precedera.mode === 'api_key') throw new Error('An API key cannot be refreshed.');
    const t = await this.deps.store.getJson<StoredTokens>(TOKEN_KEY);
    if (!t?.refreshToken) throw new Error('Sign in to Precedera again.');
    const clientInformation = this.deps.settings.get().precedera.clientInformation as unknown as Parameters<typeof refreshAuthorization>[1]['clientInformation'];
    let n: Awaited<ReturnType<typeof refreshAuthorization>>;
    try {
      const info = await discoverOAuthServerInfo(this.serverUrl, { fetchFn: this.fetchFn });
      n = await refreshAuthorization(info.authorizationServerUrl, {
        metadata: info.authorizationServerMetadata,
        clientInformation,
        refreshToken: t.refreshToken,
        resource: new URL(this.serverUrl),
        fetchFn: this.fetchFn,
      });
    } catch (e) {
      // invalid_grant: the sign-in was revoked or lapsed. Clear it so the app asks for sign-in again.
      // invalid_client / unauthorized_client: the app's registration is no longer accepted. Clear it
      // too, so the next Connect registers afresh instead of reusing the rejected client ID.
      const clientRejected = isClientRejected(e);
      if (isInvalidGrant(e) || clientRejected) {
        await this.deps.store.delete(TOKEN_KEY);
        this.deps.settings.update((s) => {
          s.precedera.mode = undefined;
          if (clientRejected) s.precedera.clientInformation = undefined;
        });
        throw e;
      }
      if (isProxyError(e)) throw e;
      // Anything else (no answer, or an outage at the authorization server) leaves the sign-in
      // intact: a dropped connection mid-review must not tell the user to sign in again.
      throw new RenewalUnavailableError();
    }
    // Rotation: always keep the newest refresh token (saveTokens replaces both together).
    await this.saveTokens(n, t);
    return n.access_token;
  }

  /** Advanced setting: a pasted Precedera API key, sent as Authorization: Bearer. */
  async setApiKey(key: string | null): Promise<void> {
    if (key) {
      await this.deps.store.set(API_KEY, key.trim());
      this.deps.settings.update((s) => {
        s.precedera.mode = 'api_key';
      });
    } else {
      await this.deps.store.delete(API_KEY);
      this.deps.settings.update((s) => {
        if (s.precedera.mode === 'api_key') s.precedera.mode = undefined;
      });
    }
  }

  /**
   * Disconnect: revoke the sign-in with the authorization server (WorkOS), then call the GAAP MCP
   * server's POST /oauth/revoke, then delete the local tokens. Local tokens are deleted even if a
   * revocation call fails; the result says which steps were confirmed.
   */
  async disconnect(): Promise<{ authServerRevoked: boolean; serverRevoked: boolean }> {
    this.cancel();
    const result = { authServerRevoked: false, serverRevoked: false };
    if (this.deps.settings.get().precedera.mode === 'api_key') {
      await this.setApiKey(null);
      return { authServerRevoked: true, serverRevoked: true };
    }
    const t = await this.deps.store.getJson<StoredTokens>(TOKEN_KEY);
    if (t) {
      const client = this.deps.settings.get().precedera.clientInformation as { client_id?: string } | undefined;
      // Step 1: revoke the refresh token at AuthKit (token_type_hint=access_token is refused there).
      try {
        const info = await discoverOAuthServerInfo(this.serverUrl, { fetchFn: this.fetchFn });
        const endpoint = (info.authorizationServerMetadata as { revocation_endpoint?: string } | undefined)?.revocation_endpoint;
        if (endpoint && t.refreshToken && client?.client_id) {
          const res = await this.fetchFn(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: t.refreshToken, token_type_hint: 'refresh_token', client_id: client.client_id }).toString(),
          });
          result.authServerRevoked = res.ok;
        }
      } catch {
        // continue to the server revoke and local deletion
      }
      // Step 2: disconnect the sign-in at GAAP MCP with the current access token. WorkOS does not
      // revoke access tokens, so without this the last one works for up to 300 seconds. The server
      // accepts an expired access token here and always answers 200.
      try {
        const res = await this.fetchFn(PRECEDERA_REVOKE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: t.accessToken }).toString(),
        });
        result.serverRevoked = res.ok;
      } catch {
        // local deletion still happens
      }
    }
    await this.deps.store.delete(TOKEN_KEY);
    this.deps.settings.update((s) => {
      s.precedera.mode = undefined;
      s.precedera.email = undefined;
    });
    return result;
  }
}

function isClientRejected(e: unknown): boolean {
  const err = e as { errorCode?: string; name?: string };
  return ['invalid_client', 'unauthorized_client'].includes(err?.errorCode ?? '') || err?.name === 'InvalidClientError' || err?.name === 'UnauthorizedClientError';
}

function isInvalidGrant(e: unknown): boolean {
  const err = e as { errorCode?: string; name?: string; message?: string };
  return err?.errorCode === 'invalid_grant' || err?.name === 'InvalidGrantError' || /invalid_grant/i.test(err?.message ?? '');
}

function emailFromIdToken(idToken?: string): string | undefined {
  if (!idToken) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as { email?: string };
    return payload.email;
  } catch {
    return undefined;
  }
}
