/**
 * Codeqlick's own web apps, each on its subdomain (meetings.codeqlick.com, …) and served by this
 * same Next.js app under /{locale}/<app> (architecture 6.3). On its host an app's addresses don't
 * repeat its name: meetings.codeqlick.com/es/room is the route /es/meetings/room. Pure
 * functions: the proxy and the links use them, so no `server-only` and no env module here.
 *
 * Adding an app: its name here and in the API's WEBAPPS, and its pages under `app/[locale]/<name>/`.
 * The release publishes <name>.codeqlick.com (DNS, Nginx, certificate) by itself.
 */
import { routing } from '@/i18n/routing';
import { localeOf } from './locales';

export const WEBAPPS = ['meetings', 'citas', 'cloud', 'menu'] as const;
export type Webapp = (typeof WEBAPPS)[number];

/** The apps the "Apps" menu lists inside `current`: every other app. */
export function switcherApps(current: Webapp): { app: Webapp }[] {
  return WEBAPPS.filter((app) => app !== current).map((app) => ({ app }));
}

/**
 * Pages of the main site a web app's host also serves: single sign-on's callback (`auth`,
 * decision 108) and, while single sign-on is off (staging), signing in and creating the account.
 */
export const SHARED_PAGES = ['login', 'register', 'forgot-password', 'reset-password', 'auth'];

/**
 * The main site's other sections (`app/[locale]/…`): on an app's host they go to the main host
 * instead of being read as the app's addresses. Kept in sync with the folders by a test; the
 * API's Citas reserves them as page links.
 */
export const SITE_SECTIONS = [
  'about',
  'account',
  'admin',
  'apps',
  'basic-website',
  'blog',
  'book',
  'calculator',
  'confirm-email',
  'contact',
  'email',
  'legal',
  'newsletter',
  'portal',
  'privacy',
  'security',
  'security-check',
  'services',
  'status-site',
  'terms',
  'website-check',
  'work',
];

/**
 * Pages that exist only on the main host (`app/[locale]/(site)`), and that no other host reads as
 * its own or sends away: an app's host keeps serving a menu or a Citas page called `pricing`, and
 * the account and status hosts treat the path like any unknown one. Kept in sync with the
 * folders by a test, together with SITE_SECTIONS.
 */
export const MAIN_HOST_ONLY_SECTIONS = ['pricing'];

/**
 * The platform's own sections (architecture 6.3.1): on the main host, `/{locale}/console/…`,
 * `/docs`, `/report`… are the routes `/{locale}/cloud/…` (the folder keeps its name; the proxy
 * rewrites). A list of its own and not part of SITE_SECTIONS: that one takes addresses away from
 * the apps' hosts, where a menu or a Citas page may be called `status` or `docs`. Kept in sync
 * with the folders of `app/[locale]/cloud` by a test.
 */
export const PLATFORM_SECTIONS = [
  'analytics',
  'cli',
  'console',
  'docs',
  'github',
  'invite',
  'report',
  'status',
  'status-updates',
  'terms-of-use',
];

/**
 * Whether a path is one of the platform's pages, in either form (`/es/console`, `/es/cloud/…`).
 * The path may carry its query or fragment (`/es/invite?token=x`): they are cut first.
 */
