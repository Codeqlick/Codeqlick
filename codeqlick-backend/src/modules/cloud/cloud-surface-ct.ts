/** New subdomains from Certificate Transparency logs (architecture 4.13, Surface monitor part 2). */
import type { CtSnapshot } from '../security-checks/security-snapshot.js';

/** `known` past this many names is not stored: the scan is `too_many`. */
export const CT_MAX_KNOWN = 2000;
/** Cert Spotter pages read per scan. */
export const CT_MAX_PAGES = 3;
/** Timeout of each request. */
export const CT_TIMEOUT_MS = 20_000;
/** A response is read up to this many bytes. */
export const CT_MAX_BYTES = 5 * 1024 * 1024;
export const CT_USER_AGENT = 'Codeqlick-SurfaceMonitor/1.0 (+https://codeqlick.com/security-check)';

const CERTSPOTTER = 'https://api.certspotter.com/v1/issuances';
const CRTSH = 'https://crt.sh/';
const DEFAULT_BACKOFF_MS = 3_600_000;
const MAX_BACKOFF_MS = 86_400_000;

export type CtFetch = (url: string, init: RequestInit) => Promise<Response>;

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOSTNAME = new RegExp(`^(?:\\*\\.)?(?:${LABEL}\\.)+${LABEL}$`);

/**
 * A name from a certificate as it is kept, or null when it is not a valid hostname strictly under
 * `domain` (the domain itself and other domains' names are dropped; a leading `*.` is kept).
 */
export function ctName(raw: unknown, domain: string): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().toLowerCase().replace(/\.$/, '');
  if (name.length > 253 || !HOSTNAME.test(name)) return null;
  return name.endsWith(`.${domain}`) ? name : null;
}

const sorted = (names: Iterable<string>): string[] => [...new Set(names)].toSorted();

/** The names of a Cert Spotter page, and the id of its last issuance. */
export function parseCertSpotter(
  payload: unknown,
  domain: string,
): { names: string[]; lastId: string | null; count: number } {
  if (!Array.isArray(payload)) throw new Error('Unexpected Cert Spotter response');
  const names: string[] = [];
  let lastId: string | null = null;
  for (const issuance of payload as unknown[]) {
    if (typeof issuance !== 'object' || issuance === null) continue;
    const { id, dns_names: dnsNames } = issuance as { id?: unknown; dns_names?: unknown };
    if (typeof id === 'string' || typeof id === 'number') lastId = String(id);
    if (!Array.isArray(dnsNames)) continue;
    for (const raw of dnsNames as unknown[]) {
      const name = ctName(raw, domain);
      if (name) names.push(name);
    }
  }
  return { names: sorted(names), lastId, count: payload.length };
}

/** The names of crt.sh's JSON rows (`name_value`, newline-separated). */
export function parseCrtSh(payload: unknown, domain: string): string[] {
  if (!Array.isArray(payload)) throw new Error('Unexpected crt.sh response');
  const names: string[] = [];
  for (const row of payload as unknown[]) {
    const value = (row as { name_value?: unknown } | null)?.name_value;
    if (typeof value !== 'string') continue;
    for (const raw of value.split('\n')) {
      const name = ctName(raw, domain);
      if (name) names.push(name);
    }
  }
  return sorted(names);
}

/** A failed request; `retryAfterMs` is set on a 429. */
class CtHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | null = null,
  ) {
    super(`CT source answered ${status}`);
  }
}

class CtIncompleteError extends Error {
  constructor() {
    super('CT read incomplete');
  }
}

/** A source's failure in a few words for the log (no URL, key or headers). */
function describeFailure(error: unknown): string {
  if (error instanceof CtHttpError) return String(error.status);
  if (error instanceof CtIncompleteError) return 'incomplete';
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return 'timeout';
  }
  if (error instanceof Error && error.message === 'CT response too large') return 'too large';
  return 'error';
}

function retryAfter(header: string | null, now: number): number {
  if (header) {
    const seconds = Number(header);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
    if (Number.isFinite(ms) && ms > 0) return Math.min(ms, MAX_BACKOFF_MS);
  }
  return DEFAULT_BACKOFF_MS;
}

/** The body as JSON, read up to the cap (a longer one is an error). */
async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty CT response');
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > CT_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error('CT response too large');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Cert Spotter is skipped until this time (ms) after a 429; in memory, per process. */
let certSpotterBackoffUntil = 0;

/** For tests. */
export function resetCtBackoff(): void {
  certSpotterBackoffUntil = 0;
}

