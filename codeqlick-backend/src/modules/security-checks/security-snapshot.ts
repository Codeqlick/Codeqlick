import type { SecurityInputs } from './security-check-inputs.js';

/**
 * What the Surface monitor compares between two scans (architecture 4.13, decision 147). A record
 * set is `null` when its lookup failed (not "no records", which is `[]`).
 */
export interface SurfaceSnapshot {
  dns: {
    mx: string[] | null;
    spf: string[] | null;
    dmarc: string[] | null;
    caa: string[] | null;
    mtaSts: string[] | null;
    ns: string[] | null;
    dnssec: 'signed' | 'unsigned' | null;
  };
  cert: { issuer: string | null; expires: string | null; days: number | null };
  /** Certificate Transparency names (part 2); added by the Surface monitor, absent in old scans. */
  ct?: CtSnapshot;
  /** Threat-filtering resolvers' verdicts (part 3); added by the Surface monitor, absent in old scans. */
  blocklists?: BlocklistsSnapshot;
  /** The homepage (part 3): null when it was not read; absent in old scans. */
  page?: PageSnapshot | null;
}

/** Whether each threat-filtering resolver blocks the domain; null: couldn't check. */
export interface BlocklistsSnapshot {
  cloudflare: 'listed' | 'clear' | null;
  quad9: 'listed' | 'clear' | null;
}

/** Defacement signature ids. */
export type PageSignature = 'hacked-by' | 'h4cked' | 'defaced-by' | 'greetz' | 'cyber-army';

/** Signs read from the homepage the scan already downloaded. */
export interface PageSnapshot {
  status: number;
  title: string | null;
  signatures: PageSignature[];
  /** Hosts of external `<script src>`, sorted, at most `PAGE_MAX_SCRIPTS`. */
  scripts: string[];
  /** Every external script host seen so far (capped at 200); null: too many. Set by the monitor. */
  known?: string[] | null;
}

/** Names under the domain found in Certificate Transparency logs. */
export interface CtSnapshot {
  /** Found in this scan. */
  names: string[] | null;
  /** Every name seen so far. */
  known: string[] | null;
  error?: 'unavailable' | 'too_many';
}

const DAY_MS = 86_400_000;

/** Trimmed, lower-cased, whitespace collapsed, a trailing dot dropped. */
export function normaliseRecord(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase().replace(/\.$/, '');
}

/** A record set normalised, without repeats and sorted; null stays null. */
export function normaliseSet(values: string[] | null): string[] | null {
  if (values === null) return null;
  return [...new Set(values.map(normaliseRecord).filter((value) => value !== ''))].toSorted();
}

/** The snapshot of what was gathered (pure). */
export function buildSnapshot(inputs: SecurityInputs): SurfaceSnapshot {
  const { dns, web, now } = inputs;
  const tls = web.tls;
  const validTo = tls?.validTo ?? null;
  return {
    dns: {
      mx: normaliseSet(dns.mx === null ? null : dns.mx.map((m) => `${m.priority} ${m.exchange}`)),
      // The SPF records come out of the TXT lookup: it failing means they are not known.
      spf: dns.txt === null ? null : normaliseSet(dns.spf.records),
      dmarc: normaliseSet(dns.dmarc),
      caa: normaliseSet(dns.caa),
      mtaSts: dns.mtaSts.failed ? null : normaliseSet(dns.mtaSts.txt),
      ns: normaliseSet(dns.ns),
      dnssec: dns.dnssec.ad === null ? null : dns.dnssec.ad ? 'signed' : 'unsigned',
    },
    cert: {
      issuer: tls?.issuer ? normaliseIssuer(tls.issuer) : null,
      expires: validTo ? validTo.toISOString() : null,
      days: validTo ? Math.floor((validTo.getTime() - now.getTime()) / DAY_MS) : null,
    },
    page: web.page ? readPage(web.page.status, web.page.body, inputs.domain) : null,
  };
}

// ── The homepage ────────────────────────────────────────────────────────────────────────────────

/** Most script hosts kept per scan. */
export const PAGE_MAX_SCRIPTS = 50;
/** Longest title kept, in code points. */
export const PAGE_TITLE_MAX = 200;

