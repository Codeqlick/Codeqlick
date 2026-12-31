import { LIMITS } from './limits.ts';

/**
 * The API's answer, validated as a whole (architecture 8.5, slice 2, "What the runner does not
 * take from the API"). Anything wrong anywhere refuses everything: a half-trusted list is worse
 * than the last good one. Unknown fields are ignored.
 */

export class InvalidList extends Error {
  constructor(message: string) {
    super(`invalid list: ${message}`);
  }
}

export interface Definition {
  id: string;
  host: string;
  nodeVersion: 20 | 22 | 24;
  startCommand: string;
  healthPath: string;
  memoryMb: number;
  cpus: number;
  pids: number;
  /** Sorted by name; never an object, so no name can reach a prototype. */
  env: ReadonlyArray<readonly [string, string]>;
  artifact: { sha256: string; bytes: number };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
const HOST = new RegExp(`^${LABEL}(\\.${LABEL})*$`);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEALTH_PATH = /^\/[\x21-\x7e]*$/;
const SHA256 = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new InvalidList(`${name} must be a whole number from ${min} to ${max}`);
  return value;
}

function text(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max)
    throw new InvalidList(`${name} must be text of 1 to ${max} characters`);
  if (value.includes('\0')) throw new InvalidList(`${name} has a NUL`);
  return value;
}

export function validHost(host: string): boolean {
  if (host.length > LIMITS.hostChars || !HOST.test(host)) return false;
  // A name whose last label is only digits could be an address (the machine's own is special).
  return !/^[0-9]+$/.test(host.slice(host.lastIndexOf('.') + 1));
}

function environment(value: unknown): Array<readonly [string, string]> {
  const pairs: Array<[string, unknown]> = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isRecord(item)) throw new InvalidList('env entries must be { name, value }');
      pairs.push([item.name as string, item.value]);
    }
  } else if (isRecord(value)) {
    for (const [name, content] of Object.entries(value)) pairs.push([name, content]);
  } else throw new InvalidList('env must be an object or a list of { name, value }');
  const seen = new Set<string>();
  let bytes = 0;
  const out: Array<readonly [string, string]> = [];
  for (const [name, content] of pairs) {
    if (typeof name !== 'string' || !ENV_NAME.test(name))
      throw new InvalidList('a variable has an invalid name');
    if (typeof content !== 'string' || content.includes('\0'))
      throw new InvalidList(`variable ${name} must be text without NUL`);
    if (seen.has(name)) throw new InvalidList(`variable ${name} is repeated`);
    seen.add(name);
    bytes += Buffer.byteLength(name) + Buffer.byteLength(content);
    if (bytes > LIMITS.envBytes) throw new InvalidList('the variables are over 64 KB');
    out.push([name, content]);
  }
  return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

function definition(raw: unknown): Definition {
  if (!isRecord(raw)) throw new InvalidList('an instance must be an object');
  if (typeof raw.id !== 'string' || !UUID.test(raw.id)) throw new InvalidList('id must be a UUID');
  if (typeof raw.host !== 'string' || !validHost(raw.host))
    throw new InvalidList('host must be a plain host name');
  const version = typeof raw.nodeVersion === 'string' ? Number(raw.nodeVersion) : raw.nodeVersion;
  if (version !== 20 && version !== 22 && version !== 24)
    throw new InvalidList('nodeVersion must be 20, 22 or 24');
  const startCommand = text(raw.startCommand, 'startCommand', LIMITS.startCommandChars);
  if (startCommand.trim() === '') throw new InvalidList('startCommand is empty');
  const healthPath = text(raw.healthPath, 'healthPath', LIMITS.healthPathChars);
  if (!HEALTH_PATH.test(healthPath))
    throw new InvalidList('healthPath must be printable ASCII without spaces, starting with /');
  const memoryMb = integer(raw.memoryMb, 'memoryMb', LIMITS.memoryMb.min, LIMITS.memoryMb.max);
  const cpus = raw.cpus;
  if (
    typeof cpus !== 'number' ||
    !Number.isFinite(cpus) ||
    cpus < LIMITS.cpus.min ||
    cpus > LIMITS.cpus.max
  )
    throw new InvalidList(`cpus must be from ${LIMITS.cpus.min} to ${LIMITS.cpus.max}`);
  const pids = integer(raw.pids, 'pids', LIMITS.pids.min, LIMITS.pids.max);
  if (!isRecord(raw.artifact)) throw new InvalidList('artifact must be an object');
  const sha256 = raw.artifact.sha256;
  if (typeof sha256 !== 'string' || !SHA256.test(sha256))
    throw new InvalidList('artifact.sha256 must be 64 lowercase hex digits');
  const bytes = integer(raw.artifact.bytes, 'artifact.bytes', 1, LIMITS.artifactBytes);
  return {
    id: raw.id,
    host: raw.host,
    nodeVersion: version,
    startCommand,
    healthPath,
    memoryMb,
    cpus,
    pids,
    env: environment(raw.env),
    artifact: { sha256, bytes },
  };
}

/** The whole answer, or `InvalidList`. Used for the API's answer and for the list kept on disk. */
export function parseList(body: unknown): Definition[] {
  if (!isRecord(body) || !Array.isArray(body.instances))
    throw new InvalidList('the answer must be { instances: [...] }');
  if (body.instances.length > LIMITS.instances)
    throw new InvalidList(`more than ${LIMITS.instances} instances`);
  const list = body.instances.map(definition);
  const ids = new Set<string>();
  const hosts = new Set<string>();
  let memory = 0;
  for (const item of list) {
    if (ids.has(item.id)) throw new InvalidList('an id is repeated');
    if (hosts.has(item.host)) throw new InvalidList('a host is repeated');
    ids.add(item.id);
    hosts.add(item.host);
    memory += item.memoryMb;
  }
  if (memory > LIMITS.totalMemoryMb)
    throw new InvalidList(`more than ${LIMITS.totalMemoryMb} MB between them`);
  return list;
}

/** The API's answer as text, refused past 1 MB (also by `Content-Length`, before reading). */
export function parseAnswer(text: string): Definition[] {
  if (Buffer.byteLength(text) > LIMITS.answerBytes)
    throw new InvalidList('the answer is over 1 MB');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new InvalidList('the answer is not JSON');
  }
  return parseList(body);
}
