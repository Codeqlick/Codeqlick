/**
 * When an apps' machine is in trouble (architecture 8.5, slice 2, "Watching it"). Pure functions;
 * `CloudRunnerWatchService` runs them every minute. Like the build server's (4.13), the time
 * without the API doesn't count: a release raises nothing.
 */

const MINUTE = 60_000;
/** The least time between two emails about one machine. */
export const MIN_EMAIL_GAP_MS = 30 * MINUTE;
/** An idle runner calls every 5 seconds. */
export const RUNNER_SILENT_MS = 5 * MINUTE;
/** How long an instance may go without running before the team is told. */
export const INSTANCE_DOWN_MS = 5 * MINUTE;

/** `silent`: it doesn't call. `instances`: it does, and some instance has not been running. */
export type RunnerProblem = 'silent' | 'instances';
export type RunnerState = 'untrusted' | 'never' | 'ok' | 'silent';

export interface RunnerReading {
  now: Date;
  /** When the API started: the count begins there. */
  apiStartedAt: Date;
  trusted: boolean;
  /** When the token was made trusted, or when the machine was added. */
  trustedAt: Date;
  lastSeenAt: Date | null;
  instances: Array<{
    running: boolean;
    /** Since when it hasn't run (its creation or the report that said so). */
    notRunningSince: Date;
  }>;
}

const latest = (...dates: Array<Date | null>): number =>
  Math.max(...dates.map((date) => date?.getTime() ?? 0));

export function isSilent(reading: RunnerReading): boolean {
  const since = latest(reading.lastSeenAt, reading.trustedAt, reading.apiStartedAt);
  return reading.now.getTime() - since >= RUNNER_SILENT_MS;
}

/** How many instances have not been running for 5 minutes (the API's own downtime not counted). */
export function instancesDown(reading: RunnerReading): number {
  const now = reading.now.getTime();
  return reading.instances.filter(
    (instance) =>
      !instance.running &&
      now - latest(instance.notRunningSince, reading.apiStartedAt) >= INSTANCE_DOWN_MS,
  ).length;
}

/** The worst problem. A silent machine hides its instances' problem: it is one email. */
export function runnerProblem(reading: RunnerReading): RunnerProblem | null {
  if (!reading.trusted) return null;
  if (isSilent(reading)) return 'silent';
  return instancesDown(reading) > 0 ? 'instances' : null;
}

const NO_API_START = new Date(0);

/**
 * Whether a machine is really well: it has called, it isn't silent (the API's own start doesn't
 * hide anything here) and every app that should run does. Only then is a problem "solved".
 */
export function isWell(reading: RunnerReading): boolean {
  return (
    reading.trusted &&
    reading.lastSeenAt !== null &&
    !isSilent({ ...reading, apiStartedAt: NO_API_START }) &&
    reading.instances.every((instance) => instance.running)
  );
}

/** The panel's word. It tells what is known of the machine, not what the API could have seen. */
export function runnerState(reading: RunnerReading): RunnerState {
  if (!reading.trusted) return 'untrusted';
  if (!reading.lastSeenAt) return 'never';
  return isSilent({ ...reading, apiStartedAt: NO_API_START }) ? 'silent' : 'ok';
}