/** The phrases of defacement (matched in the title and the visible text, case-insensitive). */
export const SIGNATURES: ReadonlyArray<readonly [PageSignature, RegExp, string]> = [
  ['hacked-by', /hacked\s+by/i, 'hacked by'],
  ['h4cked', /h4ck(?:3|e)d/i, 'h4cked'],
  ['defaced-by', /defaced\s+by/i, 'defaced by'],
  ['greetz', /\bgreetz\b/i, 'greetz'],
  ['cyber-army', /cyber\s+army/i, 'cyber army'],
];

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** The basic named entities and numeric ones, decoded in one pass (no double decoding). */
function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|(amp|lt|gt|quot|apos));/gi,
    (all: string, hex?: string, dec?: string, name?: string) => {
      if (name) return NAMED_ENTITIES[name.toLowerCase()]!;
      const code = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec!, 10);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return all;
      return String.fromCodePoint(code);
    },
  );
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** C0 and C1 controls (a NUL breaks the database's JSON) become a space; bidi marks are dropped. */
const CONTROLS = new RegExp(String.raw`[\u0000-\u001f\u007f-\u009f]`, 'g');
const BIDI = new RegExp(String.raw`[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]`, 'g');

/** A title as it is kept: entities decoded, controls and bidi overrides gone, cut to 200 points. */
function cleanTitle(raw: string): string | null {
  const text = collapse(decodeEntities(raw).replace(CONTROLS, ' ').replace(BIDI, ''));
  if (text === '') return null;
  return Array.from(text).slice(0, PAGE_TITLE_MAX).join('');
}

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOSTNAME = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`);

const isSpace = (code: number): boolean =>
  code === 32 || code === 9 || code === 10 || code === 12 || code === 13;

/** The `src` attribute (the first one) of a tag's attributes; one linear pass. */
function srcOf(attrs: string): string | null {
  const length = attrs.length;
  let i = 0;
  while (i < length) {
    while (i < length && (isSpace(attrs.charCodeAt(i)) || attrs[i] === '/')) i++;
    const start = i;
    while (
      i < length &&
      !isSpace(attrs.charCodeAt(i)) &&
      attrs[i] !== '/' &&
      attrs[i] !== '=' &&
      attrs[i] !== '>'
    ) {
      i++;
    }
    // A stray `=` or `>` with no name: step over it.
    if (i === start) {
      if (attrs[i] !== '=') {
        i++;
        continue;
      }
    }
    const name = attrs.slice(start, i).toLowerCase();
    while (i < length && isSpace(attrs.charCodeAt(i))) i++;
    if (attrs[i] !== '=') {
      if (name === 'src') return null;
      continue;
    }
    i++;
    while (i < length && isSpace(attrs.charCodeAt(i))) i++;
    const quote = attrs.charAt(i);
    let value: string;
    if (quote === '"' || quote === "'") {
      const end = attrs.indexOf(quote, i + 1);
      value = attrs.slice(i + 1, end === -1 ? length : end);
      i = end === -1 ? length : end + 1;
    } else {
      const from = i;
      while (i < length && !isSpace(attrs.charCodeAt(i))) i++;
      value = attrs.slice(from, i);
    }
    if (name === 'src') return value;
  }
  return null;
}

/** The host of a script URL as a browser would resolve it from the site, or null. */
function scriptHost(src: string, domain: string): string | null {
  const value = decodeEntities(src)
    .replace(/[\t\n\r]/g, '')
    .trim();
  let url: URL;
  try {
    url = new URL(value, `https://${domain}/`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return host.length <= 253 && HOSTNAME.test(host) ? host : null;
}

const RAW_ELEMENTS: Record<string, RegExp> = {
  script: /<\/script(?=[\s/>])/gi,
  style: /<\/style(?=[\s/>])/gi,
  noscript: /<\/noscript(?=[\s/>])/gi,
  title: /<\/title(?=[\s/>])/gi,
};
const TAG_NAME = /<(\/?)([a-z][^\s/>]*)/iy;

