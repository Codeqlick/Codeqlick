import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import proxy from './proxy';
import { OLD_HOST_STYLE, OLD_HOST_STYLE_HASH } from './lib/old-host';

/**
 * The switch of the console to codeqlick.com (architecture 6.3.1, "Checks of the switch"): the old
 * host, cloud.codeqlick.com, serves nothing and redirects nothing (owner's decision of 2026-12-29):
 * every request gets `410`, and `/{locale}/cloud/…` is a 404 on every host.
 */

const OLD = 'cloud.codeqlick.com';
const MAIN = 'codeqlick.com';

type Init = { method?: string; dest?: string | null; headers?: Record<string, string> };

function request(
  host: string,
  path: string,
  { method = 'GET', dest = 'document', headers }: Init = {},
) {
  return proxy(
    new NextRequest(`http://${host}${path}`, {
      method,
      headers: {
        host,
        'accept-language': 'en',
        ...(dest ? { 'sec-fetch-dest': dest } : {}),
        ...headers,
      },
    }),
  );
}

function token() {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
}

/** The pages the platform has: with the query a real link carries. */
const OLD_ADDRESSES = [
  '/console',
  '/console/acme',
  '/console/acme/site?tab=git&x=1',
  '/console/b-1/plan?billing=done',
  '/docs',
  '/docs/cli',
  '/report',
  '/terms-of-use',
  '/status/acme',
  '/status-updates/confirm?token=abc',
  '/status-updates/unsubscribe?token=abc',
  '/analytics/tok',
  '/cli?code=ABCD-1234',
  '/invite?token=abc',
  '/github/setup?installation_id=1&setup_action=install&code=abc&state=xyz',
];

describe('the old console host answers 410', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('answers every address, in both languages, with 410 and no Location', async () => {
    for (const locale of ['en', 'es']) {
      for (const address of OLD_ADDRESSES) {
        const response = await request(OLD, `/${locale}${address}`);
        expect(response.status, address).toBe(410);
        expect(response.headers.get('location'), address).toBeNull();
        expect(response.headers.get('x-middleware-rewrite'), address).toBeNull();
        const body = await response.text();
        expect(body, address).toContain(`<html lang="${locale}">`);
        // A page, not a refresh: no meta refresh, no script, a plain link to the home page.
        expect(body).not.toMatch(/http-equiv|<script/i);
        expect(body).toContain(`<a href="http://${MAIN}/${locale}">`);
      }
    }
  });

  it('answers every method, a Server Action and an image too', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const response = await request(OLD, '/es/console/acme', { method });
      expect(response.status, method).toBe(410);
    }
    const action = await request(OLD, '/es/console/acme', {
      method: 'POST',
      headers: { 'next-action': 'abc123' },
    });
    expect(action.status).toBe(410);
    expect((await request(OLD, '/es/console/acme', { dest: 'image' })).status).toBe(410);
    const prefetch = await request(OLD, '/es/console', {
      headers: { 'next-router-prefetch': '1' },
    });
    expect(prefetch.status).toBe(410);
    expect(prefetch.headers.get('location')).toBeNull();
    const head = await request(OLD, '/es/console', { method: 'HEAD' });
    expect(head.status).toBe(410);
    expect(await head.text()).toBe('');
  });

  it('answers the paths with no language, the callbacks and the folder’s paths the same way', async () => {
    for (const path of [
      '/',
      '/console/acme?tab=git',
      '/es/auth/callback?code=abc&state=xyz',
      '/es/cloud/console/acme',
      '/cloud/console',
      '/es/login',
      '/robots.txt',
      '/sitemap.xml',
      '/favicon.ico',
      '/api/anything',
      '/_next/static/chunk.js',
    ]) {
      const response = await request(OLD, path);
      expect(response.status, path).toBe(410);
      expect(response.headers.get('location'), path).toBeNull();
    }
  });

  it('speaks the path’s language, else Accept-Language, else English', async () => {
    const lang = async (path: string, accept?: string) =>
      /<html lang="(\w+)">/.exec(
        await (await request(OLD, path, { headers: { 'accept-language': accept ?? '' } })).text(),
      )?.[1];
    expect(await lang('/es/console', 'en')).toBe('es');
    expect(await lang('/en/console', 'es')).toBe('en');
    expect(await lang('/console', 'es-ES,es;q=0.9,en;q=0.8')).toBe('es');
    expect(await lang('/console', 'fr-FR,en;q=0.8')).toBe('en');
    expect(await lang('/console', 'fr-FR')).toBe('en');
    expect(await lang('/console', '')).toBe('en');
  });

  it('is a page that no search engine keeps and no script can run on', async () => {
    const response = await request(OLD, '/es/console');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const policy = response.headers.get('content-security-policy')!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain('script-src');
    expect(policy).toContain(`style-src '${OLD_HOST_STYLE_HASH}'`);
    expect(await response.text()).toContain('name="robots" content="noindex"');
  });

  it('has a policy hash that matches the page’s style', async () => {
    const { createHash } = await import('node:crypto');
    const hash = `sha256-${createHash('sha256').update(OLD_HOST_STYLE).digest('base64')}`;
    expect(OLD_HOST_STYLE_HASH).toBe(hash);
  });

  it('clears the host’s session and single sign-on cookies, whatever the request', async () => {
    const cookie = `cq_at=${token()}; cq_rt=rt; cq_sso_abcdefghijklmnop=x; other=1`;
    for (const init of [
      {},
      { method: 'POST' },
      { dest: 'image' },
      { headers: { 'next-router-prefetch': '1' } },
    ]) {
      const response = await request(OLD, '/es/console', {
        ...init,
        headers: { ...('headers' in init ? init.headers : {}), cookie },
      });
      const cleared = response.headers.get('set-cookie') ?? '';
      expect(cleared).toMatch(/cq_at=;/);
      expect(cleared).toMatch(/cq_rt=;/);
      expect(cleared).toMatch(/cq_sso_abcdefghijklmnop=;/);
      expect(cleared).not.toContain('other=');
    }
  });

  it('links to the main host, also behind a proxy and for a www host', async () => {
    const response = await request(OLD, '/es/console', {
      headers: { 'x-forwarded-host': 'cloud.codeqlick.com', 'x-forwarded-proto': 'https' },
    });
    expect(await response.text()).toContain('<a href="https://codeqlick.com/es">');
  });

  it('does not take other hosts for the old one', async () => {
    for (const host of ['cloudflare.codeqlick.com', 'codeqlick.com', 'localhost:3000']) {
      const response = await request(host, '/es/console');
      expect(response.status, host).not.toBe(410);
    }
  });

  it('lets the matcher reach the files the first pattern skips, on this host only', async () => {
    const { config } = await import('./proxy');
    const [first, second] = config.matcher as [
      string,
      { source: string; has: { value: string }[] },
    ];
    const re = new RegExp(`^${first}$`);
    expect(re.test('/robots.txt')).toBe(false);
    expect(second.source).toBe('/:path*');
    const host = new RegExp(`^${second.has[0]!.value}$`);
    expect(host.test('cloud.codeqlick.com')).toBe(true);
    expect(host.test('codeqlick.com')).toBe(false);
    expect(host.test('meetings.codeqlick.com')).toBe(false);
  });
});

