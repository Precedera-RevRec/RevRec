// Preload: exposes the typed API to the sandboxed renderer through contextBridge. The renderer
// has no Node access; every call goes to an allow-listed IPC channel.

import { contextBridge, ipcRenderer } from 'electron';
import { PROGRESS_CHANNEL, type RevRecApi, type RunProgressDto } from './contract';

const call =
  (channel: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(channel, ...args);

const api: RevRecApi = {
  app: { info: call('app:info'), completeFirstRun: call('app:completeFirstRun'), open: call('app:open') } as RevRecApi['app'],
  providers: {
    list: call('providers:list'),
    add: call('providers:add'),
    remove: call('providers:remove'),
    test: call('providers:test'),
    models: call('providers:models'),
    presets: call('providers:presets'),
    selection: call('providers:selection'),
    setSelection: call('providers:setSelection'),
  } as RevRecApi['providers'],
  chatgpt: {
    status: call('chatgpt:status'),
    signIn: call('chatgpt:signIn'),
    cancelSignIn: call('chatgpt:cancelSignIn'),
    signOut: call('chatgpt:signOut'),
    welcomeShown: call('chatgpt:welcomeShown'),
  } as RevRecApi['chatgpt'],
  precedera: {
    status: call('precedera:status'),
    connect: call('precedera:connect'),
    completeWithUrl: call('precedera:completeWithUrl'),
    cancel: call('precedera:cancel'),
    disconnect: call('precedera:disconnect'),
    setApiKey: call('precedera:setApiKey'),
    setGuidanceEnabled: call('precedera:setGuidanceEnabled'),
    account: call('precedera:account'),
  } as RevRecApi['precedera'],
  workflows: { list: call('workflows:list') } as RevRecApi['workflows'],
  runs: {
    pickFiles: call('runs:pickFiles'),
    intake: call('runs:intake'),
    disclose: call('runs:disclose'),
    start: call('runs:start'),
    resume: call('runs:resume'),
    cancel: call('runs:cancel'),
    list: call('runs:list'),
    get: call('runs:get'),
    saveWorkbook: call('runs:saveWorkbook'),
    remove: call('runs:remove'),
    onProgress: (cb: (e: RunProgressDto) => void) => {
      const listener = (_e: unknown, payload: RunProgressDto) => cb(payload);
      ipcRenderer.on(PROGRESS_CHANNEL, listener);
      return () => ipcRenderer.removeListener(PROGRESS_CHANNEL, listener);
    },
  } as RevRecApi['runs'],
};

contextBridge.exposeInMainWorld('revrec', api);
