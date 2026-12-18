import { describe, expect, it } from 'vitest';
import { DomainNotFoundError, ScanTimeoutError } from '../security-checks/gather.js';
import type { SurfaceSnapshot } from '../security-checks/security-snapshot.js';
import {
  changeShortText,
  changeText,
  computeChanges,
  nextSurfaceScan,
  readSnapshot,
  surfaceErrorCode,
  surfaceFailureText,
  surfaceSkipReason,
  surfaceSlot,
  type StoredCheck,
  type SurfaceChange,
} from './cloud-surface.js';

const snapshot = (
  over: Partial<SurfaceSnapshot['dns']> = {},
  cert: Partial<SurfaceSnapshot['cert']> = {},
) =>
  ({
    dns: {
      mx: ['10 mx.a.com'],
      spf: ['v=spf1 include:_spf.a.com -all'],
      dmarc: ['v=dmarc1; p=reject'],
      caa: ['0 letsencrypt.org'],
      mtaSts: ['v=stsv1; id=1'],
      ns: ['ns1.a.com', 'ns2.a.com'],
      dnssec: 'signed',
      ...over,
    },
    cert: { issuer: "Let's Encrypt", expires: '2027-02-01T00:00:00.000Z', days: 60, ...cert },
  }) satisfies SurfaceSnapshot;

const check = (
  id: string,
  status: StoredCheck['status'],
  values: StoredCheck['values'] = {},
): StoredCheck => ({ id, status, values });

const BASE_CHECKS = [
  check('hsts', 'pass'),
  check('csp-present', 'warn'),
  check('cert-expiry', 'pass', { days: 60, expires: '2027-02-01T00:00:00.000Z' }),
  check('vulnerable-libs', 'pass'),
];

const scan = (checks: StoredCheck[] = BASE_CHECKS, snap: unknown = snapshot()) => ({
  result: checks,
  snapshot: snap,
});

const replace = (checks: StoredCheck[], ...next: StoredCheck[]) => [
  ...checks.filter((c) => !next.some((n) => n.id === c.id)),
  ...next,
];

describe('surfaceSlot', () => {
  it('is fixed for a domain and falls between 01:00 and 05:59', () => {
    const slot = surfaceSlot('b3c5f0aa-1111-4222-8333-444455556666');
    expect(surfaceSlot('b3c5f0aa-1111-4222-8333-444455556666')).toEqual(slot);
    expect(slot.hour).toBeGreaterThanOrEqual(1);
    expect(slot.hour).toBeLessThanOrEqual(5);
    expect(slot.minute).toBeGreaterThanOrEqual(0);
    expect(slot.minute).toBeLessThanOrEqual(59);
  });

  it('spreads domains over many slots', () => {
    const slots = new Set(
      Array.from({ length: 200 }, (_, index) => {
        const { hour, minute } = surfaceSlot(`domain-${index}`);
        return `${hour}:${minute}`;
      }),
    );
    expect(slots.size).toBeGreaterThan(100);
  });
});

describe('nextSurfaceScan', () => {
  const id = 'b3c5f0aa-1111-4222-8333-444455556666';

  it('is the domain slot, in Madrid time, strictly after the given instant', () => {
    const after = new Date('2026-11-19T12:00:00Z');
    const next = nextSurfaceScan(id, after);
    const { hour, minute } = surfaceSlot(id);
    expect(next.getTime()).toBeGreaterThan(after.getTime());
    // November: Madrid is UTC+1.
    expect(next.getUTCHours()).toBe(hour - 1);
    expect(next.getUTCMinutes()).toBe(minute);
    expect(next.toISOString().slice(0, 10)).toBe('2026-11-20');
  });

  it('is the same day when the slot has not come yet, and a day later once it passed', () => {
    const { hour, minute } = surfaceSlot(id);
    const slotToday = new Date(Date.UTC(2026, 10, 19, hour - 1, minute));
    expect(nextSurfaceScan(id, new Date(slotToday.getTime() - 60_000)).getTime()).toBe(
      slotToday.getTime(),
    );
    expect(nextSurfaceScan(id, slotToday).getTime()).toBe(slotToday.getTime() + 86_400_000);
  });
});

