// Every secret (API keys, ChatGPT tokens, Precedera tokens) lives in one file under the app's
// userData folder, encrypted with Electron safeStorage (DPAPI on Windows), written atomically.
// Secrets are never written to settings, logs or the renderer.

import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';

export interface Cipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

export class SecureStorageUnavailableError extends Error {
  constructor() {
    super('Secure storage is not available on this computer, so keys and sign-ins cannot be saved.');
    this.name = 'SecureStorageUnavailableError';
  }
}

export class CredentialStore {
  private cache?: Record<string, string>;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private file: string,
    private cipher: Cipher,
  ) {}

  private async load(): Promise<Record<string, string>> {
    if (this.cache) return this.cache;
    let data: Buffer;
    try {
      data = await fs.readFile(this.file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return (this.cache = {});
      throw e;
    }
    if (!this.cipher.isAvailable()) throw new SecureStorageUnavailableError();
    try {
      this.cache = JSON.parse(this.cipher.decrypt(data)) as Record<string, string>;
    } catch {
      // Unreadable (for example, encrypted under another Windows user). Start fresh rather than crash;
      // the user signs in or re-enters keys.
      this.cache = {};
    }
    return this.cache;
  }

  /** Serializes writes so concurrent updates (a token refresh during a save) cannot interleave. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async persist(map: Record<string, string>): Promise<void> {
    if (!this.cipher.isAvailable()) throw new SecureStorageUnavailableError();
    await fs.mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    const handle = await fs.open(tmp, 'w', 0o600);
    try {
      await handle.writeFile(this.cipher.encrypt(JSON.stringify(map)));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, this.file);
  }

  async get(key: string): Promise<string | undefined> {
    return (await this.load())[key];
  }

  async getJson<T>(key: string): Promise<T | undefined> {
    const v = await this.get(key);
    return v === undefined ? undefined : (JSON.parse(v) as T);
  }

  set(key: string, value: string): Promise<void> {
    return this.exclusive(async () => {
      const map = { ...(await this.load()), [key]: value };
      await this.persist(map);
      this.cache = map;
    });
  }

  setJson(key: string, value: unknown): Promise<void> {
    return this.set(key, JSON.stringify(value));
  }

  delete(key: string): Promise<void> {
    return this.exclusive(async () => {
      const map = { ...(await this.load()) };
      if (!(key in map)) return;
      delete map[key];
      await this.persist(map);
      this.cache = map;
    });
  }

  async has(key: string): Promise<boolean> {
    return key in (await this.load());
  }
}
