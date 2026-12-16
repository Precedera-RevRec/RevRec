// Settings persisted with electron-store under the app's userData folder. Never holds keys or
// tokens: every write is checked by assertNoSecrets.

import Store from 'electron-store';
import { DEFAULT_SETTINGS, assertNoSecrets, type Settings, type SettingsData } from '../auth/settings';

export class ElectronSettings implements Settings {
  private store: Store<{ data: SettingsData }>;

  constructor(cwd: string) {
    this.store = new Store<{ data: SettingsData }>({ name: 'settings', cwd, defaults: { data: DEFAULT_SETTINGS } });
  }

  get(): SettingsData {
    const d = this.store.get('data');
    return structuredClone({ ...DEFAULT_SETTINGS, ...d, chatgpt: { ...DEFAULT_SETTINGS.chatgpt, ...d.chatgpt }, precedera: { ...DEFAULT_SETTINGS.precedera, ...d.precedera } });
  }

  update(fn: (s: SettingsData) => void): SettingsData {
    const next = this.get();
    fn(next);
    assertNoSecrets(next);
    this.store.set('data', next);
    return this.get();
  }
}