describe('surfaceSkipReason', () => {
  const live = {
    surfaceMonitor: true,
    state: 'LIVE' as const,
    project: { deletedAt: null, suspendedAt: null },
  };

  it('scans a live domain of a live project, also in ERROR or VERIFIED', () => {
    expect(surfaceSkipReason(live)).toBeNull();
    expect(surfaceSkipReason({ ...live, state: 'ERROR' })).toBeNull();
    expect(surfaceSkipReason({ ...live, state: 'VERIFIED' })).toBeNull();
  });

  it.each([
    ['switched off', { surfaceMonitor: false }],
    ['pending', { state: 'PENDING' as const }],
    ['deleted', { project: { deletedAt: new Date(), suspendedAt: null } }],
    ['suspended', { project: { deletedAt: null, suspendedAt: new Date() } }],
  ])('skips a domain that is %s', (_label, patch) => {
    expect(surfaceSkipReason({ ...live, ...patch })).toEqual(expect.any(String));
  });
});

describe('surfaceErrorCode / surfaceFailureText', () => {
  it('maps the errors of a scan', () => {
    expect(surfaceErrorCode(new DomainNotFoundError('x'))).toBe('not_found');
    expect(surfaceErrorCode(new ScanTimeoutError('x'))).toBe('timeout');
    expect(surfaceErrorCode(new Error('boom'))).toBe('error');
    expect(surfaceErrorCode('boom')).toBe('error');
  });

  it('writes the reason in the reader language', () => {
    expect(surfaceFailureText('not_found', 'en')).toMatch(/exist|found/i);
    expect(surfaceFailureText('timeout', 'es')).toEqual(expect.any(String));
    expect(surfaceFailureText('error', 'en')).toBe(surfaceFailureText(null, 'en'));
  });
});

describe('readSnapshot', () => {
  it('reads a stored snapshot and turns anything malformed into null', () => {
    expect(readSnapshot(snapshot())).toEqual(snapshot());
    expect(readSnapshot({})).toBeNull();
    expect(readSnapshot(null)).toBeNull();
    const odd = readSnapshot({
      dns: { mx: 'x', dnssec: 'weird', ns: [1] },
      cert: { issuer: 5, days: 'a' },
    });
    expect(odd?.dns).toMatchObject({ mx: null, dnssec: null, ns: null });
    expect(odd?.cert).toEqual({ issuer: null, expires: null, days: null });
  });
});

describe('computeChanges: checks', () => {
  it('reports no change for identical scans', () => {
    expect(computeChanges(scan(), scan())).toEqual([]);
  });

  it.each([
    ['pass', 'warn'],
    ['pass', 'fail'],
    ['warn', 'fail'],
  ] as const)('reports a check going from %s to %s', (from, to) => {
    const changes = computeChanges(scan([check('hsts', from)]), scan([check('hsts', to)]));
    expect(changes).toEqual([{ kind: 'check', id: 'hsts', from, to }]);
  });

  it('ignores recovery, no change and any move from or to info', () => {
    expect(computeChanges(scan([check('hsts', 'fail')]), scan([check('hsts', 'pass')]))).toEqual(
      [],
    );
    expect(computeChanges(scan([check('hsts', 'warn')]), scan([check('hsts', 'warn')]))).toEqual(
      [],
    );
    expect(computeChanges(scan([check('hsts', 'info')]), scan([check('hsts', 'fail')]))).toEqual(
      [],
    );
    expect(computeChanges(scan([check('hsts', 'pass')]), scan([check('hsts', 'info')]))).toEqual(
      [],
    );
  });

  it('ignores a check that exists in only one of the scans', () => {
    expect(computeChanges(scan([]), scan([check('hsts', 'fail')]))).toEqual([]);
    expect(computeChanges(scan([check('hsts', 'pass')]), scan([]))).toEqual([]);
  });

  it('never reports cert-expiry as a worse check', () => {
    const changes = computeChanges(
      scan([check('cert-expiry', 'pass', { days: 35 })]),
      scan([check('cert-expiry', 'fail', { days: 3 })]),
    );
    expect(changes.some((c) => c.kind === 'check')).toBe(false);
  });
});

