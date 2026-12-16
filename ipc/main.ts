// Electron main process: the only layer that touches the OS, disk or secrets. Creates the window
// with secure defaults, wires the services and registers IPC. No self-update: the Microsoft Store
// delivers updates. No registry edits, services, startup tasks or admin prompts.

import { app, BrowserWindow, dialog, Menu, safeStorage, session, shell, type IpcMainInvokeEvent } from 'electron';
import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { ChatGPTAuth } from '../auth/chatgpt';
import { CredentialStore, type Cipher } from '../auth/credential-store';
import { PrecederaAuth } from '../auth/precedera';
import type { RunRecord } from '../engine/runner';
import { RunStore } from '../history/run-store';
import sampleRun from '../history/sample/sample-run.json';
import appConfig from '../app.config.json';
import testedModels from '../tested-models.json';
import { PROGRESS_CHANNEL, type ExternalLink, type IntakeFile } from './contract';
import { ElectronSettings } from './electron-settings';
import { registerHandlers } from './handlers';
import { Host } from './host';
import { createSystemFetch } from './net-fetch';

export const APP_NAME = 'Precedera RevRec';
app.setName(APP_NAME);

let win: BrowserWindow | undefined;

const cipher: Cipher = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (s) => safeStorage.encryptString(s),
  decrypt: (b) => safeStorage.decryptString(b),
};

const LINKS: Record<ExternalLink, string> = {
  privacy: appConfig.privacyPolicyUrl,
  support: appConfig.supportUrl,
  'report-problem': appConfig.reportProblemUrl,
  source: appConfig.sourceUrl,
  'chatgpt-usage': appConfig.chatgptUsageUrl,
  'chatgpt-settings': appConfig.chatgptSettingsUrl,
  'precedera-account': appConfig.precederaAccountUrl,
  'precedera-purchase': appConfig.precederaPurchaseUrl,
};

/** Only https links go to the system browser. */
async function openExternal(url: string): Promise<void> {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('Refusing to open a non-https link.');
  await shell.openExternal(u.toString());
}

function rendererUrl(): string | undefined {
  return !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
}

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    title: APP_NAME,
    icon: join(app.getAppPath(), 'build', 'brand', 'window-icon.png'),
    backgroundColor: '#f8fafc',
    show: false,
    webPreferences: {
      preload: join(app.getAppPath(), 'out', 'preload', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    },
  });
  w.once('ready-to-show', () => w.show());
  // The renderer never navigates away or opens windows; links go to the system browser via IPC.
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e, url) => {
    if (url !== w.webContents.getURL()) e.preventDefault();
  });
  const dev = rendererUrl();
  if (dev) void w.loadURL(dev);
  else void w.loadFile(join(app.getAppPath(), 'out', 'renderer', 'index.html'));
  return w;
}

function isTrustedSender(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  const dev = rendererUrl();
  return (!!win && e.sender === win.webContents) && (url.startsWith('file://') || (!!dev && url.startsWith(dev)));
}

async function pickFiles(): Promise<IntakeFile[]> {
  const r = await dialog.showOpenDialog(win!, {
    title: 'Add contract documents',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Contracts (PDF, Word)', extensions: ['pdf', 'docx'] }],
  });
  if (r.canceled) return [];
  const out: IntakeFile[] = [];
  for (const p of r.filePaths.slice(0, 20)) out.push({ name: basename(p), data: new Uint8Array(await fs.readFile(p)) });
  return out;
}

async function saveFile(defaultName: string, data: Uint8Array): Promise<{ saved: boolean; path?: string }> {
  const r = await dialog.showSaveDialog(win!, {
    title: 'Save the checklist workbook',
    defaultPath: join(app.getPath('documents'), defaultName),
    filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
  });
  if (r.canceled || !r.filePath) return { saved: false };
  await fs.writeFile(r.filePath, data);
  return { saved: true, path: r.filePath };
}

async function main(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  const smokeDir = !app.isPackaged ? process.env.REVREC_SMOKE_DIR : undefined;
  if (smokeDir) app.setPath('userData', join(smokeDir, 'userData'));
  await app.whenReady();
  Menu.setApplicationMenu(null);

  // Content Security Policy for every response the renderer loads.
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    const dev = rendererUrl();
    const csp = dev
      ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws:; img-src 'self' data:"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
    cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  // Always resolve the data folder this way: a packaged app's folder can be redirected per package.
  const userData = app.getPath('userData');
  const settings = new ElectronSettings(userData);
  const store = new CredentialStore(join(userData, 'credentials.bin'), cipher);
  const runs = new RunStore(join(userData, 'runs'), sampleRun as unknown as RunRecord);
  // Every network call goes through Chromium's stack, so the system proxy and certificate store apply.
  const systemFetch = createSystemFetch();
  const chatgpt = new ChatGPTAuth({ settings, store, openExternal, appName: APP_NAME, fetch: systemFetch });
  const precedera = new PrecederaAuth({ settings, store, openExternal, appName: APP_NAME, fetch: systemFetch, clientId: appConfig.precederaClientId || undefined });
  const host = new Host({
    settings,
    store,
    runs,
    chatgpt,
    precedera,
    appVersion: app.getVersion(),
    testedModels: testedModels.tested as { provider: string; model: string }[],
    emit: (e) => win?.webContents.send(PROGRESS_CHANNEL, e),
    saveFile,
    providerDeps: { fetch: systemFetch },
    guidanceFetch: systemFetch,
  });

  registerHandlers({
    host,
    chatgpt,
    precedera,
    settings,
    isTrustedSender,
    pickFiles,
    openLink: (link) => openExternal(LINKS[link]),
    appInfo: () => ({
      name: APP_NAME,
      version: app.getVersion(),
      license: 'Apache-2.0',
      firstRunDone: settings.get().firstRunDone,
      storeBuild: !!process.windowsStore,
    }),
  });

  win = createWindow();
  if (smokeDir) void import('./smoke').then((m) => m.runSmoke(win!, smokeDir));
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.on('window-all-closed', () => app.quit());
}

void main();