describe('the console’s route folder is a 404 on every host, never a redirect', () => {
  const HOSTS = [
    MAIN,
    'www.codeqlick.com',
    'account.codeqlick.com',
    'status.codeqlick.com',
    'meetings.codeqlick.com',
    'citas.codeqlick.com',
    'menu.codeqlick.com',
    'localhost:3000',
    '127.0.0.1:3000',
  ];

  it('answers the not-found page for /{locale}/cloud/… and /cloud/…, whatever the method', async () => {
    const cookie = `cq_at=${token()}`;
    for (const host of HOSTS) {
      for (const address of ['', ...OLD_ADDRESSES]) {
        for (const path of [`/es/cloud${address}`, `/en/cloud${address}`, `/cloud${address}`]) {
          for (const init of [{}, { method: 'POST' }, { dest: 'image' }, { dest: null }]) {
            const response = await request(host, path, { ...init, headers: { cookie } });
            const where = `${host}${path} ${JSON.stringify(init)}`;
            expect(response.headers.get('location'), where).toBeNull();
            expect(new URL(response.headers.get('x-middleware-rewrite')!).pathname, where).toMatch(
              /^\/(en|es)\/status-not-found$/,
            );
          }
        }
      }
    }
  });

  it('keeps the short addresses working on the main host, rewritten to the folder', async () => {
    const cookie = `cq_at=${token()}`;
    for (const locale of ['en', 'es']) {
      for (const address of OLD_ADDRESSES) {
        const response = await request(MAIN, `/${locale}${address}`, { headers: { cookie } });
        expect(response.headers.get('location'), address).toBeNull();
        expect(new URL(response.headers.get('x-middleware-rewrite')!).pathname, address).toBe(
          `/${locale}/cloud${address.split('?')[0]}`,
        );
      }
    }
  });
});

describe('the other hosts stay as they were', () => {
  it('leaves the account, status and apps hosts alone', async () => {
    const account = await request('account.codeqlick.com', '/es/login');
    expect(account.status).toBe(200);
    const status = await request('status.codeqlick.com', '/es');
    expect(status.headers.get('location')).toBeNull();
    const meetings = await request('meetings.codeqlick.com', '/es/rooms');
    expect(new URL(meetings.headers.get('x-middleware-rewrite')!).pathname).toBe(
      '/es/meetings/rooms',
    );
    // A bare IP or localhost has no old host to answer 410 for.
    const local = await request('localhost:3000', '/es/console', {
      headers: { cookie: `cq_at=${token()}` },
    });
    expect(local.headers.get('location')).toBeNull();
  });

  it('serves a team called like a page of the website, a menu and a Citas page called status', async () => {
    const cookie = `cq_at=${token()}`;
    for (const team of ['blog', 'pricing', 'about', 'status', 'docs']) {
      const response = await request(MAIN, `/es/console/${team}`, { headers: { cookie } });
      expect(new URL(response.headers.get('x-middleware-rewrite')!).pathname).toBe(
        `/es/cloud/console/${team}`,
      );
    }
    const menu = await request('menu.codeqlick.com', '/es/status');
    expect(new URL(menu.headers.get('x-middleware-rewrite')!).pathname).toBe('/es/menu/status');
    const citas = await request('citas.codeqlick.com', '/es/status');
    expect(new URL(citas.headers.get('x-middleware-rewrite')!).pathname).toBe('/es/citas/status');
  });
});