describe('computeChanges: certificate expiry', () => {
  const expiry = (before: number | null, after: number | null) =>
    computeChanges(
      scan([
        check('cert-expiry', 'pass', before === null ? { reason: 'unknown' } : { days: before }),
      ]),
      scan([
        check('cert-expiry', 'pass', after === null ? { reason: 'unknown' } : { days: after }),
      ]),
    );

  it.each([
    [31, 30, 30],
    [20, 14, 14],
    [9, 7, 7],
    [8, 0, 7],
  ])('crossing from %s to %s days names threshold %s', (before, after, threshold) => {
    expect(expiry(before, after)).toEqual([{ kind: 'cert_expiry', threshold, days: after }]);
  });

  it('names only the lowest threshold crossed in one jump', () => {
    expect(expiry(35, 5)).toEqual([{ kind: 'cert_expiry', threshold: 7, days: 5 }]);
    expect(expiry(35, 12)).toEqual([{ kind: 'cert_expiry', threshold: 14, days: 12 }]);
  });

  it('does not repeat while the certificate stays under a threshold', () => {
    expect(expiry(12, 11)).toEqual([]);
    expect(expiry(30, 29)).toEqual([]);
    expect(expiry(14, 13)).toEqual([]);
  });

  it('does not announce a renewal, and does not guess without days', () => {
    expect(expiry(5, 89)).toEqual([]);
    expect(expiry(null, 5)).toEqual([]);
    expect(expiry(40, null)).toEqual([]);
  });
});

describe('computeChanges: DNS and email records', () => {
  const dns = (before: Partial<SurfaceSnapshot['dns']>, after: Partial<SurfaceSnapshot['dns']>) =>
    computeChanges(scan(BASE_CHECKS, snapshot(before)), scan(BASE_CHECKS, snapshot(after)));

  it('reports what was added and removed, even when no check moved', () => {
    expect(dns({ spf: ['v=spf1 -all'] }, { spf: ['v=spf1 include:evil.test -all'] })).toEqual([
      {
        kind: 'records',
        record: 'spf',
        added: ['v=spf1 include:evil.test -all'],
        removed: ['v=spf1 -all'],
      },
    ]);
  });

  it.each([
    ['mx', 'mx', ['10 mx.a.com'], ['10 mx.a.com', '20 mx2.a.com']],
    ['dmarc', 'dmarc', ['v=dmarc1; p=reject'], ['v=dmarc1; p=none']],
    ['caa', 'caa', ['0 letsencrypt.org'], []],
    ['mta-sts', 'mtaSts', ['v=stsv1; id=1'], ['v=stsv1; id=2']],
    ['ns', 'ns', ['ns1.a.com'], ['ns1.evil.test']],
  ] as const)('reports a changed %s set', (record, key, before, after) => {
    const [change] = dns({ [key]: before }, { [key]: after });
    expect(change).toMatchObject({ kind: 'records', record });
  });

  it('is not fooled by order: the sets are compared as sets', () => {
    expect(dns({ ns: ['ns1.a.com', 'ns2.a.com'] }, { ns: ['ns2.a.com', 'ns1.a.com'] })).toEqual([]);
  });

  it('never compares a set that is null on either side', () => {
    expect(dns({ ns: null }, { ns: ['ns1.a.com'] })).toEqual([]);
    expect(dns({ spf: ['v=spf1 -all'] }, { spf: null })).toEqual([]);
    expect(dns({ mx: null }, { mx: null })).toEqual([]);
  });

  it('reports the DNSSEC state and ignores an unknown one', () => {
    expect(dns({ dnssec: 'signed' }, { dnssec: 'unsigned' })).toEqual([
      { kind: 'records', record: 'dnssec', added: ['unsigned'], removed: ['signed'] },
    ]);
    expect(dns({ dnssec: 'signed' }, { dnssec: null })).toEqual([]);
    expect(dns({ dnssec: null }, { dnssec: 'unsigned' })).toEqual([]);
  });

  it('does nothing when either snapshot is missing', () => {
    expect(computeChanges(scan(BASE_CHECKS, {}), scan())).toEqual([]);
    expect(computeChanges(scan(), scan(BASE_CHECKS, null))).toEqual([]);
  });
});

