// The one fetch the app uses for every network call it makes: AI providers, Sign in with
// ChatGPT (including the ID-token key set), Precedera sign-in, and the GAAP MCP.
//
// Node's built-in fetch ignores the system proxy and the Windows certificate store, so it fails
// at firms behind a corporate proxy or TLS inspection. Electron's session.fetch runs on Chromium's
// network stack instead: it follows the Windows proxy settings (manual, PAC script or auto-detect),
// handles integrated proxy authentication, and trusts the Windows certificate store.
//
// It uses its own in-memory session, so the renderer's session (and its Content Security Policy
// handler) never sees API traffic, and nothing such as cookies persists to disk.
//
// Proxy refusals become a ProxyError, so every layer can tell the user what happened instead of
// "check your internet connection":
// - The proxy asks for a username and password (HTTP 407). Chromium answers Windows-integrated
//   schemes itself; for the rest it hands back the 407, or offers the app's 'login' event, which
//   nothing answers (the default cancels it). The app has no proxy sign-in prompt yet.
// - The proxy refuses the connection to the host (net::ERR_TUNNEL_CONNECTION_FAILED), which is
//   how a proxy's "blocked site" answer to an HTTPS request reaches the app.

import { app, session } from 'electron';
import { ProxyError } from '../engine/errors';

export const NETWORK_PARTITION = 'revrec-network';

function hostOf(target: string | Request): string {
  try {
    return new URL(typeof target === 'string' ? target : target.url).host;
  } catch {
    return 'the server';
  }
}

export function createSystemFetch(): typeof fetch {
  const ses = session.fromPartition(NETWORK_PARTITION, { cache: false });
  let proxyChallengeAt = -Infinity;
  app.on('login', (_event, _webContents, _details, authInfo) => {
    if (authInfo.isProxy) proxyChallengeAt = Date.now();
  });

  const systemFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    // session.fetch takes a string or a Request; callers such as the MCP SDK pass URL objects.
    const target = input instanceof URL ? input.toString() : input;
    const started = Date.now();
    let res: Response;
    try {
      res = (await ses.fetch(target, init)) as unknown as Response;
    } catch (e) {
      const err = e as Error;
      if (err?.name !== 'AbortError') {
        if (proxyChallengeAt >= started || /ERR_PROXY_AUTH/.test(err?.message ?? '')) throw new ProxyError('auth', hostOf(target));
        if (/ERR_TUNNEL_CONNECTION_FAILED/.test(err?.message ?? '')) throw new ProxyError('blocked', hostOf(target));
      }
      throw e;
    }
    if (res.status === 407) {
      await res.body?.cancel().catch(() => {});
      throw new ProxyError('auth', hostOf(target));
    }
    return res;
  };
  return systemFetch as typeof fetch;
}
