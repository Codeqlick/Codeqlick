import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeAccount } from './account-host';
import { routeStatus } from './status-host';
import {
  appHref,
  isOldHost,
  isPlatformPath,
  isRouteFolderPath,
  MAIN_HOST_ONLY_SECTIONS,
  menuShortLink,
  PLATFORM_SECTIONS,
  routeWebapp,
  shortAppForHost,
  SITE_SECTIONS,
  switcherApps,
  WEBAPPS,
  webappForHost,
  webappHost,
} from './webapps';

const SHARED = ['login', 'register', 'forgot-password', 'reset-password', 'auth'];

describe('web apps on subdomains', () => {
  it('finds the app of a host', () => {
    expect(webappForHost('meetings.codeqlick.com')).toBe('meetings');
    expect(webappForHost('meetings.localhost:3000')).toBe('meetings');
    expect(webappForHost('meetings.codeqlick.com')).toBe('meetings');
    // A name that is no app of ours is no app (the retired app hosts answer 410 in Nginx).
    expect(webappForHost('cruising.codeqlick.com')).toBeNull();
    expect(webappForHost('codeqlick.com')).toBeNull();
    expect(webappForHost('www.codeqlick.com')).toBeNull();
    expect(webappForHost(undefined)).toBeNull();
    expect(webappHost('meetings', 'www.codeqlick.com')).toBe('meetings.codeqlick.com');
  });

  it("serves the app's routes at its host's short addresses", () => {
    const host = 'meetings.codeqlick.com';
    expect(routeWebapp('/es', host, 'https:')).toEqual({ action: 'rewrite', to: '/es/meetings' });
    expect(routeWebapp('/en/', host, 'https:')).toEqual({ action: 'rewrite', to: '/en/meetings' });
    expect(routeWebapp('/es/rooms', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/meetings/rooms',
    });
    expect(routeWebapp('/es/abc-defg-hjk', 'meetings.codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/meetings/abc-defg-hjk',
    });
    expect(routeWebapp('/es/login', host, 'https:')).toEqual({ action: 'pass' });
    expect(routeWebapp('/es/register', host, 'https:')).toEqual({ action: 'pass' });
    expect(routeWebapp('/', host, 'https:')).toEqual({ action: 'pass' });
  });

  it('sends the old addresses with the app name to the short ones, on navigations only', () => {
    const host = 'meetings.codeqlick.com';
    expect(routeWebapp('/es/meetings', host, 'https:')).toEqual({ action: 'redirect', to: '/es' });
    expect(routeWebapp('/es/meetings/rooms', host, 'https:')).toEqual({
      action: 'redirect',
      to: '/es/rooms',
    });
    expect(routeWebapp('/es/meetings/rooms', host, 'https:', false)).toEqual({ action: 'pass' });
  });

  it("sends the site's other pages back to the main host", () => {
    expect(routeWebapp('/es/blog/post', 'meetings.codeqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://codeqlick.com/es/blog/post',
    });
    expect(routeWebapp('/es/portal', 'meetings.localhost:3000', 'http:')).toEqual({
      action: 'redirect',
      to: 'http://localhost:3000/es/portal',
    });
    expect(routeWebapp('/es/meetings', 'citas.codeqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://codeqlick.com/es/meetings',
    });
  });

  it("sends the app's pages on the main host to its subdomain, without the app name", () => {
    expect(routeWebapp('/es/meetings/rooms', 'codeqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://meetings.codeqlick.com/es/rooms',
    });
    expect(routeWebapp('/en/meetings', 'localhost:3000', 'http:')).toEqual({
      action: 'redirect',
      to: 'http://meetings.localhost:3000/en',
    });
    expect(routeWebapp('/es/blog', 'codeqlick.com', 'https:')).toEqual({ action: 'pass' });
  });

  it('writes links inside an app as its short addresses', () => {
    expect(appHref('meetings', '/meetings')).toBe('/');
    expect(appHref('meetings', '/meetings/rooms')).toBe('/rooms');
    expect(appHref('citas', '/citas?scope=past')).toBe('/?scope=past');
    expect(appHref('citas', '/login?next=/citas')).toBe('/login?next=/citas');
    expect(appHref('citas', '/citasx')).toBe('/citasx');
  });

  it("lists every section of the main site, so an app's host never takes it for its own", () => {
    const root = fileURLToPath(new URL('../app/[locale]/', import.meta.url));
    const folders = [
      ...readdirSync(root, { withFileTypes: true }),
      ...readdirSync(join(root, '(site)'), { withFileTypes: true }),
    ]
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('('))
      .map((entry) => entry.name)
      .filter((name) => !WEBAPPS.some((app) => app === name) && !SHARED.includes(name));
    expect(folders.toSorted()).toEqual([...SITE_SECTIONS, ...MAIN_HOST_ONLY_SECTIONS].toSorted());
  });

  it('serves app pages asked for by IP address (Next.js calling itself)', () => {
    expect(routeWebapp('/es/meetings/rooms', '127.0.0.1:3000', 'http:')).toEqual({
      action: 'pass',
    });
    expect(routeWebapp('/es/meetings/rooms', '[::1]:3000', 'http:')).toEqual({ action: 'pass' });
  });
});