describe('computeChanges: certificate issuer', () => {
  const issuer = (before: string | null, after: string | null) =>
    computeChanges(
      scan(BASE_CHECKS, snapshot({}, { issuer: before })),
      scan(BASE_CHECKS, snapshot({}, { issuer: after })),
    );

  it('reports another organisation', () => {
    expect(issuer("Let's Encrypt", 'DigiCert Inc')).toEqual([
      { kind: 'cert_issuer', from: "Let's Encrypt", to: 'DigiCert Inc' },
    ]);
  });

  it('ignores the same organisation, case aside, and an unknown issuer on either side', () => {
    expect(issuer("Let's Encrypt", "let's encrypt")).toEqual([]);
    expect(issuer(null, 'DigiCert Inc')).toEqual([]);
    expect(issuer('DigiCert Inc', null)).toEqual([]);
  });
});

describe('computeChanges: vulnerable libraries', () => {
  const libs = (before: StoredCheck, after: StoredCheck) =>
    computeChanges(scan(replace(BASE_CHECKS, before)), scan(replace(BASE_CHECKS, after)));
  const warn = (...entries: string[]) => check('vulnerable-libs', 'warn', { libs: entries });

  it('reports entries that were not in the baseline, new library, version or advisory alike', () => {
    const before = warn('jquery 1.12.4 (fixed in 3.5.0)');
    expect(
      libs(before, warn('jquery 1.12.4 (fixed in 3.5.0)', 'bootstrap 3.3.7 (fixed in 3.4.1)')),
    ).toEqual(
      expect.arrayContaining([{ kind: 'libs', added: ['bootstrap 3.3.7 (fixed in 3.4.1)'] }]),
    );
    expect(libs(before, warn('jquery 1.12.4 (fixed in 3.5.0) https://example.test/cve'))).toEqual([
      { kind: 'libs', added: ['jquery 1.12.4 (fixed in 3.5.0) https://example.test/cve'] },
    ]);
  });

  it('reports a library that appears on a site that had none, besides the worse check', () => {
    const changes = libs(check('vulnerable-libs', 'pass'), warn('jquery 1.12.4'));
    expect(changes).toEqual([
      { kind: 'check', id: 'vulnerable-libs', from: 'pass', to: 'warn' },
      { kind: 'libs', added: ['jquery 1.12.4'] },
    ]);
  });

  it('does not report fixed libraries or the same ones', () => {
    expect(libs(warn('jquery 1.12.4', 'x 1'), warn('jquery 1.12.4'))).toEqual([]);
    expect(libs(warn('jquery 1.12.4'), warn('jquery 1.12.4'))).toEqual([]);
  });

  it('does not treat every library as new when the baseline could not tell (no Retire.js data)', () => {
    expect(
      libs(check('vulnerable-libs', 'info', { reason: 'no-data' }), warn('jquery 1.12.4')),
    ).toEqual([]);
  });
});

describe('computeChanges: order and combination', () => {
  it('lists checks, certificate, records and libraries in that order', () => {
    const changes = computeChanges(
      scan(
        [
          check('hsts', 'pass'),
          check('cert-expiry', 'pass', { days: 20 }),
          check('vulnerable-libs', 'warn', { libs: [] }),
        ],
        snapshot(),
      ),
      scan(
        [
          check('hsts', 'fail'),
          check('cert-expiry', 'warn', { days: 13 }),
          check('vulnerable-libs', 'warn', { libs: ['a 1'] }),
        ],
        snapshot({ ns: ['x.test'] }, { issuer: 'Other' }),
      ),
    );
    expect(changes.map((c) => (c.kind === 'records' ? `records:${c.record}` : c.kind))).toEqual([
      'check',
      'cert_expiry',
      'cert_issuer',
      'records:ns',
      'libs',
    ]);
  });
});

