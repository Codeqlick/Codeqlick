import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { type Definition, InvalidList, parseList } from './list.ts';

/**
 * What the runner keeps on disk, in `/var/lib/codeqlick-runner-state` (architecture 8.5): the last
 * valid list (it holds the apps' variables, so mode 600) and the definitions that have been
 * `running` once. Every write goes to a temporary file, is synced and renamed.
 */

export async function fsyncDir(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function writeFileAtomic(path: string, content: string, mode = 0o600): Promise<void> {
  const dir = join(path, '..');
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(temporary, 'wx', mode);
  try {
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    // A full disk must not also leave its half-written file behind.
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  await fsyncDir(dir);
}

export type SavedList =
  | { status: 'none' }
  | { status: 'corrupt'; reason: string }
  | { status: 'valid'; list: Definition[] };

export class Store {
  private readonly listPath: string;
  private readonly ranPath: string;
  private ran = new Set<string>();

  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    this.listPath = join(dir, 'list.json');
    this.ranPath = join(dir, 'ran-once.json');
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    try {
      const parsed = JSON.parse(await readFile(this.ranPath, 'utf8')) as unknown;
      if (Array.isArray(parsed))
        this.ran = new Set(parsed.filter((item): item is string => typeof item === 'string'));
    } catch {
      // Nothing known: an app that ran before is treated like a new one, and fails sooner. Safe.
      this.ran = new Set();
    }
  }

  /** The last valid list. A missing or damaged file is never a reason to delete anything. */
  async readList(): Promise<SavedList> {
    let raw: string;
    try {
      raw = await readFile(this.listPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'none' };
      return { status: 'corrupt', reason: `cannot be read: ${(error as Error).message}` };
    }
    try {
      return { status: 'valid', list: parseList(JSON.parse(raw)) };
    } catch (error) {
      const reason = error instanceof InvalidList ? error.message : 'not JSON';
      return { status: 'corrupt', reason };
    }
  }

  async writeList(list: readonly Definition[]): Promise<void> {
    // The API's own form, so what is read back goes through the same checks.
    const instances = list.map((item) => ({
      ...item,
      nodeVersion: String(item.nodeVersion),
      env: Object.fromEntries(item.env),
    }));
    await writeFileAtomic(this.listPath, JSON.stringify({ instances }));
  }

  hasRun(key: string): boolean {
    return this.ran.has(key);
  }

  /** Remembers that this definition of this app has been `running`. */
  async markRan(key: string): Promise<void> {
    if (this.ran.has(key)) return;
    this.ran.add(key);
    await writeFileAtomic(this.ranPath, JSON.stringify([...this.ran]));
  }

  /** Forgets what is not in the list any more. */
  async keepOnly(keys: ReadonlySet<string>): Promise<void> {
    const kept = [...this.ran].filter((key) => keys.has(key));
    if (kept.length === this.ran.size) return;
    this.ran = new Set(kept);
    await writeFileAtomic(this.ranPath, JSON.stringify(kept));
  }
}
