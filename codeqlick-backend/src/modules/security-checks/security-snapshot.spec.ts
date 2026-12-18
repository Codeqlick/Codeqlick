import { describe, expect, it } from 'vitest';
import type { SecurityInputs } from './security-check-inputs.js';
import { buildSnapshot, normaliseRecord, normaliseSet } from './security-snapshot.js';

const NOW = new Date('2026-11-19T10:00:00Z');

function inputs(
  dns: Partial<SecurityInputs['dns']> = {},
  tls: Partial<NonNullable<SecurityInputs['web']['tls']>> | null = {},
): SecurityInputs {
  return {
    domain: 'a.com',
    now: NOW,
    retire: null,
    web: {
      page: null,
      certificateFailed: false,
      http: null,
      securityTxt: null,
      tls:
        tls === null
          ? null
          : {
              version: 'TLSv1.3',
              cipher: 'X',
              authorized: true,
              authError: null,
              validTo: new Date('2026-12-19T10:00:00Z'),
              issuer: "Let's Encrypt",
              tls10: false,
              tls11: false,
              ...tls,
            },
    },
    dns: {
      mx: [{ exchange: 'MX.A.com.', priority: 10 }],
      txt: ['v=spf1 -all'],
      spf: { records: ['v=spf1  -ALL.'], lookups: 0, redirectRecord: null },
      dmarc: ['v=DMARC1; p=reject'],
      dkim: [],
      caa: ['0 letsencrypt.org'],
      ns: ['NS2.a.com.', 'ns1.a.com'],
      mtaSts: { txt: ['v=STSv1; id=1'], policy: null },
      tlsRpt: [],
      dnssec: { ad: true, hasDs: true },
      ...dns,
    },
  };
}

describe('normaliseRecord / normaliseSet', () => {
  it('trims, lower-cases, collapses whitespace and drops a trailing dot', () => {
    expect(normaliseRecord('  V=SPF1   Include:X.Com. ')).toBe('v=spf1 include:x.com');
  });

  it('sorts, drops repeats and empties, and keeps null', () => {
    expect(normaliseSet(['b.', 'A', 'a', ' '])).toEqual(['a', 'b']);
    expect(normaliseSet([])).toEqual([]);
    expect(normaliseSet(null)).toBeNull();
  });
});

describe('buildSnapshot', () => {
  it('normalises every record set and reads the certificate', () => {
    expect(buildSnapshot(inputs())).toEqual({
      dns: {
        mx: ['10 mx.a.com'],
        spf: ['v=spf1 -all'],
        dmarc: ['v=dmarc1; p=reject'],
        caa: ['0 letsencrypt.org'],
        mtaSts: ['v=stsv1; id=1'],
        ns: ['ns1.a.com', 'ns2.a.com'],
        dnssec: 'signed',
      },
      page: null,
      cert: { issuer: "Let's Encrypt", expires: '2026-12-19T10:00:00.000Z', days: 30 },
    });
  });

  it('sorts MX records by their normalised text', () => {
    const snapshot = buildSnapshot(
      inputs({
        mx: [
          { exchange: 'b.a.com', priority: 20 },
          { exchange: 'a.a.com', priority: 10 },
        ],
      }),
    );
    expect(snapshot.dns.mx).toEqual(['10 a.a.com', '20 b.a.com']);
  });

  it('keeps null for a lookup that failed and [] for no records', () => {
    const snapshot = buildSnapshot(
      inputs({
        mx: null,
        txt: null,
        dmarc: null,
        caa: [],
        ns: null,
        mtaSts: { txt: [], policy: null, failed: true },
      }),
    );
    expect(snapshot.dns).toMatchObject({
      mx: null,
      spf: null,
      dmarc: null,
      caa: [],
      ns: null,
      mtaSts: null,
    });
    expect(buildSnapshot(inputs({ mtaSts: { txt: [], policy: null } })).dns.mtaSts).toEqual([]);
  });

  it('has no SPF record (not null) when the TXT lookup worked and found none', () => {
    const snapshot = buildSnapshot(
      inputs({ txt: [], spf: { records: [], lookups: 0, redirectRecord: null } }),
    );
    expect(snapshot.dns.spf).toEqual([]);
  });

  it('maps the validating resolver answer to the DNSSEC state', () => {
    expect(buildSnapshot(inputs({ dnssec: { ad: true, hasDs: true } })).dns.dnssec).toBe('signed');
    expect(buildSnapshot(inputs({ dnssec: { ad: false, hasDs: false } })).dns.dnssec).toBe(
      'unsigned',
    );
    expect(buildSnapshot(inputs({ dnssec: { ad: null, hasDs: null } })).dns.dnssec).toBeNull();
  });

  it('leaves the certificate unknown without a handshake or without its details', () => {
    expect(buildSnapshot(inputs({}, null)).cert).toEqual({
      issuer: null,
      expires: null,
      days: null,
    });
    expect(buildSnapshot(inputs({}, { issuer: null, validTo: null })).cert).toEqual({
      issuer: null,
      expires: null,
      days: null,
    });
  });

  it('counts whole days left, negative once expired', () => {
    expect(buildSnapshot(inputs({}, { validTo: new Date('2026-11-19T09:00:00Z') })).cert.days).toBe(
      -1,
    );
    expect(buildSnapshot(inputs({}, { validTo: new Date('2026-11-26T09:59:00Z') })).cert.days).toBe(
      6,
    );
  });
});