describe('the apps menu', () => {
  it("lists Codeqlick's other apps", () => {
    expect(switcherApps('meetings')).toEqual([{ app: 'citas' }, { app: 'cloud' }, { app: 'menu' }]);
    expect(switcherApps('cloud')).toEqual([{ app: 'meetings' }, { app: 'citas' }, { app: 'menu' }]);
    expect(switcherApps('menu').map((item) => item.app)).toEqual(['meetings', 'citas', 'cloud']);
  });
});

describe('Menu short link (architecture 4.20)', () => {
  const host = 'menu.codeqlick.com';

  it('reads a locale-less slug as the short link of a menu', () => {
    expect(menuShortLink('/mi-bar')).toBe('mi-bar');
    expect(menuShortLink('/mi-bar/')).toBe('mi-bar');
    expect(menuShortLink('/bar2-centro')).toBe('bar2-centro');
  });

  it('leaves everything else alone: locales, shared pages, app names, the routes of Menu', () => {
    for (const path of ['/en', '/es', '/login', '/register', '/blog', '/menu', '/citas']) {
      expect(menuShortLink(path), path).toBeNull();
    }
    for (const path of [
      '/editar',
      '/cartel',
      '/reportar',
      '/disponibilidad',
      '/qr',
      '/nueva',
      '/plan',
    ]) {
      expect(menuShortLink(path), path).toBeNull();
    }
    // Longer paths, dashes at the ends, capitals and short names are no slugs.
    for (const path of ['/mi-bar/extra', '/-bar', '/Mi-Bar', '/ab', '/']) {
      expect(menuShortLink(path), path).toBeNull();
    }
  });

  it('rewrites the short link to the redirect route, on the menu host only', () => {
    expect(routeWebapp('/mi-bar', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/en/menu/qr/short/mi-bar',
    });
    expect(routeWebapp('/mi-bar', 'meetings.codeqlick.com', 'https:')).toEqual({ action: 'pass' });
    expect(routeWebapp('/mi-bar', 'codeqlick.com', 'https:')).toEqual({ action: 'pass' });
  });

  it('serves the public page and its routes at the short addresses', () => {
    expect(routeWebapp('/es/mi-bar', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/menu/mi-bar',
    });
    expect(routeWebapp('/es/editar/nueva', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/menu/editar/nueva',
    });
    expect(routeWebapp('/es/menu/editar/x', host, 'https:')).toEqual({
      action: 'redirect',
      to: '/es/editar/x',
    });
  });

  it('serves the plan page at /plan, never as a menu’s short link (3e)', () => {
    expect(routeWebapp('/es/plan', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/menu/plan',
    });
    expect(routeWebapp('/plan', host, 'https:')).toEqual({ action: 'pass' });
    expect(routeWebapp('/es/menu/plan', 'codeqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://menu.codeqlick.com/es/plan',
    });
  });
});

describe('a page called pricing (architecture 6.3.1)', () => {
  it('is the website’s on the main host only', () => {
    expect(SITE_SECTIONS).not.toContain('pricing');
    expect(routeWebapp('/es/pricing', 'codeqlick.com', 'https:')).toEqual({ action: 'pass' });
  });

  it('is still a menu’s and a Citas page’s own on their hosts', () => {
    expect(routeWebapp('/es/pricing', 'menu.codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/menu/pricing',
    });
    expect(routeWebapp('/es/pricing', 'citas.codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/citas/pricing',
    });
    // The menu's short link, the one a printed QR carries.
    expect(menuShortLink('/pricing')).toBe('pricing');
    expect(routeWebapp('/pricing', 'menu.codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/en/menu/qr/short/pricing',
    });
  });

  it('is an unknown path on the account and status hosts, like today', () => {
    expect(routeAccount('/es/pricing', 'account.codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/account/pricing',
    });
    expect(routeStatus('/es/pricing', 'status.codeqlick.com', 'https:')).toEqual({
      action: 'notfound',
    });
  });
});

