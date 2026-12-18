import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CT_MAX_BYTES,
  CT_USER_AGENT,
  ctName,
  parseCertSpotter,
  parseCrtSh,
  readCertificateTransparency,
  resetCtBackoff,
  type CtFetch,
} from './cloud-surface-ct.js';

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, ...init });

const issuance = (id: number, ...names: string[]) => ({ id: String(id), dns_names: names });

/** A fetch that answers from a list of handlers, by URL host. */
function fakeFetch(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fn: CtFetch = (url, init) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, init });
    return Promise.resolve(handler(parsed, init));
  };
  return { fn, calls };
}

beforeEach(() => resetCtBackoff());

describe('ctName', () => {
  it('keeps names under the domain: lower-cased, trailing dot dropped, wildcards kept', () => {
    expect(ctName('Staging.Example.com.', 'example.com')).toBe('staging.example.com');
    expect(ctName('*.example.com', 'example.com')).toBe('*.example.com');
    expect(ctName('*.dev.example.com', 'example.com')).toBe('*.dev.example.com');
    expect(ctName(' a.b.example.com ', 'example.com')).toBe('a.b.example.com');
  });

  it('drops the domain itself, other domains and lookalikes', () => {
    expect(ctName('example.com', 'example.com')).toBeNull();
    expect(ctName('other.org', 'example.com')).toBeNull();
    expect(ctName('badexample.com', 'example.com')).toBeNull();
    expect(ctName('example.com.evil.org', 'example.com')).toBeNull();
  });

  it('drops anything that is not a hostname', () => {
    for (const bad of [
      'a b.example.com',
      'a_b.example.com',
      '-a.example.com',
      'a..example.com',
      'a.*.example.com',
      '**.example.com',
      'http://a.example.com',
      'a.example.com/x',
      '',
      `${'a'.repeat(64)}.example.com`,
      `${'a.'.repeat(130)}example.com`,
    ]) {
      expect(ctName(bad, 'example.com')).toBeNull();
    }
    expect(ctName(42, 'example.com')).toBeNull();
    expect(ctName(null, 'example.com')).toBeNull();
  });
});

describe('parsers', () => {
  it('reads Cert Spotter issuances: filtered, sorted, de-duplicated, with the last id', () => {
    const parsed = parseCertSpotter(
      [
        issuance(1, 'b.example.com', 'example.com', 'other.org', 'bad name.example.com'),
        issuance(2, 'a.example.com', 'B.example.com.', '*.example.com'),
        { id: 3 },
      ],
      'example.com',
    );
    expect(parsed).toEqual({
      names: ['*.example.com', 'a.example.com', 'b.example.com'],
      lastId: '3',
      count: 3,
    });
    expect(() => parseCertSpotter({}, 'example.com')).toThrow('Unexpected');
  });

  it('reads crt.sh rows with newline-separated names', () => {
    expect(
      parseCrtSh(
        [
          { name_value: 'a.example.com\n*.example.com\nexample.com\nx.other.org' },
          { name_value: 'A.example.com' },
          { name_value: 5 },
          null,
        ],
        'example.com',
      ),
    ).toEqual(['*.example.com', 'a.example.com']);
    expect(() => parseCrtSh('nope', 'example.com')).toThrow('Unexpected');
  });
});

