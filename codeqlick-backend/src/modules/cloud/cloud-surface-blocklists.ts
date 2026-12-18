/** Blocklists: threat-filtering DNS resolvers (architecture 4.13, Surface monitor part 3). */
import { Resolver } from 'node:dns/promises';
import type { BlocklistsSnapshot } from '../security-checks/security-snapshot.js';

/** Timeout of each query and number of tries. */
export const BLOCKLIST_TIMEOUT_MS = 5000;
export const BLOCKLIST_TRIES = 2;

/** Cloudflare for Families, malware blocking only. */
export const CLOUDFLARE_FILTERED = '1.1.1.2';
/** Quad9 with threat blocking, and its unfiltered twin of the same operator. */
export const QUAD9_FILTERED = '9.9.9.9';
export const QUAD9_UNFILTERED = '9.9.9.10';

/** The part of Node's `Resolver` that is used (so tests can replace it). */
export interface BlocklistResolver {
  setServers(servers: string[]): void;
  resolve4(hostname: string): Promise<string[]>;
}

export type BlocklistResolverFactory = (options: {
  timeout: number;
  tries: number;
}) => BlocklistResolver;

export interface BlocklistOptions {
  resolverFactory?: BlocklistResolverFactory;
}

type Outcome = { kind: 'answer'; addresses: string[] } | { kind: 'nodata' | 'nxdomain' | 'error' };

const defaultFactory: BlocklistResolverFactory = (options) => new Resolver(options);

/** One A query to one resolver; never throws. */
async function ask(
  server: string,
  name: string,
  factory: BlocklistResolverFactory,
): Promise<Outcome> {
  try {
    const resolver = factory({ timeout: BLOCKLIST_TIMEOUT_MS, tries: BLOCKLIST_TRIES });
    resolver.setServers([server]);
    const addresses = await resolver.resolve4(name);
    return { kind: 'answer', addresses };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'ENODATA') return { kind: 'nodata' };
    if (code === 'ENOTFOUND') return { kind: 'nxdomain' };
    return { kind: 'error' };
  }
}

/** Cloudflare: `0.0.0.0` is how a blocked name is answered. */
export function cloudflareVerdict(outcome: Outcome): 'listed' | 'clear' | null {
  if (outcome.kind === 'error') return null;
  if (outcome.kind === 'answer' && outcome.addresses.includes('0.0.0.0')) return 'listed';
  return 'clear';
}

/** Quad9: blocked when the filtered resolver says NXDOMAIN and the unfiltered one knows the name. */
export function quad9Verdict(filtered: Outcome, unfiltered: Outcome): 'listed' | 'clear' | null {
  if (filtered.kind === 'error') return null;
  if (filtered.kind !== 'nxdomain') return 'clear';
  if (unfiltered.kind === 'error') return null;
  return unfiltered.kind === 'nxdomain' ? 'clear' : 'listed';
}

/**
 * Whether Cloudflare's and Quad9's threat-filtering resolvers block `domain` (its own `A` record,
 * nothing else). A query that fails or times out is `null` (each is bounded by the resolver's 5 s
 * timeout and 2 tries). Never throws.
 */
export async function readBlocklists(
  domain: string,
  options: BlocklistOptions = {},
): Promise<BlocklistsSnapshot> {
  const unknown: BlocklistsSnapshot = { cloudflare: null, quad9: null };
  const name = domain.trim().toLowerCase().replace(/\.$/, '');
  if (!name) return unknown;
  const factory = options.resolverFactory ?? defaultFactory;
  try {
    const [cloudflare, filtered, unfiltered] = await Promise.all([
      ask(CLOUDFLARE_FILTERED, name, factory),
      ask(QUAD9_FILTERED, name, factory),
      ask(QUAD9_UNFILTERED, name, factory),
    ]);
    return { cloudflare: cloudflareVerdict(cloudflare), quad9: quad9Verdict(filtered, unfiltered) };
  } catch {
    return unknown;
  }
}