export function isPlatformPath(pathname: string): boolean {
  const section = localeOf(pathname.split(/[?#]/, 1)[0]!)?.section;
  return section !== undefined && (section === 'cloud' || PLATFORM_SECTIONS.includes(section));
}

/** Menu's own routes (architecture 4.20): never read as a menu's short link. */
const MENU_ROUTES = [
  'editar',
  'edit',
  'nueva',
  'new',
  'cartel',
  'poster',
  'reportar',
  'report',
  'qr',
  'disponibilidad',
  'plan',
];

/**
 * The slug of a menu's short link on the menu host (`/mi-bar`, what the printed QR carries), or
 * null when the path is anything else: a locale, a shared page, a site section, another app or
 * one of Menu's own routes. The web answers it with a redirect to the menu's language.
 */
export function menuShortLink(pathname: string): string | null {
  const match = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/.exec(pathname);
  const slug = match?.[1];
  if (!slug || slug.length < 3) return null;
  const taken = [
    ...routing.locales,
    ...SHARED_PAGES,
    ...SITE_SECTIONS,
    ...WEBAPPS,
    ...MENU_ROUTES,
  ] as string[];
  return taken.includes(slug) ? null : slug;
}

/** The web app whose subdomain `host` is (`meetings.codeqlick.com:443` → meetings), or null. */
export function webappForHost(host: string | null | undefined): Webapp | null {
  if (!host) return null;
  const first = host.split(':')[0]?.split('.')[0]?.toLowerCase();
  return WEBAPPS.find((app) => app === first) ?? null;
}

/** The host of a web app next to the main site's host: codeqlick.com → meetings.codeqlick.com. */
export function webappHost(app: Webapp, mainHost: string): string {
  return `${app}.${mainHost.replace(/^www\./, '')}`;
}

/**
 * The app whose short addresses a host's links use: the app of an app's host, `cloud` on the main
 * host and on an IP address (the platform's sections are the main host's, section 6.3.1), none on
 * the account host and the status host, which have routes of their own.
 */
export function shortAppForHost(host: string | null | undefined): Webapp | null {
  const app = webappForHost(host);
  if (app) return app;
  const first = host?.split(':')[0]?.split('.')[0]?.toLowerCase();
  return first === 'account' || first === 'status' ? null : 'cloud';
}

/** `127.0.0.1:3000`, `[::1]:3000`: hosts that can't have a subdomain. */
function isIpHost(host: string): boolean {
  const name = host.startsWith('[') ? host : (host.split(':')[0] ?? '');
  return name.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(name);
}

export type WebappRoute =
  /** Leave it to the normal routing. */
  | { action: 'pass' }
  /** Serve this route (a path) while the browser keeps its address. */
  | { action: 'rewrite'; to: string }
  /**
   * Send the browser elsewhere: a path on this host, or a full URL. `old` marks the redirects of
   * the console's move to codeqlick.com (architecture 6.3.1), which answer with
   * `OLD_HOST_REDIRECT_STATUS`.
   */
  | { action: 'redirect'; to: string; old?: true };

/**
 * The status of the old host's redirects and of the old `/{locale}/cloud/…` addresses: `307` for
 * the first two weeks after the switch, so browsers don't remember it if we have to go back, then
 * `308` (architecture 6.3.1). The one place to change.
 */
export const OLD_HOST_REDIRECT_STATUS: 307 | 308 = 307;

/**
 * The address on the main host of a path that names the route's folder: `/es/cloud/console/x` is
 * `/es/console/x` and `/es/cloud` is `/es` (the landing is the home page). Other paths are left
 * as they are. One hop: the old addresses never go through another host first.
 */
export function mainPathOf(pathname: string): string {
  const prefix = localeOf(pathname);
  if (prefix?.section !== 'cloud') return pathname;
  const rest = pathname.slice(prefix.locale.length + 1);
  const short = publicPath('cloud', rest);
  return `/${prefix.locale}${short === '/' ? '' : short}`;
}

/**
 * The old host, cloud.codeqlick.com (architecture 6.3.1): every navigation goes to the same path
 * and query on the main host. Not what isn't a navigation (`redirectOld` false: a form sent from a
 * tab that was already open, an image), and not single sign-on's own pages (`/{locale}/auth/…`),
 * so a flow started on this host before the switch finishes here and its callback then sends the
 * person on to the main host. Null: this isn't for it.
 */
export function routeOldHost(
  pathname: string,
  host: string,
  protocol: string,
  redirectOld: boolean,
): WebappRoute | null {
  if (!redirectOld || webappForHost(host) !== 'cloud') return null;
  if (localeOf(pathname)?.section === 'auth') return null;
  const mainHost = host.slice('cloud.'.length);
  return { action: 'redirect', to: `${protocol}//${mainHost}${mainPathOf(pathname)}`, old: true };
}

/**
 * Where a request goes, for web apps:
 * - on an app's host: `/{locale}/…` is the app's route `/{locale}/<app>/…` (rewritten), the shared
 *   pages are served as they are, the site's other sections go to the main host, and the old
 *   addresses with the app's name (`/{locale}/<app>/…`) are sent to the short ones. `redirectOld` is false for requests that aren't navigations
 *   (images, form posts): those are served without a round trip;
 * - on the main host: the app's pages are sent to its host, without the app's name, except the
 *   platform's own sections (`PLATFORM_SECTIONS`), which are rewritten to `/{locale}/cloud/…`.
 * Paths without a locale are left to next-intl, which adds it first.
 */
export function routeWebapp(
  pathname: string,
  host: string,
  protocol: string,
  redirectOld = true,
): WebappRoute {
  const prefix = localeOf(pathname);
  if (!prefix) {
    // menu.codeqlick.com/<slug>: the short link of a menu is a route of its own, which sends the
    // visitor to the menu's language (not the browser's, so a printed code shows one thing).
    const short = webappForHost(host) === 'menu' ? menuShortLink(pathname) : null;
    if (short) {
      return { action: 'rewrite', to: `/${routing.defaultLocale}/menu/qr/short/${short}` };
    }
    return { action: 'pass' };
  }
  const { locale, section } = prefix;
  const rest = pathname.slice(locale.length + 1); // '', '/', '/room', '/meetings/room'…
  const app = webappForHost(host);

  if (app) {
    if (SHARED_PAGES.includes(section)) return { action: 'pass' };
    if (section === app) {
      if (!redirectOld) return { action: 'pass' };
      return {
        action: 'redirect',
        to: `/${locale}${publicPath(app, rest)}`,
        ...(app === 'cloud' ? { old: true as const } : {}),
      };
    }
    if (SITE_SECTIONS.includes(section) || WEBAPPS.some((name) => name === section)) {
      const mainHost = host.slice(app.length + 1);
      return { action: 'redirect', to: `${protocol}//${mainHost}${mainPathOf(pathname)}` };
    }
    return { action: 'rewrite', to: `/${locale}/${app}${rest === '/' ? '' : rest}` };
  }

  // The old `/{locale}/cloud/…` addresses are the short ones on this host, in one hop; the
  // landing (`/{locale}/cloud`) is the home page.
  // Only a navigation: a form or an image sent to the old address is just served (it is the same
  // rule as the old host's).
  if (section === 'cloud') {
    if (isIpHost(host) || !redirectOld) return { action: 'pass' };
    return { action: 'redirect', to: mainPathOf(pathname), old: true };
  }
  const target = WEBAPPS.find((name) => name === section);
  if (!target && PLATFORM_SECTIONS.includes(section)) {
    return { action: 'rewrite', to: `/${locale}/cloud${rest === '/' ? '' : rest}` };
  }
  // An IP address has no subdomains: Next.js's own requests to itself (127.0.0.1) are served.
  if (!target || isIpHost(host)) return { action: 'pass' };
  const to = `/${locale}${publicPath(target, rest)}`;
  return { action: 'redirect', to: `${protocol}//${webappHost(target, host)}${to}` };
}

/**
 * The address on an app's host of one of its routes, without the locale: `/meetings/room` →
 * `/room`, `/meetings` → `''` (the app's home). Other paths are left as they are.
 */
export function publicPath(app: Webapp, path: string): string {
  if (path === `/${app}`) return '';
  if (path.startsWith(`/${app}/`) || path.startsWith(`/${app}?`) || path.startsWith(`/${app}#`)) {
    return path.slice(app.length + 1);
  }
  return path;
}

/** A link inside an app, as written in the code (`/meetings/room`), for its host: `/room`. */
export function appHref(app: Webapp, href: string): string {
  const short = publicPath(app, href);
  return short === '' || short.startsWith('?') || short.startsWith('#') ? `/${short}` : short;
}