/** The `>` that ends the opening tag starting at `from`, skipping quoted values; -1: none. */
function tagEnd(html: string, from: number): number {
  const length = html.length;
  let i = from;
  while (i < length) {
    const c = html.charCodeAt(i);
    if (c === 62) return i;
    i++;
    if (c === 61) {
      while (i < length && isSpace(html.charCodeAt(i))) i++;
      const quote = html.charAt(i);
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, i + 1);
        if (end === -1) return -1;
        i = end + 1;
      }
    }
  }
  return -1;
}

/**
 * One linear pass over the page: the first `<title>` outside `svg`, the visible text (comments and
 * the contents of `script`, `style`, `noscript` removed, tags replaced by a space) and the `src` of
 * each `<script>` outside comments and `noscript`. An unclosed comment, element or tag drops the
 * rest.
 */
function scan(html: string): { title: string | null; text: string; sources: string[] } {
  const parts: string[] = [];
  const sources: string[] = [];
  let title: string | null = null;
  let titleSeen = false;
  let svg = 0;
  const length = html.length;
  let i = 0;
  while (i < length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      parts.push(html.slice(i));
      break;
    }
    parts.push(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      // `<!-->` and `<!--->` are empty comments.
      if (html.startsWith('>', lt + 4)) i = lt + 5;
      else if (html.startsWith('->', lt + 4)) i = lt + 6;
      else {
        const end = html.indexOf('-->', lt + 4);
        i = end === -1 ? length : end + 3;
      }
      continue;
    }
    TAG_NAME.lastIndex = lt;
    const tag = TAG_NAME.exec(html);
    if (!tag) {
      if (/[/!?]/.test(html.charAt(lt + 1))) {
        // A closing tag, doctype or processing instruction.
        const gt = html.indexOf('>', lt);
        if (gt === -1) break;
        parts.push(' ');
        i = gt + 1;
      } else {
        parts.push('<');
        i = lt + 1;
      }
      continue;
    }
    const closing = tag[1] === '/';
    const name = tag[2]!.toLowerCase();
    const gt = closing ? html.indexOf('>', lt) : tagEnd(html, lt + tag[0].length);
    if (gt === -1) break;
    parts.push(' ');
    i = gt + 1;
    if (name === 'svg') {
      if (closing) svg = Math.max(0, svg - 1);
      else if (html.charAt(gt - 1) !== '/') svg++;
      continue;
    }
    if (closing || !(name in RAW_ELEMENTS)) continue;
    if (name === 'script') {
      const value = srcOf(html.slice(lt + tag[0].length, gt));
      if (value !== null) sources.push(value);
    }
    if (name === 'title' && (svg > 0 || titleSeen)) continue;
    const close = RAW_ELEMENTS[name]!;
    close.lastIndex = i;
    const end = close.exec(html);
    if (!end) break;
    if (name === 'title') {
      titleSeen = true;
      title = cleanTitle(html.slice(i, end.index));
    }
    const closeGt = html.indexOf('>', end.index);
    if (closeGt === -1) break;
    i = closeGt + 1;
  }
  return { title, text: collapse(parts.join('')), sources };
}

/** The signs of a homepage (pure, bounded): its title, defacement phrases and external scripts. */
export function readPage(status: number, body: string, domain: string): PageSnapshot {
  const { title, text, sources } = scan(body);
  const haystack = `${title ?? ''}\n${text}`;
  const signatures = SIGNATURES.filter(([, pattern]) => pattern.test(haystack))
    .map(([id]) => id)
    .toSorted();
  const own = domain.trim().toLowerCase().replace(/\.$/, '');
  const base = own.replace(/^www\./, '');
  const isOwn = (host: string) =>
    host === own || host.endsWith(`.${own}`) || host === base || host.endsWith(`.${base}`);
  const hosts = new Set<string>();
  for (const source of sources) {
    const host = scriptHost(source, own);
    if (host && !isOwn(host)) hosts.add(host);
  }
  return {
    status,
    title,
    signatures,
    scripts: [...hosts].toSorted().slice(0, PAGE_MAX_SCRIPTS),
  };
}

/** The issuer's organisation as written, trimmed and with whitespace collapsed. */
function normaliseIssuer(issuer: string): string {
  return issuer.trim().replace(/\s+/g, ' ');
}