describe('the platform on the main host (architecture 6.3.1)', () => {
  /** Every address of the section's table, with its rest after the locale. */
  const ADDRESSES = [
    '/console',
    '/console/acme',
    '/console/acme/site',
    '/console/tokens',
    '/docs',
    '/report',
    '/terms-of-use',
    '/status/acme',
    '/status-updates/confirm',
    '/status-updates/unsubscribe',
    '/analytics/some-token',
    '/cli',
    '/invite',
    '/github/setup',
  ];
  const LOCALES = ['en', 'es'];
  const HOSTS = [
    ['localhost:3000', 'http:'],
    ['codeqlick.com', 'https:'],
    ['www.codeqlick.com', 'https:'],
    ['127.0.0.1:3000', 'http:'],
    ['[::1]:3000', 'http:'],
  ] as const;

  it('serves every address as the route of the platform, in both languages, on every main host', () => {
    for (const [host, protocol] of HOSTS) {
      for (const locale of LOCALES) {
        for (const address of ADDRESSES) {
          expect(routeWebapp(`/${locale}${address}`, host, protocol), `${host}${address}`).toEqual({
            action: 'rewrite',
            to: `/${locale}/cloud${address}`,
          });
        }
      }
    }
  });

  it('keeps the query to the proxy, which clones the URL: only the path is decided here', () => {
    expect(routeWebapp('/es/console/acme/site', 'codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/cloud/console/acme/site',
    });
    expect(routeWebapp('/es/console/', 'codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/cloud/console/',
    });
  });

  it('leaves the paths without a locale to next-intl, which adds it first', () => {
    for (const path of ['/cli', '/invite', '/github/setup', '/console']) {
      expect(routeWebapp(path, 'codeqlick.com', 'https:'), path).toEqual({ action: 'pass' });
    }
  });

  it('is exactly the folders of the platform, and none of them is a section of the site', () => {
    const root = fileURLToPath(new URL('../app/[locale]/cloud/', import.meta.url));
    // The two route groups, `(console)` and `(public)`, are not part of an address: the sections
    // are the folders inside them, and nothing else sits beside the groups.
    const entries = readdirSync(root, { withFileTypes: true }).filter((entry) =>
      entry.isDirectory(),
    );
    expect(entries.map((entry) => entry.name).toSorted()).toEqual(['(console)', '(public)']);
    const folders = entries.flatMap((group) =>
      readdirSync(join(root, group.name), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
    );
    expect(folders.toSorted()).toEqual([...PLATFORM_SECTIONS].toSorted());
    for (const section of PLATFORM_SECTIONS) {
      expect(SITE_SECTIONS, section).not.toContain(section);
      expect(
        WEBAPPS.some((app) => app === section),
        section,
      ).toBe(false);
    }
  });

  it('leaves the website’s own pages alone, and a team called like one is the console’s', () => {
    expect(routeWebapp('/es/blog', 'codeqlick.com', 'https:')).toEqual({ action: 'pass' });
    expect(routeWebapp('/es/pricing', 'codeqlick.com', 'https:')).toEqual({ action: 'pass' });
    expect(routeWebapp('/es/console/blog', 'codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/cloud/console/blog',
    });
    expect(routeWebapp('/es/console/blog/services', 'codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/cloud/console/blog/services',
    });
    expect(routeWebapp('/es/blog/console', 'codeqlick.com', 'https:')).toEqual({ action: 'pass' });
  });

  it('answers 404 for the route folder, on every host (owner’s decision of 2026-12-29)', () => {
    // It used to go to the short address; now nothing serves or redirects it.
    for (const host of [
      'codeqlick.com',
      'meetings.codeqlick.com',
      'citas.codeqlick.com',
      'menu.codeqlick.com',
      '127.0.0.1:3000',
      'localhost:3000',
    ]) {
      for (const path of ['/es/cloud', '/es/cloud/console/acme', '/en/cloud/terms-of-use']) {
        expect(routeWebapp(path, host, 'https:'), `${host}${path}`).toEqual({ action: 'notfound' });
        expect(routeWebapp(path, host, 'https:', false), `${host}${path}`).toEqual({
          action: 'notfound',
        });
      }
    }
    for (const path of ['/es/cloud', '/en/cloud/console/acme', '/es/cloud/docs?x=1']) {
      expect(routeAccount(path, 'account.codeqlick.com', 'https:')).toEqual({ action: 'notfound' });
      expect(routeStatus(path, 'status.codeqlick.com', 'https:')).toEqual({ action: 'notfound' });
    }
    // The short addresses are the only ones, still rewritten to the folder on the main host.
    expect(routeWebapp('/es/console/acme', 'codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/cloud/console/acme',
    });
  });

  it('knows the old host and the route folder’s paths', () => {
    for (const host of ['cloud.codeqlick.com', 'Cloud.codeqlick.com:443', 'cloud.localhost:3000']) {
      expect(isOldHost(host), host).toBe(true);
    }
    for (const host of [
      'codeqlick.com',
      'cloudflare.codeqlick.com',
      'cloud',
      '127.0.0.1:3000',
      null,
      undefined,
    ]) {
      expect(isOldHost(host), String(host)).toBe(false);
    }
    for (const path of ['/cloud', '/cloud/console', '/cloud?x=1', '/es/cloud', '/en/cloud/x']) {
      expect(isRouteFolderPath(path), path).toBe(true);
    }
    for (const path of ['/es/console', '/es/cloudy', '/cloudy', '/es/blog/cloud', '/', '/es']) {
      expect(isRouteFolderPath(path), path).toBe(false);
    }
  });

  it('leaves a menu and a Citas page called like a platform address to their apps', () => {
    for (const name of ['status', 'docs', 'report', 'cli', 'invite', 'console']) {
      expect(routeWebapp(`/es/${name}`, 'menu.codeqlick.com', 'https:'), name).toEqual({
        action: 'rewrite',
        to: `/es/menu/${name}`,
      });
      expect(routeWebapp(`/es/${name}`, 'citas.codeqlick.com', 'https:'), name).toEqual({
        action: 'rewrite',
        to: `/es/citas/${name}`,
      });
      expect(routeWebapp(`/en/${name}`, 'meetings.codeqlick.com', 'https:'), name).toEqual({
        action: 'rewrite',
        to: `/en/meetings/${name}`,
      });
    }
    expect(routeWebapp('/es/status/hoy', 'menu.codeqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/menu/status/hoy',
    });
  });

  it('leaves the account host and the status host as they were', () => {
    for (const address of ['/docs', '/status/acme', '/console', '/report']) {
      // The account host has no such pages: its own 404, as before.
      expect(routeAccount(`/es${address}`, 'account.codeqlick.com', 'https:')).toEqual({
        action: 'rewrite',
        to: `/es/account${address}`,
      });
      // The status host answers anything but its page with the 404.
      expect(routeStatus(`/es${address}`, 'status.codeqlick.com', 'https:')).toEqual({
        action: 'notfound',
      });
    }
  });

  it('writes the console’s links as short addresses on the main host and on the cloud host', () => {
    expect(shortAppForHost('codeqlick.com')).toBe('cloud');
    expect(shortAppForHost('www.codeqlick.com')).toBe('cloud');
    expect(shortAppForHost('localhost:3000')).toBe('cloud');
    expect(shortAppForHost('127.0.0.1:3000')).toBe('cloud');
    expect(shortAppForHost('cloud.codeqlick.com')).toBe('cloud');
    expect(shortAppForHost('menu.codeqlick.com')).toBe('menu');
    expect(shortAppForHost('account.codeqlick.com')).toBeNull();
    expect(shortAppForHost('status.codeqlick.com')).toBeNull();
    expect(shortAppForHost(null)).toBe('cloud');
    expect(appHref('cloud', '/cloud/console/acme/site?tab=git')).toBe('/console/acme/site?tab=git');
    expect(appHref('cloud', '/cloud/terms-of-use#plan-pro')).toBe('/terms-of-use#plan-pro');
    expect(appHref('cloud', '/cloud')).toBe('/');
    expect(appHref('cloud', '/blog')).toBe('/blog');
  });

  it('knows the platform’s paths, and not the route folder’s', () => {
    expect(isPlatformPath('/es/console')).toBe(true);
    expect(isPlatformPath('/en/cloud/console/acme')).toBe(false);
    expect(isPlatformPath('/en/status/acme')).toBe(true);
    expect(isPlatformPath('/en/pricing')).toBe(false);
    expect(isPlatformPath('/en')).toBe(false);
    expect(isPlatformPath('/cli')).toBe(false);
    // With its query or fragment, as a way back is written.
    expect(isPlatformPath('/es/invite?token=x')).toBe(true);
    expect(isPlatformPath('/es/console?x=1')).toBe(true);
    expect(isPlatformPath('/es/console#top')).toBe(true);
    expect(isPlatformPath('/es/portal?next=/es/console')).toBe(false);
  });
});
