// Local version history of shows: autosave drafts and named checkpoints.
// TypeScript port of showHistory.cjs (same file format and behaviour).
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const draftLimit = 10;

export interface VersionedShow {
  id: string;
  title?: string;
  [key: string]: unknown;
}

export interface VersionRecord {
  name: string;
  time: number;
  show: VersionedShow;
}

export interface VersionRow {
  key: string;
  name: string;
  time: number;
  id: string;
  title?: string;
}

export interface ShowHistoryStore {
  read: (key: string) => Promise<VersionRecord>;
  list: () => Promise<VersionRow[]>;
  save: (show: VersionedShow, name?: string) => Promise<string>;
}

export function createHistory(directory: string): ShowHistoryStore {
  const bucket = (id: string) => createHash('sha256').update(id).digest('hex');
  const filename = (key: string) => {
    if (!/^[a-f0-9]{64}-(draft|named)-\d+-[a-f0-9-]{36}$/.test(key)) {
      throw new Error('Invalid version key');
    }
    return path.join(directory, key + '.json');
  };

  async function keys(): Promise<string[]> {
    await fs.mkdir(directory, { recursive: true });
    return (await fs.readdir(directory))
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -5));
  }

  async function read(key: string): Promise<VersionRecord> {
    return JSON.parse(await fs.readFile(filename(key), 'utf8')) as VersionRecord;
  }

  async function list(): Promise<VersionRow[]> {
    const rows: VersionRow[] = [];
    for (const key of await keys()) {
      try {
        const { name, time, show } = await read(key);
        rows.push({ key, name, time, id: show.id, title: show.title });
      } catch (error) {
        console.warn('Could not read show version', key, (error as Error).message);
      }
    }
    return rows.sort((a, b) => b.time - a.time);
  }

  async function save(show: VersionedShow, name = ''): Promise<string> {
    const prefix = bucket(show.id) + (name ? '-named-' : '-draft-');
    const existing = (await keys()).filter((key) => key.startsWith(prefix)).sort().reverse();
    if (!name && existing.length) {
      const latest = await read(existing[0]).catch(() => null);
      if (latest && JSON.stringify(latest.show) === JSON.stringify(show)) return existing[0];
    }
    const time = Math.max(Date.now(), Number(existing[0]?.split('-')[2] || 0) + 1);
    const key = prefix + time + '-' + randomUUID();
    const target = filename(key);
    await fs.writeFile(target + '.tmp', JSON.stringify({ name, time, show }));
    await fs.rename(target + '.tmp', target);
    if (!name) {
      for (const old of existing.slice(draftLimit - 1)) {
        await fs.rm(filename(old), { force: true });
      }
    }
    return key;
  }

  let pending: Promise<unknown> = Promise.resolve();
  return {
    read,
    list,
    save(show: VersionedShow, name?: string) {
      const result = pending.then(() => save(show, name));
      pending = result.catch(() => {});
      return result;
    },
  };
}
