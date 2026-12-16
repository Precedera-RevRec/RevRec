// Launch smoke test, run only when REVREC_SMOKE_DIR is set in a development build. Checks that the
// renderer has no Node access and the bridge is present, opens the bundled sample, captures
// screenshots of the main screens, then quits. Never active in normal use.

import { app, session, type BrowserWindow } from 'electron';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { readSse } from '../providers/http';
import { isProxyError } from '../engine/errors';
import { NETWORK_PARTITION, createSystemFetch } from './net-fetch';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Points the app's network session at a local proxy that refuses HTTPS connections, and checks
 * that the app's fetch reports each refusal as a ProxyError naming the host. Restores the
 * system proxy afterwards.
 */
async function checkProxyRefusals(): Promise<Record<string, unknown>> {
  let answer = '';
  const proxy = http.createServer((_req, res) => res.writeHead(502).end());
  proxy.on('connect', (_req, sock) => {
    sock.write(answer);
    setTimeout(() => sock.destroy(), 300);
  });
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', () => r()));
  const ses = session.fromPartition(NETWORK_PARTITION, { cache: false });
  await ses.setProxy({ proxyRules: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` });
  await ses.forceReloadProxyConfig();
  await ses.closeAllConnections();
  const f = createSystemFetch();
  const attempt = async (response: string) => {
    answer = response;
    const e = await f('https://api.openai.com/v1/models').then(() => undefined, (err: unknown) => err);
    return isProxyError(e) ? `${e.problem}:${e.host}` : `not a proxy error: ${String(e)}`;
  };
  try {
    return {
      passwordProxy: await attempt('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="corp"\r\nProxy-Connection: close\r\nContent-Length: 0\r\n\r\n'),
      blockingProxy: await attempt('HTTP/1.1 403 Forbidden\r\nProxy-Connection: close\r\nContent-Length: 0\r\n\r\n'),
    };
  } finally {
    await ses.setProxy({ mode: 'system' });
    await ses.closeAllConnections();
    proxy.close();
  }
}

/**
 * Exercises the app's system fetch the way the providers and the MCP SDK use it: a URL object,
 * a form body, an abort signal, and a streamed event-stream response read incrementally.
 */
async function checkSystemFetch(): Promise<Record<string, unknown>> {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url === '/form') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ contentType: req.headers['content-type'], body, auth: req.headers.authorization }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"n":1}\n\n');
      setTimeout(() => res.end('data: {"n":2}\n\ndata: [DONE]\n\n'), 50);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const f = createSystemFetch();
  try {
    const form = await f(new URL(`${base}/form`), {
      method: 'POST',
      headers: { Authorization: 'Bearer test' },
      body: new URLSearchParams({ grant_type: 'refresh_token', token: 'abc' }),
      signal: new AbortController().signal,
    });
    const echoed = (await form.json()) as { contentType?: string; body?: string; auth?: string };
    const stream = await f(`${base}/sse`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    const events: string[] = [];
    for await (const ev of readSse(stream.body!)) events.push(ev.data);
    return {
      formBodySent: echoed.body === 'grant_type=refresh_token&token=abc' && /application\/x-www-form-urlencoded/.test(echoed.contentType ?? ''),
      headersSent: echoed.auth === 'Bearer test',
      streamRead: events.join('|') === '{"n":1}|{"n":2}|[DONE]',
    };
  } finally {
    server.close();
  }
}

export async function runSmoke(win: BrowserWindow, outDir: string): Promise<void> {
  const results: Record<string, unknown> = {};
  const shot = async (name: string) => {
    await wait(600);
    const img = await win.webContents.capturePage();
    await fs.writeFile(join(outDir, `${name}.png`), img.toPNG());
  };
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const click = (text: string) =>
    js<boolean>(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim().startsWith(${JSON.stringify(text)})); if (b) b.click(); return !!b; })()`);
  try {
    await fs.mkdir(outDir, { recursive: true });
    // Partner Center desktop screenshots: 1366 x 768 or larger.
    win.setContentSize(1366, 768);
    await new Promise<void>((r) => (win.webContents.isLoading() ? win.webContents.once('did-finish-load', () => r()) : r()));
    results.systemFetch = await checkSystemFetch();
    results.proxyRefusals = await checkProxyRefusals();
    results.noNodeInRenderer = await js<boolean>("typeof window.require === 'undefined' && typeof window.process === 'undefined' && typeof window.module === 'undefined'");
    results.bridgePresent = await js<boolean>("typeof window.revrec === 'object' && typeof window.revrec.runs.start === 'function'");
    await shot('1-first-run');
    results.openedSample = await click('Open the sample review');
    await shot('2-sample-run');
    results.sampleShowsResult = await js<boolean>("document.body.innerText.includes('Source quotes verified') && document.body.innerText.includes('24 of 24')");
    await click('Settings');
    await shot('3-settings');
    results.settingsShowsChatGPT = await js<boolean>("document.body.innerText.includes('Continue with ChatGPT')");
    await click('New review');
    await shot('4-new-review');
    await click('About');
    await shot('5-about');
  } catch (e) {
    results.error = (e as Error).message;
  }
  await fs.writeFile(join(outDir, 'smoke.json'), JSON.stringify(results, null, 2));
  app.quit();
}
