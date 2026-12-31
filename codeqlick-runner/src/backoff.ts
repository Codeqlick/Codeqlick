import { TIMING } from './limits.ts';

/** 1, 2, 4... up to 60 seconds, for the n-th failure in a row (0 is the first). */
export function backoffMs(failures: number): number {
  if (!Number.isInteger(failures) || failures < 0) return TIMING.backoffFirstMs;
  return Math.min(TIMING.backoffMaxMs, TIMING.backoffFirstMs * 2 ** Math.min(failures, 20));
}

/** Crashes of one app, to know when it is flapping. */
export class CrashLog {
  private times: number[] = [];

  record(at: number): void {
    this.times.push(at);
    this.prune(at);
  }

  private prune(now: number): void {
    this.times = this.times.filter((time) => now - time < TIMING.flapWindowMs);
  }

  /** Three crashes within ten minutes: the route waits for a whole minute running. */
  flapping(now: number): boolean {
    this.prune(now);
    return this.times.length >= TIMING.flapCrashes;
  }
}