describe('changeText and changeShortText', () => {
  const changes: SurfaceChange[] = [
    { kind: 'check', id: 'hsts', from: 'pass', to: 'fail' },
    { kind: 'cert_expiry', threshold: 7, days: 7 },
    { kind: 'cert_issuer', from: "Let's Encrypt", to: 'Evil CA' },
    { kind: 'records', record: 'spf', added: ['v=spf1 +all'], removed: ['v=spf1 -all'] },
    { kind: 'records', record: 'dnssec', added: ['unsigned'], removed: ['signed'] },
    { kind: 'libs', added: ['jquery 1.12.4 (fixed in 3.5.0)'] },
  ];

  it('writes each change in plain words in English', () => {
    const lines = changes.map((c) => changeText(c, 'en'));
    expect(lines[0]).toMatch(/pass → fail/);
    expect(lines[1]).toBe('The certificate expires in 7 days');
    expect(lines[2]).toContain('Evil CA');
    expect(lines[3]).toBe('SPF record changed: removed "v=spf1 -all", added "v=spf1 +all"');
    expect(lines[4]).toBe('DNSSEC: signed → unsigned');
    expect(lines[5]).toBe('New vulnerable library: jquery 1.12.4 (fixed in 3.5.0)');
  });

  it('writes them in Spanish too', () => {
    const lines = changes.map((c) => changeText(c, 'es'));
    expect(lines[0]).toMatch(/bien → fallo/);
    expect(lines[1]).toBe('El certificado caduca en 7 días');
    expect(lines[3]).toContain('cambiado');
    expect(lines[5]).toContain('Nueva librería vulnerable');
  });

  it('keeps the short form free of record values', () => {
    expect(changeShortText(changes[3]!, 'en')).toBe('SPF record changed');
    expect(changeShortText(changes[1]!, 'en')).toBe('certificate expires in 7 days');
    expect(changeShortText(changes[0]!, 'en')).toMatch(/pass → fail/);
  });
});

describe('subdomains from certificate logs', () => {
  const withCt = (ct?: unknown) => ({ ...snapshot(), ...(ct === undefined ? {} : { ct }) });
  const compare = (before: unknown, after: unknown) =>
    computeChanges({ result: [], snapshot: before }, { result: [], snapshot: after }).filter(
      (change) => change.kind === 'subdomains',
    );

  it('reports names not in the baseline known, sorted as found, and not the removed ones', () => {
    const before = withCt({ names: ['a.a.com'], known: ['a.a.com', 'gone.a.com'] });
    const after = withCt({ names: ['a.a.com', 'b.a.com', 'c.a.com'], known: [] });
    expect(compare(before, after)).toEqual([{ kind: 'subdomains', added: ['b.a.com', 'c.a.com'] }]);
    expect(compare(before, withCt({ names: ['a.a.com'], known: [] }))).toEqual([]);
  });

  it('does not report a name that was known and came back', () => {
    const before = withCt({ names: [], known: ['old.a.com'] });
    expect(compare(before, withCt({ names: ['old.a.com'], known: [] }))).toEqual([]);
  });

  it('is silent for the first CT baseline: no ct, null known, or null names', () => {
    const after = withCt({ names: ['a.a.com'], known: ['a.a.com'] });
    expect(compare(withCt(), after)).toEqual([]);
    expect(compare(withCt({ names: null, known: null, error: 'too_many' }), after)).toEqual([]);
    expect(
      compare(
        withCt({ names: [], known: [] }),
        withCt({ names: null, known: [], error: 'unavailable' }),
      ),
    ).toEqual([]);
    expect(compare(withCt({ names: [], known: [] }), withCt())).toEqual([]);
  });

  it('writes the line in English and Spanish, bounded to 10 names and 200 characters', () => {
    const change: SurfaceChange = { kind: 'subdomains', added: ['a.a.com', 'b.a.com'] };
    expect(changeText(change, 'en')).toBe('New subdomains in certificate logs: a.a.com, b.a.com');
    expect(changeText(change, 'es')).toBe(
      'Nuevos subdominios en los registros de certificados: a.a.com, b.a.com',
    );
    const many: SurfaceChange = {
      kind: 'subdomains',
      added: Array.from({ length: 12 }, (_, i) => `h${i}.a.com`),
    };
    expect(changeText(many, 'en')).toMatch(/h9\.a\.com \+2 more$/);
    expect(changeText(many, 'es')).toMatch(/h9\.a\.com \+2 más$/);
    const long = changeText({ kind: 'subdomains', added: [`${'x'.repeat(250)}.a.com`] }, 'en');
    expect(long).toContain(`${'x'.repeat(200)}…`);
    expect(changeShortText(change, 'en')).toBe('new subdomains in certificate logs');
    expect(changeShortText(change, 'es')).toBe(
      'nuevos subdominios en los registros de certificados',
    );
  });

  it('readSnapshot keeps ct, and leaves it out when absent', () => {
    const ct = { names: ['a.a.com'], known: ['a.a.com', 'b.a.com'] };
    expect(readSnapshot(withCt(ct))?.ct).toEqual(ct);
    expect(readSnapshot(withCt({ names: null, known: null, error: 'too_many' }))?.ct).toEqual({
      names: null,
      known: null,
      error: 'too_many',
    });
    expect(readSnapshot(withCt({ names: 'x', known: [1], error: 'weird' }))?.ct).toEqual({
      names: null,
      known: null,
    });
    expect(readSnapshot(withCt())).not.toHaveProperty('ct');
  });
});