describe('buildSnapshot: the homepage', () => {
  const withPage = (body: string, status = 200, domain = 'a.com') => {
    const base = inputs();
    return buildSnapshot({
      ...base,
      domain,
      web: { ...base.web, page: { url: `https://${domain}/`, status, headers: {}, body } },
    }).page!;
  };

  it('is null when the homepage was not read', () => {
    expect(buildSnapshot(inputs()).page).toBeNull();
  });

  it('keeps the status and finds nothing on a plain page', () => {
    expect(withPage('<html><head><title>Hi</title></head><body>Hello</body></html>', 503)).toEqual({
      status: 503,
      title: 'Hi',
      signatures: [],
      scripts: [],
    });
  });

  describe('title', () => {
    it('decodes entities once, collapses whitespace and trims', () => {
      expect(
        withPage(
          '<TITLE lang="en">\n  Tom &amp; Jerry &lt;3\n &#39;x&#39; &#x41;&#66; &quot;q&quot;&amp;lt; </TITLE >',
        ).title,
      ).toBe('Tom & Jerry <3 \'x\' AB "q"&lt;');
    });

    it('takes the first title element, and null when missing, empty or unclosed', () => {
      expect(withPage('<title>One</title><title>Two</title>').title).toBe('One');
      expect(withPage('<p>no title</p>').title).toBeNull();
      expect(withPage('<title>  \n </title>').title).toBeNull();
      expect(withPage('<title>never closed <p>x').title).toBeNull();
    });

    it('leaves invalid numeric entities as they are', () => {
      expect(withPage('<title>&#0; &#xD800; &#1114112; ok</title>').title).toBe(
        '&#0; &#xD800; &#1114112; ok',
      );
    });

    it('is cut to 200 code points without splitting a pair', () => {
      const title = withPage(`<title>${'😀'.repeat(300)}</title>`).title!;
      expect(Array.from(title)).toHaveLength(200);
      expect(title).toBe('😀'.repeat(200));
    });
  });

  describe('signatures', () => {
    it('finds the five phrases case-insensitively, sorted', () => {
      const page = withPage(
        '<body><h1>HACKED   BY x</h1><p>h4cked h3cked</p><p>Defaced by</p><i>GREETZ to all</i><p>Cyber Army</p></body>',
      );
      expect(page.signatures).toEqual([
        'cyber-army',
        'defaced-by',
        'greetz',
        'h4cked',
        'hacked-by',
      ]);
    });

    it('finds a phrase in the title, and across tags that are replaced by a space', () => {
      expect(withPage('<title>Hacked by Zed</title>').signatures).toEqual(['hacked-by']);
      expect(withPage('<p>hacked<b>by</b></p>').signatures).toEqual(['hacked-by']);
      expect(withPage('<p>hac<b>ked by</b></p>').signatures).toEqual([]);
      expect(withPage('<p>hacked <b>by</b> me</p>').signatures).toEqual(['hacked-by']);
    });

    it('does not take greetz inside another word or h4cked-like words', () => {
      expect(withPage('<p>megreetzs</p><p>hack</p>').signatures).toEqual([]);
    });

    it('ignores phrases inside scripts, styles, noscript and comments', () => {
      const body =
        '<script>var a = "hacked by";</script><style>/* defaced by */</style>' +
        '<noscript>greetz</noscript><!-- cyber army --><SCRIPT type="x">h4cked</SCRIPT>';
      expect(withPage(body).signatures).toEqual([]);
    });

    it('reads text after a closed script, and drops the rest of an unclosed one or comment', () => {
      expect(withPage('<script>x</script><p>hacked by</p>').signatures).toEqual(['hacked-by']);
      expect(withPage('<script>x<p>hacked by</p>').signatures).toEqual([]);
      expect(withPage('<!-- never closed <p>hacked by</p>').signatures).toEqual([]);
      expect(withPage('a < b and hacked by').signatures).toEqual(['hacked-by']);
    });
  });

  describe('scripts', () => {
    const hosts = (body: string, domain = 'a.com') => withPage(body, 200, domain).scripts;
    const script = (src: string) => `<script src="${src}"></script>`;

    it('lists external hosts, lower-cased, without port or trailing dot, sorted and de-duplicated', () => {
      expect(
        hosts(
          script('https://CDN.Example.net:8443/a.js') +
            script('http://b.net./x.js') +
            script('https://b.net/y.js') +
            script('https://user:pw@c.org/z.js'),
        ),
      ).toEqual(['b.net', 'cdn.example.net', 'c.org'].toSorted());
    });

    it('leaves out the verified name, its subdomains, the name without www and its subdomains', () => {
      const body =
        script('https://a.com/x.js') +
        script('https://cdn.a.com/x.js') +
        script('//static.a.com/x.js') +
        script('https://www.a.com/x.js') +
        script('https://nota.com/x.js') +
        script('https://a.com.evil.net/x.js');
      expect(hosts(body)).toEqual(['a.com.evil.net', 'nota.com']);
      // The verified name is www.a.com: a.com and its subdomains are the site too.
      expect(hosts(body, 'www.a.com')).toEqual(['a.com.evil.net', 'nota.com']);
      expect(
        hosts(script('https://a.com/x.js') + script('https://img.a.com/x.js'), 'www.a.com'),
      ).toEqual([]);
    });

    it('reads protocol-relative URLs and quote styles', () => {
      expect(
        hosts("<script async src='//x.net/a.js'></script><script SRC=https://y.net/b.js></script>"),
      ).toEqual(['x.net', 'y.net']);
    });

    it('skips relative paths, other schemes, invalid hosts and src-like attributes', () => {
      const body =
        script('/local.js') +
        script('local.js') +
        script('data:text/javascript,alert(1)') +
        script('https://exa mple.com/x.js') +
        script('https://-bad-.net/x.js') +
        script('https://[::1]/x.js') +
        script('https://localhost/x.js') +
        '<script data-src="https://data.net/a.js"></script>' +
        '<script>var s = "https://inline.net/a.js";</script>' +
        '<img src="https://img.net/a.png">';
      expect(hosts(body)).toEqual([]);
    });

    it('does not read scripts in comments or noscript', () => {
      expect(
        hosts(
          `<!-- ${script('https://old.net/a.js')} --><noscript>${script('https://n.net/a.js')}</noscript>`,
        ),
      ).toEqual([]);
    });

    it('keeps at most 50, the first in order', () => {
      const body = Array.from({ length: 80 }, (_, i) =>
        script(`https://h${String(i).padStart(2, '0')}.net/a.js`),
      ).join('');
      const found = hosts(body);
      expect(found).toHaveLength(50);
      expect(found[0]).toBe('h00.net');
      expect(found[49]).toBe('h49.net');
    });
  });

  it('parses each pathological 3 MB body in under a second', () => {
    const bodies = [
      '<'.repeat(3_000_000),
      '< '.repeat(1_500_000),
      '<a'.repeat(1_500_000),
      '<script>'.repeat(375_000),
      `<title>${'a'.repeat(3_000_000)}`,
      '<!-- '.repeat(600_000),
    ];
    for (const body of bodies) {
      const started = Date.now();
      withPage(body);
      expect(Date.now() - started).toBeLessThan(1000);
    }
  });

  describe('title safety', () => {
    it('turns controls into spaces and drops bidi overrides, even from entities', () => {
      expect(withPage('<title>a\u0000b\u0007c&#x202E;d&#8238;e&#0;f&#x1;g⁧h</title>').title).toBe(
        'a b cde&#0;f gh',
      );
      expect(JSON.stringify(withPage('<title>x\u0000y</title>')).includes('\\u0000')).toBe(false);
    });

    it('skips a title inside svg, comments and scripts, and takes the first one outside', () => {
      expect(withPage('<svg><title>Icon</title></svg><title>Real</title>').title).toBe('Real');
      expect(withPage('<svg viewBox="0 0 1 1"><title>Icon</title></svg>').title).toBeNull();
      expect(withPage('<!-- <title>Old</title> --><title>New</title>').title).toBe('New');
      expect(withPage('<script>"<title>X</title>"</script><title>Y</title>').title).toBe('Y');
      expect(withPage('<svg/><title>After</title>').title).toBe('After');
    });
  });

  describe('parser edge cases', () => {
    it('treats <!--> and <!---> as empty comments', () => {
      expect(withPage('<!--><p>hacked by</p>').signatures).toEqual(['hacked-by']);
      expect(withPage('<!---><p>hacked by</p>').signatures).toEqual(['hacked-by']);
      expect(withPage('<!----><p>hacked by</p>').signatures).toEqual(['hacked-by']);
    });

    it('does not take <script-x> or <scriptfoo> for a script', () => {
      const body =
        '<script-x src="https://x.net/a.js">greetz</script-x><scriptfoo src="https://y.net/a.js">';
      const page = withPage(body);
      expect(page.scripts).toEqual([]);
      expect(page.signatures).toEqual(['greetz']);
    });
  });

  describe('script hosts that try to hide', () => {
    const hosts = (body: string) => withPage(body).scripts;

    it.each([
      ['a slash instead of a space', '<script/src="https://evil.com/a.js"></script>'],
      ['no space after a quote', '<script type="module"src="https://evil.com/a.js"></script>'],
      ['entities in the URL', '<script src="https:&#x2f;&#x2f;evil.com/a.js"></script>'],
      ['backslashes', '<script src="\\\\evil.com/a.js"></script>'],
      ['a newline inside the slashes', '<script src="/\n/evil.com/a.js"></script>'],
      ['a tab in the scheme', '<script src="ht\ttps://evil.com/a.js"></script>'],
      [
        'a > inside another quoted value',
        '<script data-x="a>b" src="https://evil.com/a.js"></script>',
      ],
      ['upper case and unquoted', '<SCRIPT SRC=//evil.com/a.js></SCRIPT>'],
    ])('finds the host with %s', (_label, body) => {
      expect(hosts(body)).toEqual(['evil.com']);
    });

    it('takes the first src, and relative or own URLs are not external', () => {
      expect(hosts('<script src="/a.js" src="https://evil.com/a.js"></script>')).toEqual([]);
      expect(hosts('<script src="a.js"></script><script src="../b.js"></script>')).toEqual([]);
      expect(hosts('<script src="data:text/javascript,1"></script>')).toEqual([]);
    });
  });

  it('stays fast on a 3 MB body of unclosed tags, comments and titles', () => {
    const bodies = [
      '<title'.repeat(500_000),
      '<script '.repeat(375_000),
      '<!--'.repeat(750_000),
      '<a '.repeat(1_000_000),
      '<title>'.repeat(400_000),
      `<script src="https://x.net/a.js" ${' '.repeat(3_000_000)}`,
    ];
    const started = Date.now();
    for (const body of bodies) withPage(body);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
