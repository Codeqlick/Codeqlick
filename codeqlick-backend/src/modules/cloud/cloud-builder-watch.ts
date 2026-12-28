/**
 * When Cloud's build server is in trouble (architecture 4.13 "Watching the build server",
 * decision 167). Pure functions; `CloudBuilderWatchService` runs them every minute.
 */

const MINUTE = 60_000;
/** An idle agent calls every 5 s and a busy one every 30 s at most. */
export const SILENT_MS = 5 * MINUTE;
/** The longest a build may wait for the server, not counting its own team's turn. */
export const WAITING_MS = 30 * MINUTE;

export type BuilderProblem = 'silent' | 'waiting';
export type BuilderState = 'off' | 'unknown' | 'ok' | BuilderProblem;

export interface BuilderReading {
  now: Date;
  /** When the API started: the count begins there until an agent calls. */
  startedAt: Date;
  lastSeenAt: Date | null;
  /** The oldest queued build whose team has none running. */
  oldestWaitingAt: Date | null;
}

export function builderProblems(input: BuilderReading): BuilderProblem[] {
  const problems: BuilderProblem[] = [];
  const now = input.now.getTime();
  if (now - (input.lastSeenAt ?? input.startedAt).getTime() >= SILENT_MS) problems.push('silent');
  if (input.oldestWaitingAt && now - input.oldestWaitingAt.getTime() >= WAITING_MS) {
    problems.push('waiting');
  }
  return problems;
}

/** One word for the admin panel: the worst problem first. */
export function builderState(input: BuilderReading): BuilderState {
  return builderProblems(input)[0] ?? (input.lastSeenAt ? 'ok' : 'unknown');
}
