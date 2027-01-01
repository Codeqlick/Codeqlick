import { writeAll } from './writeall.ts';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Api } from './api.ts';
import { AppFault } from './instance.ts';
import type { Definition } from './list.ts';
import { Mutex } from './mutex.ts';
import { instancesDir, type Settings, tmpDir } from './settings.ts';
import { fsyncDir, writeFileAtomic } from './state.ts';
import { ArchiveRefused, unpackTarGz } from './targz.ts';

const run = promisify(execFile);

/** Everything on the apps' disk: artifacts downloaded, unpacked and kept per instance. */
export const isInstanceId = (id: string): boolean => ID.test(id);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MARKER = '.artifact';

export class Work {
  private readonly instances: string;
  private readonly tmp: string;
  private readonly downloads = new Mutex();
  private readonly api: Api;

  constructor(settings: Settings, api: Api) {
    this.instances = instancesDir(settings);
    this.tmp = tmpDir(settings);
    this.api = api;
  }

  async init(): Promise<void> {
    await mkdir(this.instances, { recursive: true, mode: 0o755 });
    await chmod(this.instances, 0o755);
    // Temporary files and folders belong to no instance after a restart: always deleted.
    await rm(this.tmp, { recursive: true, force: true });
    await mkdir(this.tmp, { recursive: true, mode: 0o700 });
  }

  /** Never anything but an instance's own folder: a label or a list is not trusted for a path. */
  folder(id: string): string {
    if (!ID.test(id)) throw new Error('an instance id is a UUID');
    return join(this.instances, id);
  }

  /** Beside the folder, written once it is in place: the SHA-256 of the artifact it holds. */
  private marker(id: string): string {
    return `${this.folder(id)}${MARKER}`;
  }

  async exists(id: string): Promise<boolean> {
    try {
      return (await stat(this.folder(id))).isDirectory();
    } catch {
      return false;
    }
  }

  /** Is the folder there, and unpacked from exactly this definition's artifact? */
  async holds(definition: Definition): Promise<boolean> {
    if (!(await this.exists(definition.id))) return false;
    try {
      return (
        (await readFile(this.marker(definition.id), 'utf8')).trim() === definition.artifact.sha256
      );
    } catch {
      return false;
    }
  }

  /** Folders of instances that are not in `keep`: only called once a valid list is held. */
  async sweep(keep: ReadonlySet<string>): Promise<string[]> {
    const removed: string[] = [];
    for (const name of await readdir(this.instances)) {
      if (keep.has(name.endsWith(MARKER) ? name.slice(0, -MARKER.length) : name)) continue;
      await rm(join(this.instances, name), { recursive: true, force: true });
      removed.push(name);
    }
    return removed;
  }

  async remove(id: string): Promise<void> {
    await rm(this.marker(id), { force: true });
    await rm(this.folder(id), { recursive: true, force: true });
  }

  /** Download, check, unpack, sync, rename. A folder already there is the artifact, kept. */
  async prepare(definition: Definition, signal: AbortSignal): Promise<void> {
    if (await this.holds(definition)) return;
    await this.downloads.run(async () => {
      signal.throwIfAborted();
      if (await this.holds(definition)) return;
      const token = randomBytes(6).toString('hex');
      const file = join(this.tmp, `${definition.id}.${token}.tgz`);
      const folder = join(this.tmp, `${definition.id}.${token}.dir`);
      try {
        const handle = await open(file, 'wx', 0o600);
        try {
          await this.api.download(
            definition.id,
            definition.artifact,
            async () => ({ write: (chunk) => writeAll(handle, chunk) }),
            signal,
          );
        } finally {
          await handle.close();
        }
        await mkdir(folder, { mode: 0o755 });
        await chmod(folder, 0o755);
        try {
          await unpackTarGz(chunks(file, signal), folder);
        } catch (error) {
          if (error instanceof ArchiveRefused)
            throw new AppFault(`the archive was refused: ${error.message}`);
          throw error;
        }
        signal.throwIfAborted();
        await syncFolder(folder);
        // A folder from another artifact of the same app (changed while the runner was down).
        await this.remove(definition.id);
        await rename(folder, this.folder(definition.id));
        await fsyncDir(this.instances);
        await writeFileAtomic(this.marker(definition.id), definition.artifact.sha256, 0o644);
      } finally {
        // Neither a link nor a file inside is followed: `rm` unlinks them.
        await rm(file, { force: true });
        await rm(folder, { recursive: true, force: true });
      }
    }, signal);
  }
}

async function* chunks(file: string, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const stream = createReadStream(file, { highWaterMark: 256 * 1024 });
  try {
    for await (const chunk of stream) {
      signal.throwIfAborted();
      yield chunk as Buffer;
    }
  } finally {
    stream.destroy();
  }
}

/** Flushes the whole folder to disk (`sync -f` is `syncfs`); on other systems tests need not. */
export async function syncFolder(folder: string): Promise<void> {
  if (process.platform !== 'linux') return;
  await run('sync', ['-f', folder], { timeout: 5 * 60_000 });
}
