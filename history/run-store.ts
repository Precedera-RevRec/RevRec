// Local run records: source text, step outputs (including extracted facts) and final JSON, so a
// run can be resumed after a failure or re-rendered without new model calls. Stored as JSON files
// under the app's userData folder. Never contains keys or tokens.

import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { RunRecord } from '../engine/runner';

export interface RunSummary {
  id: string;
  title: string;
  workflowId: string;
  createdAt: string;
  updatedAt: string;
  status: RunRecord['status'];
  sample: boolean;
  documents: string[];
  provider?: string;
}

export function summarize(r: RunRecord): RunSummary {
  return {
    id: r.id,
    title: r.title,
    workflowId: r.workflowId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    status: r.status,
    sample: !!r.sample,
    documents: r.inputs.documents.map((d) => d.name),
    provider: r.providers ? `${r.providers.analyze.providerLabel} · ${r.providers.analyze.model}` : undefined,
  };
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export class RunStore {
  constructor(
    private dir: string,
    private sample?: RunRecord,
  ) {}

  private file(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error('Invalid run id.');
    return join(this.dir, `${id}.json`);
  }

  async save(record: RunRecord): Promise<void> {
    if (record.sample) return;
    await fs.mkdir(this.dir, { recursive: true });
    const path = this.file(record.id);
    const tmp = `${path}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(record), { mode: 0o600 });
    // On Windows, renaming over a file fails with EPERM, EACCES or EBUSY while another process
    // (antivirus, an indexer, or this app's own read of the record) has the destination open.
    // The handle is held for milliseconds, so wait and retry instead of failing the run.
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, path);
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt >= 9 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) {
          await fs.rm(tmp, { force: true }).catch(() => {});
          throw e;
        }
        await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
      }
    }
  }

  async get(id: string): Promise<RunRecord | undefined> {
    if (this.sample && id === this.sample.id) return structuredClone(this.sample);
    try {
      return JSON.parse(await fs.readFile(this.file(id), 'utf8')) as RunRecord;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  }

  async list(): Promise<RunSummary[]> {
    let names: string[];
    try {
      names = (await fs.readdir(this.dir)).filter((n) => n.endsWith('.json'));
    } catch {
      names = [];
    }
    const out: RunSummary[] = [];
    for (const n of names) {
      try {
        out.push(summarize(JSON.parse(await fs.readFile(join(this.dir, n), 'utf8')) as RunRecord));
      } catch {
        // skip unreadable records
      }
    }
    out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return this.sample ? [...out, summarize(this.sample)] : out;
  }

  async delete(id: string): Promise<void> {
    if (this.sample && id === this.sample.id) return;
    await fs.rm(this.file(id), { force: true });
  }
}
