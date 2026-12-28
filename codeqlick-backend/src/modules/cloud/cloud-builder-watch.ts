/**
 * When Cloud's build server is in trouble (architecture 4.13 "Watching the build server",
 * decision 167). Pure functions; `CloudBuilderWatchService` runs them every minute.
 */

const MINUTE = 60_000;
/** An idle agent calls every 5 s and a busy one every 30 s at most. */
export const SILENT_MS = 5 * MINUTE;
/**
 * The longest a build may wait for the server (its own team's turn doesn't count), and the longest
 * one may run: every plan's build ends within 30 minutes.
 */
export const WAITING_MS = 45 * MINUTE;

export type BuilderProblem = 'silent' | 'waiting';
export type BuilderState = 'off' | 'unknown' | 'ok' | BuilderProblem;

export interface BuilderReading {
  now: Date;
  /** When the API started: the count begins there until an agent calls. */
  startedAt: Date;
  lastSeenAt: Date | null;
  /** Since when the build that has waited longest for the server could have started. */
  oldestWaitingAt: Date | null;
}

/** The worst problem: a silent agent also makes builds wait. */
export function builderProblem(input: BuilderReading): BuilderProblem | null {
  const now = input.now.getTime();
  if (now - (input.lastSeenAt ?? input.startedAt).getTime() >= SILENT_MS) return 'silent';
  if (input.oldestWaitingAt && now - input.oldestWaitingAt.getTime() >= WAITING_MS) {
    return 'waiting';
  }
  return null;
}

export function builderState(input: BuilderReading): BuilderState {
  return builderProblem(input) ?? (input.lastSeenAt ? 'ok' : 'unknown');
}
