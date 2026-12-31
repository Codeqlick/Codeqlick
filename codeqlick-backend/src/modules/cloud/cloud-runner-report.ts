import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * What the API takes from a runner (architecture 8.5, slice 2). A machine may have been taken
 * over, so everything it sends is cut, cleaned and checked here, and nothing in it ever makes a
 * sync fail: a value that doesn't fit is not stored.
 */

export const REPORT_BODY_MAX = 256 * 1024;
export const MAX_REPORTED_INSTANCES = 16;
export const ERROR_MAX = 500;
export const OUTPUT_MAX = 4000;
export const VERSION_MAX = 40;

export type ReportedState =
  'preparing' | 'starting' | 'running' | 'crashed' | 'failed' | 'stopping';
const STATES: ReadonlySet<string> = new Set([
  'preparing',
  'starting',
  'running',
  'crashed',
  'failed',
  'stopping',
]);

export interface InstanceReport {
  id: string;
  /** Null when the runner sent a state that doesn't exist: nothing of it is stored. */
  state: ReportedState | null;
  restarts: number | null;
  startedAt: Date | null;
  memoryBytes: number | null;
  exitCode: number | null;
  error: string | null;
  output: string | null;
}

export interface RunnerReport {
  version: string | null;
  startedAt: Date | null;
  memoryFreeMb: number | null;
  diskFreeMb: number | null;
  error: string | null;
  /** The valid entries, a repeated id counted once; at most 16. */
  instances: InstanceReport[];
  /** Entries that were not an object with a usable id, and so can't be in anyone's list. */
  invalidEntries: number;
}

const EMPTY: Omit<InstanceReport, 'id'> = {
  state: null,
  restarts: null,
  startedAt: null,
  memoryBytes: null,
  exitCode: null,
  error: null,
  output: null,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

/**
 * Control characters (a tab and a line break are kept), the line and paragraph separators,
 * bidirectional controls and zero-width characters, and surrogates that are not part of a pair.
 */
const UNWANTED =
  // oxlint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Text from the runner, shown as text: cleaned and cut by characters. `keep` says which end. */
export function cleanText(
  value: unknown,
  max: number,
  keep: 'start' | 'end' = 'start',
): string | null {
  if (typeof value !== 'string') return null;
  // Bound the work first: a body is at most 256 KB, but a long string is not worth scanning twice.
  const bounded = keep === 'start' ? value.slice(0, max * 4) : value.slice(-max * 4);
  const characters = Array.from(bounded.replace(UNWANTED, ''));
  const text = (keep === 'start' ? characters.slice(0, max) : characters.slice(-max)).join('');
  return text.trim() === '' ? null : text;
}

function whole(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const n = Math.trunc(value);
  return n >= min && n <= max ? n : null;
}

/** Nothing a runner reports is older than this (and PostgreSQL refuses year 0 and before). */
const EARLIEST = Date.UTC(2020, 0, 1);

/** A valid date from 2020 on that is not in the future. */
function past(value: unknown, now: Date): Date | null {
  if (typeof value !== 'string' || value.length > 40) return null;
  const date = new Date(value);
  const time = date.getTime();
  if (Number.isNaN(time) || time < EARLIEST || time > now.getTime()) return null;
  return date;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Null when the body is not an object at all: the only thing a sync is refused for. */
export function cleanReport(body: unknown, now: Date): RunnerReport | null {
  if (!isObject(body)) return null;
  const version =
    typeof body.version === 'string' &&
    body.version.length <= VERSION_MAX &&
    VERSION.test(body.version)
      ? body.version
      : null;
  const entries: unknown[] = Array.isArray(body.instances) ? body.instances.slice(0, 64) : [];
  const instances: InstanceReport[] = [];
  const seen = new Set<string>();
  let invalidEntries = 0;
  for (const entry of entries) {
    if (!isObject(entry) || typeof entry.id !== 'string' || !UUID.test(entry.id)) {
      invalidEntries += 1;
      continue;
    }
    const id = entry.id.toLowerCase();
    if (seen.has(id)) continue; // a repeated id is ignored: the first report stands
    // At most 16 distinct entries are looked at; the rest are not even counted.
    if (instances.length >= MAX_REPORTED_INSTANCES) break;
    seen.add(id);
    if (typeof entry.state !== 'string' || !STATES.has(entry.state)) {
      // Its id is real but there is nothing to store: it counts as reported, not as a stray.
      instances.push({ ...EMPTY, id });
      continue;
    }
    const state = entry.state as ReportedState;
    instances.push({
      id,
      state,
      restarts: whole(entry.restarts, 0, 1_000_000),
      startedAt: past(entry.startedAt, now),
      memoryBytes: whole(entry.memoryBytes, 0, 2 ** 40),
      exitCode: whole(entry.exitCode, -255, 255),
      error: cleanText(entry.error, ERROR_MAX),
      output:
        state === 'crashed' || state === 'failed'
          ? cleanText(entry.output, OUTPUT_MAX, 'end')
          : null,
    });
  }
  return {
    version,
    startedAt: past(body.startedAt, now),
    memoryFreeMb: whole(body.memoryFreeMb, 0, 16_777_216),
    diskFreeMb: whole(body.diskFreeMb, 0, 1_073_741_824),
    error: cleanText(body.error, ERROR_MAX),
    instances,
    invalidEntries,
  };
}

/** The SHA-256 of a token, in hex: what the database keeps and Admin → Cloud shows. */
export function tokenFingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * An address in one form, so that `::ffff:10.0.0.2` and `10.0.0.2`, or two spellings of an IPv6
 * address, compare equal. Null when it isn't an address.
 */
export function normaliseAddress(value: string | undefined): string | null {
  if (!value) return null;
  let address = value.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (mapped?.[1]) address = mapped[1];
  const kind = isIP(address);
  if (kind === 4) return address;
  if (kind !== 6) return null;
  try {
    return new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
}

/**
 * What failures are counted by: an IPv4 address as it is, an IPv6 one by its /64, which is what
 * one host (or one customer) holds, so that it can't spread a flood over billions of addresses.
 */
export function failureKey(address: string): string {
  if (!address.includes(':')) return address;
  const [head = '', tail = ''] = address.split('::');
  const first = head === '' ? [] : head.split(':');
  const last = address.includes('::') && tail !== '' ? tail.split(':') : [];
  const groups = address.includes('::')
    ? [...first, ...Array.from({ length: 8 - first.length - last.length }, () => '0'), ...last]
    : first;
  return `${groups
    .slice(0, 4)
    .map((group) => group.padStart(4, '0'))
    .join(':')}::/64`;
}
