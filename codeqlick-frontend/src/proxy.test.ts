import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import proxy, { config } from './proxy';
import { decodeSsoCookie, landingPath } from './lib/sso';

/** A browser's navigation to `path` on `host`, with its own Accept-Language. */
function visit(host: string, path: string, language = 'en') {
  return proxy(
    new NextRequest(`http://${host}${path}`, {
      headers: { host, 'accept-language': language, 'sec-fetch-dest': 'document' },
    }),
  );
}

describe('proxy: languages', () => {
  it('picks the visitor’s language among English and Spanish', async () => {
    const spanish = await visit('codeqlick.com', '/', 'es-ES,es;q=0.9');
    expect(spanish.headers.get('location')).toMatch(/\/es$/);
    // Anything else: English.
    const french = await visit('codeqlick.com', '/', 'fr-FR,fr;q=0.9');
    expect(french.headers.get('location')).toMatch(/\/en$/);
  });

  it('serves an app host at its short addresses, in the page’s language', async () => {
    const response = await visit('meetings.codeqlick.com', '/es/rooms');
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('x-middleware-rewrite')).toContain('/es/meetings/rooms');
  });
});

describe('proxy: single sign-on through the account host (decision 108)', () => {
  it('starts the flow from a client host’s sign-in page, with a host-only cookie', async () => {
    const response = await visit('meetings.codeqlick.com', '/es/login?next=/es/rooms');
    const location = new URL(response.headers.get('location')!);
    expect(location.origin).toBe('http://account.codeqlick.com');
    expect(location.pathname).toBe('/es/authorize');
    expect(location.searchParams.get('client')).toBe('meetings');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^cq_sso_[A-Za-z0-9_-]{16}=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it('answers a Link’s prefetch of the sign-in page with nothing, so it never loops', async () => {
    const response = await proxy(
      new NextRequest('http://meetings.codeqlick.com/en/login?next=%2Fen%2Froom', {
        headers: { host: 'meetings.codeqlick.com', rsc: '1', 'next-router-prefetch': '1' },
      }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('sends the pages reached from emails to the account host, query kept', async () => {
    const response = await visit('codeqlick.com', '/es/reset-password?token=abc');
    expect(response.headers.get('location')).toBe(
      'http://account.codeqlick.com/es/reset-password?token=abc',
    );
  });

  it('serves the account pages at short addresses on the account host', async () => {
    const response = await visit('account.codeqlick.com', '/es/privacy');
    // Signed out: the account's own sign-in page, coming back here.
    expect(response.headers.get('location')).toBe(
      'http://account.codeqlick.com/es/login?next=%2Fes%2Faccount%2Fprivacy',
    );
    const login = await visit('account.codeqlick.com', '/es/login');
    expect(login.headers.get('location')).toBeNull();
  });
});

describe('proxy: the status host (decision 151)', () => {
  it('sends / to the visitor’s language', async () => {
    const response = await visit('status.codeqlick.com', '/', 'es-ES,es;q=0.9');
    expect(response.headers.get('location')).toMatch(/\/es$/);
  });

  it('serves /{locale} as the status site’s page, keeping the address', async () => {
    const response = await visit('status.codeqlick.com', '/es');
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('x-middleware-rewrite')).toContain('/es/status-site');
  });

  it('sends the website’s sections and the apps to the main host, query kept', async () => {
    const blog = await visit('status.codeqlick.com', '/en/blog?page=2');
    expect(blog.headers.get('location')).toBe('http://codeqlick.com/en/blog?page=2');
    const app = await visit('status.codeqlick.com', '/es/meetings/rooms');
    expect(app.headers.get('location')).toBe('http://codeqlick.com/es/meetings/rooms');
  });

  it('answers any other path with the 404 page', async () => {
    for (const path of ['/en/nope', '/es/status-site']) {
      const response = await visit('status.codeqlick.com', path);
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('x-middleware-rewrite')).toMatch(/\/status-not-found$/);
    }
  });

  it('sends the sign-in pages to the account host and never starts single sign-on', async () => {
    const reset = await visit('status.codeqlick.com', '/es/reset-password?token=abc');
    expect(reset.headers.get('location')).toBe(
      'http://account.codeqlick.com/es/reset-password?token=abc',
    );
    const login = await visit('status.codeqlick.com', '/es/login?next=%2Fes%2Fportal');
    expect(login.headers.get('set-cookie') ?? '').not.toMatch(/cq_sso_/);
    expect(login.headers.get('location')).toBe('http://codeqlick.com/es/login?next=%2Fes%2Fportal');
    const register = await visit('status.codeqlick.com', '/en/register');
    expect(register.headers.get('location')).toBe('http://codeqlick.com/en/register');
  });

  it('is served when single sign-on is off too', async () => {
    vi.stubEnv('ACCOUNT_SSO', 'false');
    const response = await visit('status.codeqlick.com', '/en');
    vi.unstubAllEnvs();
    expect(response.headers.get('x-middleware-rewrite')).toContain('/en/status-site');
  });

  it('names its Content Security Policy context `status`: forms go nowhere else', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CSP_ENFORCE', 'true');
    const response = await proxy(
      new NextRequest('http://status.codeqlick.com/en', {
        headers: {
          host: 'status.codeqlick.com',
          'x-forwarded-proto': 'https',
          'sec-fetch-dest': 'document',
        },
      }),
    );
    vi.unstubAllEnvs();
    const policy = response.headers.get('content-security-policy')!;
    expect(policy).toContain("form-action 'self'");
    // Images are the page's own, as on every host that is not the website.
    expect(policy).not.toMatch(/img-src[^;]*https:(?!\/\/)/);
  });
});

describe('proxy: Content Security Policy (architecture 6.4)', () => {
  afterEach(() => vi.unstubAllEnvs());

  function page(host: string, path: string, headers: Record<string, string> = {}) {
    return proxy(
      new NextRequest(`http://${host}${path}`, {
        headers: { host, 'x-forwarded-proto': 'https', 'sec-fetch-dest': 'document', ...headers },
      }),
    );
  }

  /** The request headers the render will see (the override list the proxy answered). */
  function forwarded(response: Response): Record<string, string> {
    const names = response.headers.get('x-middleware-override-headers')?.split(',') ?? [];
    return Object.fromEntries(
      names.map((name) => [name, response.headers.get(`x-middleware-request-${name}`) ?? '']),
    );
  }

  it('sends nothing outside production', async () => {
    const response = await page('codeqlick.com', '/en/about');
    expect(response.headers.get('content-security-policy')).toBeNull();
  });

  it('reports the strict policy and hands its nonce to the render', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const response = await page('codeqlick.com', '/en/about', { 'x-nonce': 'forged' });
    const strict = response.headers.get('content-security-policy-report-only')!;
    const nonce = /'nonce-([^']+)'/.exec(strict)?.[1];
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(response.headers.get('content-security-policy')).toContain("'unsafe-inline'");
    expect(response.headers.get('reporting-endpoints')).toBe(
      'csp="https://codeqlick.com/api/csp-report"',
    );
    const request = forwarded(response);
    expect(request['x-nonce']).toBe(nonce);
    expect(request['content-security-policy']).toBe(strict);
    // The visitor's own headers still reach the page.
    expect(request.host).toBe('codeqlick.com');
  });

  it('enforces it on an app host when CSP_ENFORCE is on, and keeps the rewrite', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CSP_ENFORCE', 'true');
    const response = await page('meetings.codeqlick.com', '/en/abc-defg-hij');
    expect(response.headers.get('x-middleware-rewrite')).toContain('/en/meetings/abc-defg-hij');
    const policy = response.headers.get('content-security-policy')!;
    expect(policy).toContain("'strict-dynamic'");
    expect(policy).not.toContain("'unsafe-inline' https://challenges");
    expect(policy).toContain('https://meetings.codeqlick.com');
    expect(response.headers.get('content-security-policy-report-only')).toBeNull();
    expect(forwarded(response)['x-nonce']).toBe(/'nonce-([^']+)'/.exec(policy)?.[1]);
  });

  it('covers the account host: its nonce, and forms that go on to every client host', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CSP_ENFORCE', 'true');
    const response = await page('account.codeqlick.com', '/en/login');
    const policy = response.headers.get('content-security-policy')!;
    expect(forwarded(response)['x-nonce']).toBe(/'nonce-([^']+)'/.exec(policy)?.[1]);
    const formAction = /form-action ([^;]+)/.exec(policy)?.[1] ?? '';
    for (const origin of [
      'https://codeqlick.com',
      'https://account.codeqlick.com',
      'https://meetings.codeqlick.com',
    ]) {
      expect(formAction).toContain(origin);
    }
    // A sign-in without JavaScript for a desktop program ends on a port of the person's machine.
    expect(formAction.split(' ')).toContain('http://127.0.0.1:*');
    // No remote images on the account host (no Markdown, no ads there).
    expect(/img-src ([^;]+)/.exec(policy)?.[1]).not.toContain('https:');
  });

  it('lets only the account host send forms on to a desktop program', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CSP_ENFORCE', 'true');
    for (const host of ['codeqlick.com', 'meetings.codeqlick.com']) {
      const policy = (await page(host, '/en')).headers.get('content-security-policy')!;
      expect(/form-action ([^;]+)/.exec(policy)?.[1]).not.toContain('127.0.0.1');
    }
  });

  it('makes a new nonce for every response', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const nonces = await Promise.all(
      [1, 2].map(async () => forwarded(await page('codeqlick.com', '/en'))['x-nonce']),
    );
    expect(nonces[0]).not.toBe(nonces[1]);
  });
});

