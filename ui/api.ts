// The renderer's only way to reach the host: the typed API the preload script exposes.
import type { RevRecApi } from '../ipc/contract';

declare global {
  interface Window {
    revrec: RevRecApi;
  }
}

export const api: RevRecApi = window.revrec;
export type * from '../ipc/contract';
