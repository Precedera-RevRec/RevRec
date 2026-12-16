// IPC handlers: each channel maps to one Host method. Arguments from the renderer are validated
// here, since the renderer is treated as untrusted.

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { ExternalLink, RevRecApi } from './contract';
import type { Host } from './host';
import type { ChatGPTAuth } from '../auth/chatgpt';
import type { PrecederaAuth } from '../auth/precedera';
import type { Settings } from '../auth/settings';

const ModelChoice = z.object({ source: z.string().max(80), model: z.string().max(200) });
const SelectionSchema = z.object({ analyze: ModelChoice.optional(), review: ModelChoice.optional() });
const FileSchema = z.object({ name: z.string().min(1).max(255), data: z.instanceof(Uint8Array) });
const LINKS = ['privacy', 'support', 'report-problem', 'chatgpt-usage', 'chatgpt-settings', 'precedera-purchase', 'precedera-account', 'source'] as const;

export interface HandlerDeps {
  host: Host;
  chatgpt: ChatGPTAuth;
  precedera: PrecederaAuth;
  settings: Settings;
  appInfo: () => Awaited<ReturnType<RevRecApi['app']['info']>>;
  openLink: (link: ExternalLink) => Promise<void>;
  pickFiles: () => ReturnType<RevRecApi['runs']['pickFiles']>;
  isTrustedSender: (e: IpcMainInvokeEvent) => boolean;
}

export function registerHandlers(d: HandlerDeps): void {
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => Promise<R> | R) => {
    ipcMain.handle(channel, async (e, ...args) => {
      if (!d.isTrustedSender(e)) throw new Error('Untrusted sender.');
      return fn(...(args as A));
    });
  };

  handle('app:info', () => d.appInfo());
  handle('app:completeFirstRun', () => {
    d.settings.update((s) => {
      s.firstRunDone = true;
    });
  });
  handle('app:open', (link: unknown) => d.openLink(z.enum(LINKS).parse(link)));

  handle('providers:list', () => d.host.listProviders());
  handle('providers:add', (input: unknown) =>
    d.host.addProvider(
      z
        .object({ kind: z.enum(['openai-api-key', 'anthropic', 'gemini', 'openai-compatible']), label: z.string().max(60).optional(), key: z.string().max(500), baseUrl: z.string().max(300).optional() })
        .parse(input),
    ),
  );
  handle('providers:remove', (id: unknown) => d.host.removeProvider(z.string().parse(id)));
  handle('providers:test', (id: unknown) => d.host.testProvider(z.string().parse(id)));
  handle('providers:models', (source: unknown) => d.host.models(z.string().parse(source)));
  handle('providers:presets', () => d.host.presets());
  handle('providers:selection', () => d.host.selection());
  handle('providers:setSelection', (sel: unknown) => d.host.setSelection(SelectionSchema.parse(sel)));

  handle('chatgpt:status', () => d.chatgpt.status());
  handle('chatgpt:signIn', (opts: unknown) => d.host.chatgptSignIn(z.object({ addAccount: z.boolean().optional(), reconsent: z.boolean().optional() }).optional().parse(opts) ?? {}));
  handle('chatgpt:cancelSignIn', () => d.chatgpt.cancelSignIn());
  handle('chatgpt:signOut', () => d.chatgpt.signOut());
  handle('chatgpt:welcomeShown', () => d.chatgpt.markWelcomeShown());

  handle('precedera:status', async () => ({ ...(await d.precedera.status()), guidanceEnabled: d.settings.get().guidanceEnabled }));
  handle('precedera:connect', async () => {
    try {
      await d.precedera.connect();
      d.settings.update((s) => {
        s.guidanceEnabled = true;
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  });
  handle('precedera:completeWithUrl', async (url: unknown) => {
    try {
      await d.precedera.completeWithPastedUrl(z.string().max(4000).parse(url));
      d.settings.update((s) => {
        s.guidanceEnabled = true;
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  });
  handle('precedera:cancel', () => d.precedera.cancel());
  handle('precedera:disconnect', async () => {
    const r = await d.precedera.disconnect();
    d.settings.update((s) => {
      s.guidanceEnabled = false;
    });
    return r;
  });
  handle('precedera:setApiKey', async (key: unknown) => {
    await d.precedera.setApiKey(z.string().max(500).nullable().parse(key));
    if (key) {
      d.settings.update((s) => {
        s.guidanceEnabled = true;
      });
    }
  });
  handle('precedera:account', () => d.host.precederaAccount());
  handle('precedera:setGuidanceEnabled', (v: unknown) => {
    d.settings.update((s) => {
      s.guidanceEnabled = z.boolean().parse(v);
    });
  });

  handle('workflows:list', () => d.host.workflows());

  handle('runs:pickFiles', () => d.pickFiles());
  handle('runs:intake', (files: unknown) => d.host.intake(z.array(FileSchema).max(20).parse(files)));
  handle('runs:disclose', (sel: unknown, useGuidance: unknown) =>
    d.host.disclose(SelectionSchema.parse(sel), z.boolean().parse(useGuidance)),
  );
  handle('runs:start', (input: unknown) =>
    d.host.start(
      z
        .object({ intakeId: z.string(), workflowId: z.string(), fields: z.record(z.string(), z.string().max(20000)), selection: SelectionSchema, useGuidance: z.boolean() })
        .parse(input),
    ),
  );
  handle('runs:resume', (id: unknown, sel: unknown) => d.host.resume(z.string().parse(id), SelectionSchema.optional().parse(sel)));
  handle('runs:cancel', (id: unknown) => d.host.cancel(z.string().parse(id)));
  handle('runs:list', () => d.host.listRuns());
  handle('runs:get', (id: unknown) => d.host.getRun(z.string().parse(id)));
  handle('runs:saveWorkbook', (id: unknown) => d.host.saveWorkbook(z.string().parse(id)));
  handle('runs:remove', (id: unknown) => d.host.removeRun(z.string().parse(id)));
}