describe('readCertificateTransparency', () => {
  it('queries Cert Spotter with the key, the user agent and an encoded domain', async () => {
    const { fn, calls } = fakeFetch(() => json([issuance(1, 'a.example.com')]));
    const ct = await readCertificateTransparency('Example.com', null, { fetch: fn, apiKey: 'k' });
    expect(ct).toEqual({ names: ['a.example.com'], known: ['a.example.com'] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe(
      'https://api.certspotter.com/v1/issuances',
    );
    expect(calls[0]!.url.searchParams.get('domain')).toBe('example.com');
    expect(calls[0]!.url.searchParams.get('include_subdomains')).toBe('true');
    expect(calls[0]!.url.searchParams.get('expand')).toBe('dns_names');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer k');
    expect(headers['User-Agent']).toBe(CT_USER_AGENT);
  });

  it('sends no Authorization header without a key', async () => {
    const { fn, calls } = fakeFetch(() => json([]));
    await readCertificateTransparency('example.com', null, { fetch: fn });
    expect(calls[0]!.init.headers).not.toHaveProperty('Authorization');
  });

  it('stops at a short page', async () => {
    const { fn, calls } = fakeFetch(() => json([issuance(1, 'a.example.com')]));
    await readCertificateTransparency('example.com', null, { fetch: fn });
    expect(calls).toHaveLength(1);
  });

  it('falls back to crt.sh on a 429 and skips Cert Spotter until Retry-After passes', async () => {
    let clock = 1_000_000;
    const { fn, calls } = fakeFetch((url) =>
      url.host === 'api.certspotter.com'
        ? new Response('slow down', { status: 429, headers: { 'Retry-After': '600' } })
        : json([{ name_value: 'a.example.com' }]),
    );
    const options = { fetch: fn, now: () => clock };
    const first = await readCertificateTransparency('example.com', null, options);
    expect(first.names).toEqual(['a.example.com']);
    expect(calls.map((c) => c.url.host)).toEqual(['api.certspotter.com', 'crt.sh']);
    const crt = calls[1]!.url;
    expect(crt.searchParams.get('q')).toBe('%.example.com');
    expect(crt.searchParams.get('output')).toBe('json');
    expect(crt.searchParams.get('exclude')).toBe('expired');

    await readCertificateTransparency('example.com', null, options);
    expect(calls.map((c) => c.url.host)).toEqual(['api.certspotter.com', 'crt.sh', 'crt.sh']);

    clock += 601_000;
    await readCertificateTransparency('example.com', null, options);
    expect(calls.at(-2)!.url.host).toBe('api.certspotter.com');
  });

  it('falls back to crt.sh on a server error and on a network failure', async () => {
    for (const failure of [
      () => new Response('', { status: 503 }),
      () => {
        throw new Error('timeout');
      },
    ]) {
      const { fn, calls } = fakeFetch((url) =>
        url.host === 'api.certspotter.com' ? failure() : json([{ name_value: 'a.example.com' }]),
      );
      const ct = await readCertificateTransparency('example.com', null, { fetch: fn });
      expect(ct.names).toEqual(['a.example.com']);
      expect(calls).toHaveLength(2);
    }
  });

  it('is unavailable when both sources fail, keeping the baseline known', async () => {
    const { fn } = fakeFetch(() => new Response('', { status: 500 }));
    expect(
      await readCertificateTransparency('example.com', ['old.example.com'], { fetch: fn }),
    ).toEqual({ names: null, known: ['old.example.com'], error: 'unavailable' });
    expect(await readCertificateTransparency('example.com', null, { fetch: fn })).toEqual({
      names: null,
      known: null,
      error: 'unavailable',
    });
  });

  it('counts a response over 5 MB as a failure of that source', async () => {
    const big = new Response(new Uint8Array(CT_MAX_BYTES + 1), { status: 200 });
    const { fn, calls } = fakeFetch((url) =>
      url.host === 'api.certspotter.com' ? big : json([{ name_value: 'a.example.com' }]),
    );
    const ct = await readCertificateTransparency('example.com', null, { fetch: fn });
    expect(calls).toHaveLength(2);
    expect(ct.names).toEqual(['a.example.com']);
  });

  it('is unavailable without a request for an invalid domain name', async () => {
    const { fn, calls } = fakeFetch(() => json([]));
    const ct = await readCertificateTransparency('exa mple.com&x=1', null, { fetch: fn });
    expect(ct.error).toBe('unavailable');
    expect(calls).toHaveLength(0);
  });

  it('accumulates known: the baseline plus this scan, sorted without repeats', async () => {
    const { fn } = fakeFetch(() => json([issuance(1, 'b.example.com', 'c.example.com')]));
    const ct = await readCertificateTransparency(
      'example.com',
      ['a.example.com', 'b.example.com'],
      {
        fetch: fn,
      },
    );
    expect(ct).toEqual({
      names: ['b.example.com', 'c.example.com'],
      known: ['a.example.com', 'b.example.com', 'c.example.com'],
    });
  });

  it('backs Cert Spotter off for an hour after a 429 without Retry-After', async () => {
    let clock = 5_000_000;
    const { fn, calls } = fakeFetch((url) =>
      url.host === 'api.certspotter.com'
        ? new Response('', { status: 429 })
        : json([{ name_value: 'a.example.com' }]),
    );
    const options = { fetch: fn, now: () => clock };
    await readCertificateTransparency('example.com', null, options);
    clock += 3_599_000;
    await readCertificateTransparency('example.com', null, options);
    expect(calls.map((c) => c.url.host)).toEqual(['api.certspotter.com', 'crt.sh', 'crt.sh']);
    clock += 2_000;
    await readCertificateTransparency('example.com', null, options);
    expect(calls.at(-2)!.url.host).toBe('api.certspotter.com');
  });

  it('is unavailable when Cert Spotter is rate limited and crt.sh fails too', async () => {
    const { fn } = fakeFetch((url) =>
      url.host === 'api.certspotter.com'
        ? new Response('', { status: 429, headers: { 'Retry-After': '60' } })
        : new Response('not json', { status: 200 }),
    );
    expect(
      await readCertificateTransparency('example.com', ['k.example.com'], { fetch: fn }),
    ).toEqual({ names: null, known: ['k.example.com'], error: 'unavailable' });
  });

  const link = (more: boolean) => ({
    headers: {
      Link: `<https://api.certspotter.com/issuances?after=1>; rel="next"; results="${more}"`,
    },
  });
  const pageOf = (start: number, count: number) =>
    Array.from({ length: count }, (_, i) => issuance(start + i, `h${start + i}.example.com`));

  it('follows after=<last id> while the Link header says results="true"', async () => {
    let served = 0;
    const { fn, calls } = fakeFetch(() => {
      const start = served++ * 50;
      return json(pageOf(start + 1, 50), link(served < 3));
    });
    const ct = await readCertificateTransparency('example.com', null, { fetch: fn });
    expect(calls.map((c) => c.url.searchParams.get('after'))).toEqual([null, '50', '100']);
    expect(ct.names).toHaveLength(150);
    expect(calls[0]!.init.redirect).toBe('error');
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('stops after the first page on results="false", even with fewer than 100 items', async () => {
    const { fn, calls } = fakeFetch(() => json(pageOf(1, 79), link(false)));
    const ct = await readCertificateTransparency('example.com', null, { fetch: fn });
    expect(calls).toHaveLength(1);
    expect(ct.names).toHaveLength(79);
  });

  it('stops on an absent or malformed Link header, or an empty page', async () => {
    for (const headers of [
      undefined,
      { Link: 'garbage' },
      { Link: '<x>; rel="prev"; results="true"' },
    ]) {
      const { fn, calls } = fakeFetch(() => json(pageOf(1, 5), headers ? { headers } : {}));
      await readCertificateTransparency('example.com', null, { fetch: fn });
      expect(calls).toHaveLength(1);
    }
    const { fn, calls } = fakeFetch(() => json([], link(true)));
    await readCertificateTransparency('example.com', null, { fetch: fn });
    expect(calls).toHaveLength(1);
  });

  it('treats three pages still saying results="true" as incomplete and falls back to crt.sh', async () => {
    let served = 0;
    const { fn, calls } = fakeFetch((url) =>
      url.host === 'api.certspotter.com'
        ? json(pageOf(1 + served++ * 10, 10), link(true))
        : json([{ name_value: 'new.example.com' }]),
    );
    const ct = await readCertificateTransparency('example.com', null, { fetch: fn });
    expect(calls.map((c) => c.url.host)).toEqual([
      'api.certspotter.com',
      'api.certspotter.com',
      'api.certspotter.com',
      'crt.sh',
    ]);
    expect(ct).toEqual({ names: ['new.example.com'], known: ['new.example.com'] });
  });

  it('is unavailable when Cert Spotter is incomplete and crt.sh fails, logging both outcomes', async () => {
    const log = vi.fn();
    const { fn } = fakeFetch((url) =>
      url.host === 'api.certspotter.com'
        ? json(pageOf(1, 10), link(true))
        : new Response('', { status: 502 }),
    );
    const ct = await readCertificateTransparency('example.com', null, { fetch: fn, log });
    expect(ct.error).toBe('unavailable');
    expect(log).toHaveBeenCalledWith(
      'warn',
      'Certificate logs unavailable for example.com: certspotter incomplete, crt.sh 502',
    );
  });

  it('logs the backoff once when it starts and "certspotter backoff" while it lasts, never the key', async () => {
    const log = vi.fn();
    let clock = 5_000;
    const { fn } = fakeFetch((url) =>
      url.host === 'api.certspotter.com'
        ? new Response('', { status: 429, headers: { 'Retry-After': '60' } })
        : new Response('', { status: 500 }),
    );
    const options = { fetch: fn, log, now: () => clock, apiKey: 'secret-key' };
    await readCertificateTransparency('example.com', null, options);
    await readCertificateTransparency('example.com', null, options);
    const lines = log.mock.calls.map((call) => String(call[1]));
    expect(lines.filter((line) => line.includes('rate limited'))).toEqual([
      'Cert Spotter rate limited: skipped until 1970-01-01T00:01:05.000Z',
    ]);
    expect(lines).toContain(
      'Certificate logs unavailable for example.com: certspotter 429, crt.sh 500',
    );
    expect(lines).toContain(
      'Certificate logs unavailable for example.com: certspotter backoff, crt.sh 500',
    );
    expect(lines.join(' ')).not.toContain('secret-key');
  });

  it('describes timeouts in the log', async () => {
    const log = vi.fn();
    const { fn } = fakeFetch(() => {
      throw new DOMException('timed out', 'TimeoutError');
    });
    await readCertificateTransparency('example.com', null, { fetch: fn, log });
    expect(log).toHaveBeenCalledWith(
      'warn',
      'Certificate logs unavailable for example.com: certspotter timeout, crt.sh timeout',
    );
  });

  it('is too_many past 2,000 known names, with names and known null', async () => {
    const baseline = Array.from({ length: 2000 }, (_, i) => `h${i}.example.com`);
    const { fn } = fakeFetch(() => json([issuance(1, 'new.example.com')]));
    expect(await readCertificateTransparency('example.com', baseline, { fetch: fn })).toEqual({
      names: null,
      known: null,
      error: 'too_many',
    });
    const exactly = await readCertificateTransparency('example.com', baseline.slice(1), {
      fetch: fn,
    });
    expect(exactly.known).toHaveLength(2000);
    expect(exactly.error).toBeUndefined();
  });
});
