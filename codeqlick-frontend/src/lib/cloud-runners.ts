import type { CloudRunner, CloudRunnerMachine } from '@/lib/api/cloud';

/** Logic of Admin → Cloud → "Apps' machines" (architecture 8.5, slice 2). */

export const RUNNER_MACHINES: readonly CloudRunnerMachine[] = ['OWNER', 'USERS'];

/** The SHA-256 of a runner's token in hex: what the installation on the server prints. */
export function normaliseFingerprint(value: string): string | null {
  const fingerprint = value.replace(/\s+/g, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(fingerprint) ? fingerprint : null;
}

/** The machines no runner has taken yet (there is one of each at most). */
export function freeMachines(runners: readonly CloudRunner[]): CloudRunnerMachine[] {
  const taken = new Set(runners.map((runner) => runner.machine));
  return RUNNER_MACHINES.filter((machine) => !taken.has(machine));
}

/**
 * Whether the page should read the machines again soon: a working machine has an app that has not
 * reported yet or is still changing. A machine that does not answer will not change, so it never
 * keeps the page refreshing; an app that crashed or failed has settled for this purpose.
 */
export function isSettling(runners: readonly CloudRunner[]): boolean {
  return runners.some(
    (runner) =>
      runner.state === 'ok' &&
      // An app being stopped takes up to 30 seconds to go and counts as one that should not be there.
      (runner.strayInstances > 0 ||
        runner.instances.some(
          (instance) =>
            instance.state === null ||
            instance.state === 'preparing' ||
            instance.state === 'starting' ||
            instance.state === 'stopping',
        )),
  );
}

/** Changes while the page waits for something different (a new app, one more to go). */
export function settlingKey(runners: readonly CloudRunner[]): string {
  return runners
    .filter((runner) => runner.state === 'ok')
    .map((runner) => `${runner.id}:${runner.instances.map((i) => i.id).join(',')}`)
    .join(';');
}

export type RunnerErrorKey =
  | 'exists'
  | 'hasApps'
  | 'testAppExists'
  | 'full'
  | 'testAppMissing'
  | 'notFound'
  | 'invalid'
  | 'failed';

/** The longest name the API takes. */
export const RUNNER_NAME_MAX = 60;

/** Fields of a refused write the page can name, with the message each gets. */
export function runnerFieldErrorKey(field: string): 'badAddress' | 'badFingerprint' | 'invalid' {
  if (field === 'address') return 'badAddress';
  if (field === 'fingerprint') return 'badFingerprint';
  return 'invalid';
}

/** Which message of the page's language an API refusal gets (the API's text is English). */
export function runnerErrorKey(status: number, message: string): RunnerErrorKey {
  if (status === 409) {
    if (/test app is already/i.test(message)) return 'testAppExists';
    if (/no place left/i.test(message)) return 'full';
    if (/still has apps/i.test(message)) return 'hasApps';
    return 'exists';
  }
  if (status === 404) return /test app/i.test(message) ? 'testAppMissing' : 'notFound';
  if (status === 400 || status === 422) return 'invalid';
  return 'failed';
}

/** An app is waiting or changing, as opposed to running, crashed or failed. */
export function instanceTone(
  state: CloudRunner['instances'][number]['state'],
): 'neutral' | 'success' | 'warning' | 'danger' {
  if (state === 'running') return 'success';
  if (state === 'failed' || state === 'crashed') return 'danger';
  if (state === null) return 'neutral';
  return 'warning';
}

/** Megabytes the machine reports free, in bytes (null stays null). */
export function megabytesToBytes(megabytes: number | null): number | null {
  return megabytes === null ? null : megabytes * 1024 * 1024;
}

/** Only crashed and failed apps show a reason and their last output. */
export function showsReason(state: CloudRunner['instances'][number]['state']): boolean {
  return state === 'crashed' || state === 'failed';
}

/** Which field of a new machine another one already has (the API's refusal doesn't say). */
export function runnerClash(
  runners: readonly CloudRunner[],
  added: { machine: CloudRunnerMachine; address: string },
): 'machine' | 'address' | null {
  if (runners.some((runner) => runner.machine === added.machine)) return 'machine';
  const address = added.address.trim().toLowerCase();
  if (runners.some((runner) => runner.address.toLowerCase() === address)) return 'address';
  return null;
}

/**
 * The fields of a new machine the API refused, from its problem answer: by `path` when it has one,
 * otherwise from a message that starts with the field's name ("address: An IPv4 or IPv6 address").
 */
export function refusedRunnerFields(
  errors: ReadonlyArray<{ path: string; message: string }>,
): string[] {
  const fields = new Set<string>();
  for (const error of errors) {
    const field = error.path || /^(\w+): /.exec(error.message)?.[1] || '';
    if (['name', 'address', 'fingerprint'].includes(field)) fields.add(field);
  }
  return [...fields];
}

/** A text the machine or an app wrote, on one line: its line breaks become spaces. */
export function oneLine(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

export const RUNNER_DONE = ['added', 'updated', 'untrusted', 'deleted'] as const;
export type RunnerDone = (typeof RUNNER_DONE)[number];

/** Whether the list agrees with a result carried through the redirect (a stale link says nothing). */
export function doneAgrees(
  runners: readonly CloudRunner[],
  done: string | undefined,
  id: string | undefined,
): done is RunnerDone {
  if (!(RUNNER_DONE as readonly string[]).includes(done ?? '') || !id) return false;
  const runner = runners.find((candidate) => candidate.id === id);
  if (done === 'deleted') return !runner;
  if (!runner) return false;
  return done === 'untrusted' ? !runner.trusted : runner.trusted;
}