describe('proxy: the console on the main host (architecture 6.3.1)', () => {
  afterEach(() => vi.unstubAllEnvs());

  /** A signed-in navigation: an access token that expires in an hour (the API checks it, not us). */
  function signedIn(host: string, path: string) {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${part({ alg: 'none' })}.${part({ exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
    return proxy(
      new NextRequest(`http://${host}${path}`, {
        headers: { host, cookie: `cq_at=${token}`, 'sec-fetch-dest': 'document' },
      }),
    );
  }

  const ADDRESSES = [
    '/console',
    '/console/acme/site',
    '/docs',
    '/report',
    '/terms-of-use',
    '/status/acme',
    '/status-updates/confirm',
    '/analytics/token',
    '/cli',
    '/invite',
    '/github/setup',
  ];

  it('serves every address as its route, in both languages, keeping the query', async () => {
    for (const host of ['codeqlick.com', 'localhost:3000']) {
      for (const locale of ['en', 'es']) {
        for (const address of ADDRESSES) {
          for (const query of ['', '?tab=git&x=1']) {
            const response = await signedIn(host, `/${locale}${address}${query}`);
            expect(response.headers.get('location'), `${host}${address}`).toBeNull();
            const rewrite = response.headers.get('x-middleware-rewrite')!;
            const target = new URL(rewrite);
            expect(target.pathname).toBe(`/${locale}/cloud${address}`);
            expect(target.search).toBe(query);
          }
        }
      }
    }
  });

  it('asks a signed-out visitor to sign in and comes back to the short address', async () => {
    for (const path of ['/es/console', '/es/console/acme/site', '/en/cli', '/en/invite']) {
      const response = await visit('codeqlick.com', `${path}?code=ABCD-1234`);
      const login = new URL(response.headers.get('location')!);
      expect(login.pathname, path).toBe(`/${path.slice(1, 3)}/login`);
      expect(login.searchParams.get('next')).toBe(`${path}?code=ABCD-1234`);
    }
    // The pages anyone can open stay public.
    const status = await visit('codeqlick.com', '/es/status/acme');
    expect(status.headers.get('location')).toBeNull();
  });

  it('starts single sign-on as the website’s client, keeping the short address to come back to', async () => {
    const start = await visit('codeqlick.com', '/es/login?next=%2Fes%2Fconsole%2Facme');
    const location = new URL(start.headers.get('location')!);
    expect(location.origin).toBe('http://account.codeqlick.com');
    expect(location.searchParams.get('client')).toBe('site');
    const cookie = /^cq_sso_[A-Za-z0-9_-]{16}=([^;]+)/.exec(start.headers.get('set-cookie')!)![1]!;
    const kept = decodeSsoCookie(cookie);
    expect(kept?.returnTo).toBe('/es/console/acme');
    // And the callback lands there, not on the cloud host.
    expect(landingPath('site', 'es', kept!.returnTo, 'CLIENT')).toBe('/es/console/acme');
  });

  it('tells the not-found page it is the console’s, with a header a visitor can’t send', async () => {
    const console = await signedIn('codeqlick.com', '/es/console/nada');
    expect(console.headers.get('x-middleware-request-x-platform-page')).toBe('1');
    // The documentation, the terms and the report form wear the website's frame, 404 included.
    for (const path of ['/es/docs/nada', '/es/report/nada', '/en/terms-of-use/nada']) {
      const page = await signedIn('codeqlick.com', path);
      expect(page.headers.get('x-middleware-request-x-platform-page'), path).toBe('public');
    }
    // A forged header on any other page is dropped.
    const forged = await proxy(
      new NextRequest('http://codeqlick.com/es/about', {
        headers: { host: 'codeqlick.com', 'x-platform-page': '1' },
      }),
    );
    expect(forged.headers.get('x-middleware-request-x-platform-page')).toBeNull();
    const forgedRewrite = await proxy(
      new NextRequest('http://meetings.codeqlick.com/es/rooms', {
        headers: { host: 'meetings.codeqlick.com', 'x-platform-page': '1' },
      }),
    );
    expect(forgedRewrite.headers.get('x-middleware-request-x-platform-page')).toBeNull();
  });

  it('keeps the query of GitHub’s return, with or without a locale', async () => {
    const query = '?installation_id=123&setup_action=install&code=abc&state=xyz';
    const bare = await visit('codeqlick.com', `/github/setup${query}`, 'es-ES,es;q=0.9');
    expect(bare.headers.get('location')).toBe(`http://codeqlick.com/es/github/setup${query}`);
    const english = await visit('codeqlick.com', `/github/setup${query}`);
    expect(english.headers.get('location')).toBe(`http://codeqlick.com/en/github/setup${query}`);
    const served = await signedIn('codeqlick.com', `/es/github/setup${query}`);
    const target = new URL(served.headers.get('x-middleware-rewrite')!);
    expect(target.pathname).toBe('/es/cloud/github/setup');
    expect(target.search).toBe(query);
  });

  it('refreshes an expiring session through the main host’s rewrite', async () => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const expired = `${part({ alg: 'none' })}.${part({ exp: Math.floor(Date.now() / 1000) - 60 })}.x`;
    const fresh = `${part({ alg: 'none' })}.${part({ exp: Math.floor(Date.now() / 1000) + 900 })}.y`;
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ accessToken: fresh, refreshToken: 'rt-new', expiresIn: 900 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const response = await proxy(
        new NextRequest('http://codeqlick.com/es/console/acme?tab=git', {
          headers: {
            host: 'codeqlick.com',
            cookie: `cq_at=${expired}; cq_rt=rt-old`,
            'sec-fetch-dest': 'document',
          },
        }),
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('x-middleware-rewrite')).toContain('/es/cloud/console/acme');
      // The browser gets the new tokens, and the render sees them in its own request.
      const cookies = response.headers.get('set-cookie') ?? '';
      expect(cookies).toContain(`cq_at=${fresh}`);
      expect(cookies).toContain('cq_rt=rt-new');
      expect(response.headers.get('x-middleware-request-cookie') ?? '').toContain(fresh);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Changed by the owner's decision of 2026-12-29 (architecture 6.3.1): no redirects. The old
  // `/{locale}/cloud/…` addresses are a 404 and the cloud host answers 410 (the tests in
  // `proxy-switch.test.ts` cover every case).
  it('answers 404, not a redirect, for /{locale}/cloud/…, and 410 on the cloud host', async () => {
    const away = await visit('codeqlick.com', '/es/cloud/console/acme?tab=git');
    expect(away.headers.get('location')).toBeNull();
    expect(new URL(away.headers.get('x-middleware-rewrite')!).pathname).toBe(
      '/es/status-not-found',
    );
    const there = await visit('cloud.codeqlick.com', '/es/console/acme?tab=git');
    expect(there.status).toBe(410);
    expect(there.headers.get('location')).toBeNull();
  });

  it('does not ask a signed-out visitor of the cloud host to sign in: nothing is served there', async () => {
    const response = await visit('cloud.codeqlick.com', '/es/console');
    expect(response.status).toBe(410);
    expect(response.headers.get('location')).toBeNull();
  });

  it('serves a menu and a Citas page called status, and a team called blog', async () => {
    const menu = await visit('menu.codeqlick.com', '/es/status');
    expect(new URL(menu.headers.get('x-middleware-rewrite')!).pathname).toBe('/es/menu/status');
    const citas = await visit('citas.codeqlick.com', '/es/docs?x=1');
    expect(new URL(citas.headers.get('x-middleware-rewrite')!).pathname).toBe('/es/citas/docs');
    const team = await signedIn('codeqlick.com', '/es/console/blog');
    expect(new URL(team.headers.get('x-middleware-rewrite')!).pathname).toBe(
      '/es/cloud/console/blog',
    );
    const blog = await visit('codeqlick.com', '/es/blog');
    expect(blog.headers.get('x-middleware-rewrite')).toBeNull();
  });

  it('leaves the account host and the status host as they were', async () => {
    const docs = await visit('status.codeqlick.com', '/es/docs');
    expect(docs.headers.get('x-middleware-rewrite')).toMatch(/\/status-not-found$/);
    const status = await visit('status.codeqlick.com', '/es/status/acme');
    expect(status.headers.get('x-middleware-rewrite')).toMatch(/\/status-not-found$/);
    const account = await visit('account.codeqlick.com', '/es/docs');
    // Signed out, the account's own sign-in: its route is the account's, not the platform's.
    expect(account.headers.get('location')).toBe(
      'http://account.codeqlick.com/es/login?next=%2Fes%2Faccount%2Fdocs',
    );
  });

  it('keeps the apps’ stricter image rule on the console and the public pages of the platform', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CSP_ENFORCE', 'true');
    const images = async (host: string, path: string) => {
      const response = await proxy(
        new NextRequest(`http://${host}${path}`, {
          headers: { host, 'x-forwarded-proto': 'https', 'sec-fetch-dest': 'document' },
        }),
      );
      return /img-src ([^;]+)/.exec(response.headers.get('content-security-policy')!)?.[1];
    };
    for (const path of ['/es/console', '/es/docs', '/es/status/acme', '/en/terms-of-use']) {
      expect(await images('codeqlick.com', path), path).not.toContain('https:');
    }
    // The website keeps remote images (Markdown), and so do pages that only look alike.
    for (const path of ['/es/blog', '/es/pricing', '/es', '/es/about']) {
      expect(await images('codeqlick.com', path), path).toContain('https:');
    }
  });
});

describe('proxy: the language of a menu’s page (architecture 4.20, 3d)', () => {
  /** The `x-page-lang` the render will see; undefined when it sees none. */
  async function pageLang(host: string, path: string, headers: Record<string, string> = {}) {
    const response = await proxy(
      new NextRequest(`http://${host}${path}`, {
        headers: { host, 'sec-fetch-dest': 'document', ...headers },
      }),
    );
    const listed = response.headers.get('x-middleware-override-headers')?.split(',') ?? [];
    return listed.includes('x-page-lang')
      ? response.headers.get('x-middleware-request-x-page-lang')
      : undefined;
  }

  it('says French or German for a menu’s page', async () => {
    expect(await pageLang('menu.codeqlick.com', '/en/bar-alba?lang=fr')).toBe('fr');
    expect(await pageLang('menu.codeqlick.com', '/es/bar-alba?lang=de')).toBe('de');
    // The main host's address goes on to the app's, the query kept.
    const moved = await visit('codeqlick.com', '/en/menu/bar-alba?lang=de');
    expect(moved.headers.get('location')).toBe('http://menu.codeqlick.com/en/bar-alba?lang=de');
  });

  it('says nothing for another value or another page', async () => {
    for (const path of ['/en/bar-alba', '/en/bar-alba?lang=it', '/en/reportar?lang=fr']) {
      expect(await pageLang('menu.codeqlick.com', path), path).toBeUndefined();
    }
    expect(await pageLang('codeqlick.com', '/en/about?lang=fr')).toBeUndefined();
  });

  it('drops a visitor’s own header', async () => {
    const forged = { 'x-page-lang': 'fr' };
    expect(await pageLang('codeqlick.com', '/en/about', forged)).toBeUndefined();
    expect(await pageLang('menu.codeqlick.com', '/en/bar-alba', forged)).toBeUndefined();
  });

  it('keeps `lang` on the short link’s way to its route', async () => {
    const response = await visit('menu.codeqlick.com', '/bar-alba?lang=fr');
    expect(response.headers.get('x-middleware-rewrite')).toContain(
      '/en/menu/qr/short/bar-alba?lang=fr',
    );
  });
});

describe('proxy: which paths reach it', () => {
  // Next.js reads the matcher as a path pattern; its negative lookahead is plain regex.
  const matches = (path: string) => {
    const [source] = config.matcher;
    return new RegExp(`^${source}$`).test(path);
  };

  it('skips the API, Next internals, the draft previews and files', () => {
    for (const path of [
      '/api',
      '/api/csp-report',
      '/site-draft/key/x',
      '/_next/static/chunk.js',
      '/_vercel/insights',
      '/favicon.ico',
      '/robots.txt',
    ]) {
      expect(matches(path), path).toBe(false);
    }
  });

  it('covers a page whatever its name holds: a dot, an encoded language', () => {
    for (const path of [
      '/%65s/cloud/console/acme/site/builds/3.0',
      '/%65n/console/acme',
      '/x.y/about',
      '/es/about/x.y',
      '/es.json/',
      '/robots.txt/x',
      '/apio-bar',
    ]) {
      expect(matches(path), path).toBe(true);
    }
  });

  it('skips the folders that hold files, all of them: public/ and the file route handlers', () => {
    const publicFolders = readdirSync(fileURLToPath(new URL('../public/', import.meta.url)), {
      withFileTypes: true,
    })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(publicFolders.toSorted()).toEqual(['demos', 'email', 'og-fonts', 'presets']);
    for (const folder of [...publicFolders, 'media', 'menu-photo', 'avatar', '.well-known']) {
      expect(matches(`/${folder}/some/file.png`), folder).toBe(false);
      // `email/` holds files only, but `/email/unsubscribe` is a page that needs its language.
      if (folder !== 'email') expect(matches(`/${folder}/file`), folder).toBe(false);
    }
    expect(matches('/email/unsubscribe')).toBe(true);
    expect(matches('/email/logo.png')).toBe(false);
    // Single-segment files of the root.
    for (const file of [
      'favicon.ico',
      'favicon.svg',
      'robots.txt',
      'sitemap.xml',
      'llms.txt',
      'indexnow-key.txt',
      'manifest.webmanifest',
      'og-image.png',
    ]) {
      expect(matches(`/${file}`), file).toBe(false);
    }
  });

  it('covers every path under a language, dot or not, and still skips real files', () => {
    for (const path of [
      '/es/cloud/console/acme/site/builds/3.0',
      '/es/console/acme/site/builds/3.0',
      '/en/portal/projects/1.0',
      '/es/admin/leads/x.y',
      '/en/blog/feed.xml',
      '/es',
    ]) {
      expect(matches(path), path).toBe(true);
    }
    for (const path of [
      '/favicon.ico',
      '/robots.txt',
      '/sitemap.xml',
      '/.well-known/security.txt',
      '/media/photo.webp',
      '/menu-photo/m/x.jpg',
      '/avatar/a.png',
      '/es.json',
      '/estilo.css',
      '/llms.txt',
    ]) {
      expect(matches(path), path).toBe(false);
    }
  });

  it('gives a dotted console, portal and admin path the policy and asks for sign-in', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      for (const path of [
        '/es/console/acme/site/builds/3.0',
        '/es/portal/projects/1.0',
        '/en/admin/leads/x.y',
      ]) {
        expect(matches(path), path).toBe(true);
        const response = await visit('codeqlick.com', path);
        const login = new URL(response.headers.get('location')!);
        expect(login.pathname, path).toMatch(/^\/(en|es)\/login$/);
        expect(response.headers.get('content-security-policy'), path).toContain("'nonce-");
      }
      // The old console host answers 410 (with its own strict policy: no scripts at all).
      const cloud = await visit('cloud.codeqlick.com', '/es/console/acme/site/builds/3.0');
      expect(cloud.status).toBe(410);
      expect(cloud.headers.get('location')).toBeNull();
      expect(cloud.headers.get('content-security-policy')).toContain("default-src 'none'");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('lets pages through, slugs that only start like an excluded name too', () => {
    for (const path of [
      '/',
      '/es',
      '/es/blog',
      '/apio-bar',
      '/apiario',
      '/_nextdoor',
      '/site-drafts',
    ]) {
      expect(matches(path), path).toBe(true);
    }
  });

  it('serves the short link of a menu called apio-bar on the menu host', async () => {
    const response = await visit('menu.codeqlick.com', '/apio-bar');
    expect(response.headers.get('x-middleware-rewrite')).toContain('/en/menu/qr/short/apio-bar');
  });
});
