// Non-secret settings. Never holds keys or tokens: those live in the credential store.

import type { KeyProviderConfig } from '../providers';

export interface ModelChoice {
  /** "chatgpt-plan" or the instance id of a saved API-key provider. */
  source: string;
  model: string;
}

export interface ChatGPTAccount {
  /** Validated ID token subject. */
  sub: string;
  email?: string;
  /** Client ID issued at first registration for this account; reused for later sign-ins. */
  clientId: string;
  planEnabled: boolean;
}

export interface SettingsData {
  firstRunDone: boolean;
  providers: KeyProviderConfig[];
  selection?: { analyze?: ModelChoice; review?: ModelChoice };
  guidanceEnabled: boolean;
  chatgpt: {
    /** Stable per-install host identifier (ext_agent_host_id). Not a secret. */
    hostId?: string;
    accounts: ChatGPTAccount[];
    activeSub?: string;
    welcomeShown: boolean;
  };
  precedera: {
    /** OAuth client registered with the Precedera authorization server (public client, no secret). */
    clientInformation?: Record<string, unknown>;
    email?: string;
    mode?: 'oauth' | 'api_key';
  };
}

export const DEFAULT_SETTINGS: SettingsData = {
  firstRunDone: false,
  providers: [],
  guidanceEnabled: false,
  chatgpt: { accounts: [], welcomeShown: false },
  precedera: {},
};

export interface Settings {
  get(): SettingsData;
  update(fn: (s: SettingsData) => void): SettingsData;
}

/** In-memory settings, for tests. */
export class MemorySettings implements Settings {
  private data: SettingsData;
  constructor(initial: Partial<SettingsData> = {}) {
    this.data = { ...structuredClone(DEFAULT_SETTINGS), ...structuredClone(initial) };
  }
  get(): SettingsData {
    return structuredClone(this.data);
  }
  update(fn: (s: SettingsData) => void): SettingsData {
    const next = structuredClone(this.data);
    fn(next);
    this.data = next;
    return this.get();
  }
}

const SECRET_LIKE = /(sk-|sk_|AIza|xai-|gmcp_|eyJ[A-Za-z0-9_-]{10,}\.)/;

/** Defensive check before persisting: settings must never contain anything key- or token-shaped. */
export function assertNoSecrets(data: SettingsData): void {
  const text = JSON.stringify({ ...data, precedera: { ...data.precedera, clientInformation: undefined } });
  if (SECRET_LIKE.test(text)) throw new Error('Refusing to write a secret into settings.');
}
