import { Injectable } from '@nestjs/common';
import { CloudRunnersRepository } from './cloud-runners.repository.js';

/** What the guard needs to know of a trusted machine. */
export interface RunnerIdentity {
  id: string;
  tokenHash: string;
  address: string;
}

/** A refused call may use a list at most this old. */
export const DIRECTORY_TTL_MS = 10_000;

/**
 * The trusted machines (one or two rows) kept in memory, so that calls with a wrong token cost no
 * query: the list is read again at most every few seconds, and at once when an administrator
 * changes a machine (the API is one process). The sync itself checks the database again.
 */
@Injectable()
export class CloudRunnerDirectory {
  private byHash = new Map<string, RunnerIdentity>();
  private loadedAt = 0;
  /** The generation the list in memory was read in. */
  private loadedGeneration = -1;
  private generation = 0;
  private loading?: Promise<void>;

  constructor(private readonly repository: CloudRunnersRepository) {}

  /** The next lookup reads the list again. */
  invalidate(): void {
    this.generation += 1;
  }

  async find(tokenHash: string, now = Date.now()): Promise<RunnerIdentity | undefined> {
    // A list read before the last change is never used, also one that was being read when the
    // change was made and that this call joined.
    for (let attempt = 0; attempt < 3 && this.stale(now); attempt += 1) await this.load(now);
    return this.byHash.get(tokenHash);
  }

  private stale(now: number): boolean {
    return now - this.loadedAt >= DIRECTORY_TTL_MS || this.loadedGeneration !== this.generation;
  }

  private load(now: number): Promise<void> {
    this.loading ??= (async () => {
      const generation = this.generation;
      try {
        const rows = await this.repository.trusted();
        this.byHash = new Map(rows.map((row) => [row.tokenHash, row]));
        this.loadedAt = now;
        this.loadedGeneration = generation;
      } finally {
        this.loading = undefined;
      }
    })();
    return this.loading;
  }
}
