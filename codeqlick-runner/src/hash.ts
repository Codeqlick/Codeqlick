import { createHash } from 'node:crypto';
import type { Definition } from './list.ts';

/**
 * The hash of a definition (architecture 8.5, slice 2, "Which change replaces an app"). It covers
 * only the fields the runner knows, and an absent field is left out, so neither a new API nor a
 * new runner replaces what is running: they are released at different times. The container's label
 * keeps the NAMES of the fields its hash covered, and a later comparison uses only those.
 */

/** The fields this runner knows and hashes. A field learnt later is added here and applies at the
 * next start of each app, never to the apps that run. */
export const HASHED_FIELDS = [
  'host',
  'nodeVersion',
  'startCommand',
  'healthPath',
  'memoryMb',
  'cpus',
  'pids',
  'env',
  'artifact',
] as const;

type Known = Readonly<Record<string, unknown>>;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort())
      out[key] = canonical((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

/** The hash over exactly `names` (those present in `definition`). */
export function hashDefinition(
  definition: Known | Definition,
  names: readonly string[] = HASHED_FIELDS,
): string {
  const source = definition as Known;
  const picked: Array<[string, unknown]> = [];
  for (const name of [...names].sort()) {
    const value = source[name];
    if (value !== undefined) picked.push([name, canonical(value)]);
  }
  return createHash('sha256').update(JSON.stringify(picked)).digest('hex');
}

/** The names the hash of `definition` covers: the known fields that are present. */
export function coveredFields(definition: Known | Definition): string[] {
  const source = definition as Known;
  return HASHED_FIELDS.filter((name) => source[name] !== undefined);
}

/**
 * Does a container made with `label` (its hash and the names it covered) still match this
 * definition? A name this runner does not know cannot be compared, so it counts as a change.
 */
export function sameDefinition(
  definition: Known | Definition,
  label: { hash: string; fields: readonly string[] },
): boolean {
  const known = new Set<string>(HASHED_FIELDS);
  if (!label.fields.every((name) => known.has(name))) return false;
  return hashDefinition(definition, label.fields) === label.hash;
}