export interface CtOptions {
  fetch?: CtFetch;
  /** `CERTSPOTTER_API_KEY`. */
  apiKey?: string;
  now?: () => number;
  /** Receives the log lines of the read (backoff start, sources' outcomes when unavailable). */
  log?: (level: 'info' | 'warn', message: string) => void;
}

async function get(
  url: string,
  options: CtOptions,
  headers: Record<string, string> = {},
): Promise<{ body: unknown; link: string | null }> {
  const doFetch = options.fetch ?? fetch;
  const response = await doFetch(url, {
    headers: { 'User-Agent': CT_USER_AGENT, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(CT_TIMEOUT_MS),
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new CtHttpError(
      response.status,
      response.status === 429
        ? retryAfter(response.headers.get('retry-after'), (options.now ?? Date.now)())
        : null,
    );
  }
  return { body: await readJson(response), link: response.headers.get('link') };
}

/** Whether a `Link` header announces more results (`rel="next"` with `results="true"`). */
export function hasMoreResults(link: string | null): boolean {
  if (!link) return false;
  return link
    .split(/,\s*(?=<)/)
    .some((part) => /;\s*rel="?next"?/i.test(part) && /;\s*results="?true"?/i.test(part));
}

async function fromCertSpotter(domain: string, options: CtOptions): Promise<string[]> {
  const names = new Set<string>();
  let after: string | null = null;
  for (let page = 0; page < CT_MAX_PAGES; page++) {
    const url =
      `${CERTSPOTTER}?domain=${encodeURIComponent(domain)}&include_subdomains=true&expand=dns_names` +
      (after ? `&after=${encodeURIComponent(after)}` : '');
    const { body, link } = await get(
      url,
      options,
      options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {},
    );
    const parsed = parseCertSpotter(body, domain);
    for (const name of parsed.names) names.add(name);
    if (parsed.count === 0 || !parsed.lastId || !hasMoreResults(link)) return sorted(names);
    after = parsed.lastId;
  }
  // The newest issuances are on later pages: the read is incomplete.
  throw new CtIncompleteError();
}

async function fromCrtSh(domain: string, options: CtOptions): Promise<string[]> {
  const url = `${CRTSH}?q=${encodeURIComponent(`%.${domain}`)}&output=json&exclude=expired`;
  return parseCrtSh((await get(url, options)).body, domain);
}

const VALID_DOMAIN = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`);

/** The names found in this scan, or null when no source answered (`outcomes` says why). */
async function fetchNames(
  domain: string,
  options: CtOptions,
  outcomes: string[],
): Promise<string[] | null> {
  const now = (options.now ?? Date.now)();
  if (now >= certSpotterBackoffUntil) {
    try {
      return await fromCertSpotter(domain, options);
    } catch (error) {
      outcomes.push(`certspotter ${describeFailure(error)}`);
      if (error instanceof CtHttpError && error.retryAfterMs !== null) {
        certSpotterBackoffUntil = now + error.retryAfterMs;
        options.log?.(
          'info',
          `Cert Spotter rate limited: skipped until ${new Date(certSpotterBackoffUntil).toISOString()}`,
        );
      }
    }
  } else {
    outcomes.push('certspotter backoff');
  }
  try {
    return await fromCrtSh(domain, options);
  } catch (error) {
    outcomes.push(`crt.sh ${describeFailure(error)}`);
    return null;
  }
}

/**
 * The `ct` of a scan's snapshot for `domain`: this scan's names and the cumulative `known` (the
 * baseline's plus the names found). A failure of both sources is `unavailable` (the baseline's
 * `known` carried over); over 2,000 known names is `too_many`. Never throws.
 */
export async function readCertificateTransparency(
  domain: string,
  baselineKnown: string[] | null,
  options: CtOptions = {},
): Promise<CtSnapshot> {
  const name = domain.trim().toLowerCase().replace(/\.$/, '');
  const outcomes: string[] = [];
  const names = VALID_DOMAIN.test(name) ? await fetchNames(name, options, outcomes) : null;
  if (names === null) {
    options.log?.(
      'warn',
      `Certificate logs unavailable for ${name}: ${outcomes.join(', ') || 'invalid name'}`,
    );
    return { names: null, known: baselineKnown, error: 'unavailable' };
  }
  const known = sorted([...(baselineKnown ?? []), ...names]);
  if (known.length > CT_MAX_KNOWN) return { names: null, known: null, error: 'too_many' };
  return { names, known };
}
