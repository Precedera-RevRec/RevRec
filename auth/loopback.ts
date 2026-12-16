// A one-shot HTTP listener on 127.0.0.1 for OAuth callbacks. Always 127.0.0.1, never "localhost".
// It is started before the browser opens and closed as soon as the callback arrives.

import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Loopback {
  redirectUri: string;
  port: number;
  /** Resolves with the callback's query parameters. */
  callback: Promise<URLSearchParams>;
  close(): void;
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>` +
  '<style>body{font-family:Segoe UI,Arial,sans-serif;margin:15vh auto;max-width:32rem;color:#1f2937;text-align:center}</style>' +
  `</head><body><h1 style="font-size:1.25rem">${title}</h1><p>${body}</p></body></html>`;

/**
 * Listens on 127.0.0.1. `ports` are tried in order; 0 means any free port.
 * Only requests to `path` are answered; anything else gets a 404.
 */
export async function startLoopback(opts: { path: string; ports: number[]; timeoutMs?: number; signal?: AbortSignal; appName: string }): Promise<Loopback> {
  let resolveCb!: (p: URLSearchParams) => void;
  let rejectCb!: (e: Error) => void;
  const callback = new Promise<URLSearchParams>((res, rej) => {
    resolveCb = res;
    rejectCb = rej;
  });
  callback.catch(() => {});
  let done = false;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== opts.path || done) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    done = true;
    const failed = url.searchParams.has('error');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(
      failed
        ? PAGE('Sign-in was not completed', `You can close this tab and return to ${opts.appName}.`)
        : PAGE('Signed in', `You can close this tab and return to ${opts.appName}.`),
    );
    resolveCb(url.searchParams);
    setTimeout(() => server.close(), 100);
  });

  let port = -1;
  let lastError: Error | undefined;
  for (const p of opts.ports) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(p, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
      port = (server.address() as AddressInfo).port;
      break;
    } catch (e) {
      lastError = e as Error;
    }
  }
  if (port < 0) throw new Error(`Could not open a local sign-in listener: ${lastError?.message ?? 'no free port'}.`);

  const close = () => {
    if (!done) {
      done = true;
      rejectCb(new Error('Sign-in was cancelled.'));
    }
    server.close();
  };
  const timer = setTimeout(() => {
    if (!done) {
      done = true;
      rejectCb(new Error('Sign-in timed out. Try again, or use the paste-the-URL option.'));
      server.close();
    }
  }, opts.timeoutMs ?? 10 * 60_000);
  callback.finally(() => clearTimeout(timer)).catch(() => {});
  opts.signal?.addEventListener('abort', close, { once: true });

  return { redirectUri: `http://127.0.0.1:${port}${opts.path}`, port, callback, close };
}
