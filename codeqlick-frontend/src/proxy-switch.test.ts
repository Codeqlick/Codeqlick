import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import proxy from './proxy';
import { OLD_HOST_REDIRECT_STATUS } from './lib/webapps';

/**
 * The switch of the console to codeqlick.com (architecture 6.3.1, "Checks of the switch"): the old
 * host, cloud.codeqlick.com, only redirects.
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

describe('the old console host redirects', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('sends every address to the same path and query on the main host, in both languages', async () => {
    for (const locale of ['en', 'es']) {
      for (const address of OLD_ADDRESSES) {
        const response = await request(OLD, `/${locale}${address}`);
        expect(response.status, address).toBe(OLD_HOST_REDIRECT_STATUS);
        expect(response.headers.get('location'), address).toBe(
          `http://${MAIN}/${locale}${address}`,
        );
      }
    }
  });

  it('keeps the status code in one constant, temporary for now', () => {
    expect(OLD_HOST_REDIRECT_STATUS).toBe(307);
  });

  it('sends /{locale} to /{locale}, and an address without a language to the same one', async () => {
    expect((await request(OLD, '/es')).headers.get('location')).toBe(`http://${MAIN}/es`);
    expect((await request(OLD, '/')).headers.get('location')).toBe(`http://${MAIN}/`);
    expect((await request(OLD, '/console/acme?tab=git')).headers.get('location')).toBe(
      `http://${MAIN}/console/acme?tab=git`,
    );
    expect((await request(OLD, '/github/setup?code=abc&state=x')).headers.get('location')).toBe(
      `http://${MAIN}/github/setup?code=abc&state=x`,
    );
  });

  it('redirects a HEAD request like a GET one', async () => {
    const response = await request(OLD, '/es/console/acme?x=1', { method: 'HEAD' });
    expect(response.status).toBe(OLD_HOST_REDIRECT_STATUS);
    expect(response.headers.get('location')).toBe(`http://${MAIN}/es/console/acme?x=1`);
  });

  it('leaves what is not a navigation to be served: a form, a Server Action, an image', async () => {
    const cookie = `cq_at=${token()}`;
    const post = await request(OLD, '/es/console/acme', { method: 'POST', headers: { cookie } });
    expect(post.headers.get('location')).toBeNull();
    expect(new URL(post.headers.get('x-middleware-rewrite')!).pathname).toBe(
      '/es/cloud/console/acme',
    );
    const action = await request(OLD, '/es/console/acme', {
      method: 'POST',
      headers: { cookie, 'next-action': 'abc123' },
    });
    expect(action.headers.get('location')).toBeNull();
    const image = await request(OLD, '/es/console/acme', { dest: 'image', headers: { cookie } });
    expect(image.headers.get('location')).toBeNull();
  });

  it('clears the old host’s session cookies on a page being opened, and only then', async () => {
    const cookie = `cq_at=${token()}; cq_rt=rt; cq_sso_abcdefghijklmnop=x`;
    const page = await request(OLD, '/es/console', { headers: { cookie } });
    const cleared = page.headers.get('set-cookie') ?? '';
    expect(cleared).toMatch(/cq_at=;/);
    expect(cleared).toMatch(/cq_rt=;/);
    // A flow started before the switch, in another tab, must still finish: its cookie stays.
    expect(cleared).not.toContain('cq_sso_');
    // A prefetch, a frame and a Server Action of a tab still open keep their session.
    const prefetch = await request(OLD, '/es/console', {
      headers: { cookie, rsc: '1', 'next-router-prefetch': '1' },
    });
    expect(prefetch.headers.get('set-cookie') ?? '').not.toMatch(/cq_at=;/);
    // A prefetch gets nothing to follow (a cross-origin redirect would make the router retry).
    expect(prefetch.status).toBe(204);
    expect(prefetch.headers.get('location')).toBeNull();
    expect(prefetch.headers.get('cache-control')).toBe('no-store');
    // The browser's own prefetch redirects (a click may use it) and clears nothing.
    const speculative = await request(OLD, '/es/console', {
      headers: { cookie, 'sec-purpose': 'prefetch' },
    });
    expect(speculative.status).toBe(307);
    expect(speculative.headers.get('set-cookie') ?? '').not.toMatch(/cq_at=;/);
    const frame = await request(OLD, '/es/console', { dest: 'iframe', headers: { cookie } });
    expect(frame.headers.get('set-cookie') ?? '').not.toMatch(/cq_at=;/);
    const post = await request(OLD, '/es/console', { method: 'POST', headers: { cookie } });
    expect(post.headers.get('set-cookie') ?? '').not.toMatch(/cq_at=;/);
  });

  it('lets a single sign-on flow that started there finish at its callback', async () => {
    const response = await request(OLD, '/es/auth/callback?code=abc&state=xyz');
    expect(response.headers.get('location')).toBeNull();
  });

  it('serves the host’s files as they were: robots.txt and the sitemap are not redirected', async () => {
    // The matcher skips them (they have a dot): the proxy never sees them.
    const { config } = await import('./proxy');
    const re = new RegExp(`^${config.matcher[0]!}$`);
    expect(re.test('/robots.txt')).toBe(false);
    expect(re.test('/sitemap.xml')).toBe(false);
  });
});

describe('the old /{locale}/cloud/… addresses, on any host, in one hop', () => {
  it('go to the short ones, never through the old host', async () => {
    for (const [from, to] of [
      ['/es/cloud/console/acme?tab=git', '/es/console/acme?tab=git'],
      ['/en/cloud/docs', '/en/docs'],
      ['/en/cloud/terms-of-use', '/en/terms-of-use'],
      ['/es/cloud/invite?token=abc', '/es/invite?token=abc'],
      ['/es/cloud', '/es'],
    ] as const) {
      const main = await request(MAIN, from);
      expect(main.status, from).toBe(OLD_HOST_REDIRECT_STATUS);
      expect(main.headers.get('location'), from).toBe(`http://${MAIN}${to}`);
      const old = await request(OLD, from);
      expect(old.headers.get('location'), from).toBe(`http://${MAIN}${to}`);
    }
  });

  it('end where they are served: the target is never a redirect itself', async () => {
    const cookie = `cq_at=${token()}`;
    for (const host of [MAIN, OLD]) {
      for (const address of OLD_ADDRESSES) {
        for (const path of [`/es/cloud${address}`, `/es${address}`]) {
          const first = await request(host, path, { headers: { cookie } });
          const next = new URL(first.headers.get('location') ?? `http://${host}${path}`);
          expect(next.host, path).toBe(MAIN);
          const second = await request(next.host, `${next.pathname}${next.search}`, {
            headers: { cookie },
          });
          expect(second.headers.get('location'), `${host}${path}`).toBeNull();
          expect(second.headers.get('x-middleware-rewrite'), `${host}${path}`).not.toBeNull();
        }
      }
    }
  });
});

describe('the old /{locale}/cloud/… addresses are redirected only for navigations', () => {
  it('serves a form or an image sent to one, as the old host does', async () => {
    const cookie = `cq_at=${token()}`;
    for (const init of [
      { method: 'POST', headers: { cookie } },
      { dest: 'image', headers: { cookie } },
    ]) {
      const response = await request(MAIN, '/es/cloud/console/acme', init);
      expect(response.headers.get('location')).toBeNull();
      expect(response.status).toBe(200);
    }
    const navigation = await request(MAIN, '/es/cloud/console/acme');
    expect(navigation.headers.get('location')).toBe(`http://${MAIN}/es/console/acme`);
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
    // A bare IP or localhost has no old host to redirect from.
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
