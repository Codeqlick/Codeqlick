/**
 * Counters of the runner's routes (architecture 8.5, slice 2). In memory, as the API is one
 * process: a restart forgets them, which only ever lets a few more calls through.
 */

/** Calls a minute from a machine whose token and address were right. */
export const CALLS_PER_MINUTE = 120;
/** Refused calls a minute from one address, counted apart from the machine's allowance. */
export const FAILURES_PER_MINUTE = 60;
/** The longest a download may take. */
export const DOWNLOAD_MAX_MS = 10 * 60_000;

const WINDOW_MS = 60_000;
const MAX_KEYS = 10_000;
const PRUNE_EVERY_MS = 5_000;

/** A fixed window of a minute per key; keys of past windows are dropped, and there are few. */
export class WindowCounter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private lastPrune = 0;

  constructor(
    private readonly limit: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts one, and says whether it is within the limit. */
  hit(key: string): boolean {
    const now = this.now();
    const current = this.windows.get(key);
    if (current && now - current.start < WINDOW_MS) {
      current.count += 1;
      return current.count <= this.limit;
    }
    if (this.windows.size >= MAX_KEYS) this.prune(now);
    this.windows.set(key, { start: now, count: 1 });
    return true;
  }

  /** Past windows are swept at most every few seconds, so a flood doesn't make each call a sweep. */
  private prune(now: number): void {
    if (now - this.lastPrune >= PRUNE_EVERY_MS) {
      this.lastPrune = now;
      for (const [key, window] of this.windows) {
        if (now - window.start >= WINDOW_MS) this.windows.delete(key);
      }
    }
    // Still full of live windows (a flood from thousands of addresses): the oldest go.
    if (this.windows.size >= MAX_KEYS) {
      const oldest = this.windows.keys().next();
      if (!oldest.done) this.windows.delete(oldest.value);
    }
  }
}

/** One download at a time per machine; the place is free again when its connection ends. */
export class DownloadSlots {
  private readonly held = new Set<string>();

  /** A function that frees the place (safe to call twice), or null while it is taken. */
  acquire(key: string): (() => void) | null {
    if (this.held.has(key)) return null;
    this.held.add(key);
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      this.held.delete(key);
    };
  }

  isHeld(key: string): boolean {
    return this.held.has(key);
  }
}