const page = (over: Record<string, unknown> = {}) => ({
  status: 200,
  title: 'Home',
  signatures: [] as string[],
  scripts: [] as string[],
  known: [] as string[] | null,
  ...over,
});
const snap = (extra: Record<string, unknown>) => ({ ...snapshot(), ...extra });
const compare = (before: unknown, after: unknown) =>
  computeChanges({ result: [], snapshot: before }, { result: [], snapshot: after });
const lists = (cloudflare: unknown, quad9: unknown) => ({ blocklists: { cloudflare, quad9 } });

describe('blocklists and the homepage', () => {
  describe('blocklisted', () => {
    it('reports each resolver that is listed now and was not before', () => {
      expect(compare(snap(lists('clear', 'clear')), snap(lists('listed', 'listed')))).toEqual([
        { kind: 'blocklisted', resolver: 'cloudflare' },
        { kind: 'blocklisted', resolver: 'quad9' },
      ]);
      expect(compare(snap(lists('listed', 'clear')), snap(lists('listed', 'listed')))).toEqual([
        { kind: 'blocklisted', resolver: 'quad9' },
      ]);
    });

    it('counts clear, null and absent as not listed, even in the first scan after deploy', () => {
      for (const before of [snap(lists('clear', null)), snap(lists(null, null)), snapshot()]) {
        expect(compare(before, snap(lists('listed', null)))).toEqual([
          { kind: 'blocklisted', resolver: 'cloudflare' },
        ]);
      }
    });

    it('does not report a resolver that stops listing, still lists, or could not be asked', () => {
      expect(compare(snap(lists('listed', 'listed')), snap(lists('clear', null)))).toEqual([]);
      expect(compare(snap(lists('listed', null)), snap(lists('listed', null)))).toEqual([]);
      expect(compare(snap(lists('clear', 'clear')), snap(lists(null, null)))).toEqual([]);
      expect(compare(snap(lists('listed', 'listed')), snapshot())).toEqual([]);
    });

    it('alerts a second time after listed, null, listed (accepted)', () => {
      expect(compare(snap(lists(null, null)), snap(lists('listed', null)))).toHaveLength(1);
    });
  });

  describe('defacement', () => {
    it('reports the signature ids new in this scan', () => {
      const before = snap({ page: page({ signatures: ['greetz'] }) });
      const after = snap({ page: page({ signatures: ['greetz', 'hacked-by', 'h4cked'] }) });
      expect(compare(before, after)).toEqual([
        { kind: 'defacement', signatures: ['hacked-by', 'h4cked'] },
      ]);
      expect(compare(after, before)).toEqual([]);
    });

    it('is not computed when either page is null or absent', () => {
      const bad = snap({ page: page({ signatures: ['hacked-by'] }) });
      expect(compare(snap({ page: null }), bad)).toEqual([]);
      expect(compare(snapshot(), bad)).toEqual([]);
      expect(compare(bad, snap({ page: null }))).toEqual([]);
      expect(compare(bad, snapshot())).toEqual([]);
    });

    it('ignores ids it does not know', () => {
      const after = readSnapshot(snap({ page: page({ signatures: ['x', 'greetz'] }) }));
      expect(after?.page?.signatures).toEqual(['greetz']);
    });

    it('comes first in the list, with blocklisted next, before the other changes', () => {
      const before = {
        ...scan([check('hsts', 'pass')], snap({ page: page(), ...lists('clear', 'clear') })),
      };
      const after = scan(
        [check('hsts', 'fail')],
        snap({ page: page({ signatures: ['hacked-by'] }), ...lists('clear', 'listed') }),
      );
      expect(computeChanges(before, after).map((change) => change.kind)).toEqual([
        'defacement',
        'blocklisted',
        'check',
      ]);
    });
  });

  describe('title', () => {
    it('reports a different title when both pages answered 2xx', () => {
      expect(
        compare(snap({ page: page({ title: 'A' }) }), snap({ page: page({ title: 'B' }) })),
      ).toEqual([{ kind: 'title', from: 'A', to: 'B' }]);
    });

    it('is silent for the same title, a missing title, or a page that did not answer 2xx', () => {
      const a = page({ title: 'A' });
      expect(compare(snap({ page: a }), snap({ page: a }))).toEqual([]);
      expect(compare(snap({ page: a }), snap({ page: page({ title: null }) }))).toEqual([]);
      expect(compare(snap({ page: page({ title: null }) }), snap({ page: a }))).toEqual([]);
      for (const status of [301, 404, 503]) {
        expect(compare(snap({ page: a }), snap({ page: page({ title: 'B', status }) }))).toEqual(
          [],
        );
        expect(compare(snap({ page: page({ title: 'B', status }) }), snap({ page: a }))).toEqual(
          [],
        );
      }
      expect(compare(snap({ page: null }), snap({ page: a }))).toEqual([]);
    });
  });

  describe('scripts', () => {
    it('reports the hosts of this scan that are not in the baseline known', () => {
      const before = snap({ page: page({ known: ['a.net'] }) });
      const after = snap({ page: page({ scripts: ['a.net', 'b.net', 'c.net'], known: [] }) });
      expect(compare(before, after)).toEqual([{ kind: 'scripts', added: ['b.net', 'c.net'] }]);
    });

    it('is silent without a baseline known: no page, no known, known null', () => {
      const after = snap({ page: page({ scripts: ['b.net'] }) });
      expect(compare(snapshot(), after)).toEqual([]);
      expect(compare(snap({ page: null }), after)).toEqual([]);
      expect(compare(snap({ page: page({ known: null }) }), after)).toEqual([]);
      const { known: _known, ...withoutKnown } = page();
      expect(compare(snap({ page: withoutKnown }), after)).toEqual([]);
      expect(compare(snap({ page: page({ known: [] }) }), snap({ page: null }))).toEqual([]);
    });

    it('does not report a host that was known and came back', () => {
      const before = snap({ page: page({ known: ['a.net'], scripts: [] }) });
      expect(compare(before, snap({ page: page({ scripts: ['a.net'] }) }))).toEqual([]);
    });
  });

  describe('readSnapshot', () => {
    it('keeps blocklists and page, and leaves them out when absent or malformed', () => {
      const stored = snap({ ...lists('listed', 'weird'), page: page({ known: ['a.net'] }) });
      const read = readSnapshot(stored);
      expect(read?.blocklists).toEqual({ cloudflare: 'listed', quad9: null });
      expect(read?.page).toEqual(page({ known: ['a.net'] }));
      expect(readSnapshot(snapshot())).not.toHaveProperty('blocklists');
      expect(readSnapshot(snapshot())).not.toHaveProperty('page');
      expect(readSnapshot(snap({ page: null }))?.page).toBeNull();
      expect(readSnapshot(snap({ page: { status: 'x' }, blocklists: 4 }))).not.toHaveProperty(
        'page',
      );
      expect(
        readSnapshot(snap({ page: { status: 200, scripts: [1], signatures: [] } })),
      ).not.toHaveProperty('page');
      expect(
        readSnapshot(snap({ page: { status: 200, title: 7, scripts: [], signatures: [] } }))?.page,
      ).toEqual({
        status: 200,
        title: null,
        signatures: [],
        scripts: [],
        known: null,
      });
    });
  });

  describe('texts', () => {
    it('writes blocklisted in English and Spanish', () => {
      const cf: SurfaceChange = { kind: 'blocklisted', resolver: 'cloudflare' };
      const q9: SurfaceChange = { kind: 'blocklisted', resolver: 'quad9' };
      expect(changeText(cf, 'en')).toBe(
        "Blocked by Cloudflare's malware-filtering DNS (1.1.1.2): people using it can't reach the site",
      );
      expect(changeText(cf, 'es')).toBe(
        'Bloqueado por el DNS con filtro de malware de Cloudflare (1.1.1.2): quien lo usa no puede abrir el sitio',
      );
      expect(changeText(q9, 'en')).toBe(
        "Blocked by Quad9 (9.9.9.9): people using it can't reach the site",
      );
      expect(changeText(q9, 'es')).toBe(
        'Bloqueado por Quad9 (9.9.9.9): quien lo usa no puede abrir el sitio',
      );
      expect(changeShortText(cf, 'en')).toBe(changeText(cf, 'en'));
    });

    it('writes defacement with the phrases, not the ids', () => {
      const change: SurfaceChange = { kind: 'defacement', signatures: ['hacked-by', 'cyber-army'] };
      expect(changeText(change, 'en')).toBe(
        'Signs of defacement on the homepage: "hacked by", "cyber army"',
      );
      expect(changeText(change, 'es')).toBe(
        'Señales de defacement en la página de inicio: «hacked by», «cyber army»',
      );
    });

    it('writes the title change, bounded to 200 code points, with a URL scheme broken', () => {
      const change: SurfaceChange = { kind: 'title', from: 'A', to: 'B' };
      expect(changeText(change, 'en')).toBe('Homepage title changed: "A" → "B"');
      expect(changeText(change, 'es')).toBe('El título de la página de inicio cambió: «A» → «B»');
      const long = changeText({ kind: 'title', from: 'x', to: '😀'.repeat(250) }, 'en');
      expect(long).toContain(`${'😀'.repeat(200)}…`);
      expect(long).not.toContain('😀'.repeat(201));
      expect(changeText({ kind: 'title', from: 'x', to: 'see https://evil.test' }, 'en')).toContain(
        'https:​//evil.test',
      );
      expect(changeShortText(change, 'en')).toBe('homepage title changed');
    });

    it('writes the scripts with the hint, at most 10 hosts and then the rest counted', () => {
      const change: SurfaceChange = { kind: 'scripts', added: ['cdn.example.net'] };
      expect(changeText(change, 'en')).toBe(
        'Scripts from new domains on the homepage: cdn.example.net. Check that you added them: an injected script can steal what visitors type.',
      );
      expect(changeText(change, 'es')).toMatch(
        /^Scripts de dominios nuevos en la página de inicio: cdn\.example\.net\. Comprueba/,
      );
      const many: SurfaceChange = {
        kind: 'scripts',
        added: Array.from({ length: 12 }, (_, i) => `h${i}.net`),
      };
      expect(changeText(many, 'en')).toMatch(/h9\.net \+2 more\. Check/);
      expect(changeShortText(many, 'es')).toBe('scripts de dominios nuevos en la página de inicio');
      expect(changeShortText(many, 'en')).toBe('scripts from new domains on the homepage');
    });
  });
});
