/**
 * The status host, status.codeqlick.com (architecture 6.5.1, decision 151): the public status page
 * of the platform's own team, on a host of its own. A host kind like the account host, not a web
 * app (it isn't in `WEBAPPS`). Pure functions: the proxy and the metadata use them, so no
 * `server-only` and no env module here.
 *
 * On its host `/{locale}` is the route `/{locale}/status-site`; website sections and apps go to
 * the main host; anything else is a 404 (an indexable host that answered 200 on any path would
 * invite duplicate pages).
 */
import { mainHostOf } from './account-host';
import { localeOf } from './locales';
import { SITE_SECTIONS, WEBAPPS, type WebappRoute } from './webapps';

/** The status host's first label. */
export const STATUS = 'status';

/** The route folder of its page (`app/[locale]/status-site`). */
export const STATUS_ROUTE = 'status-site';

/** Whether `host` is the status host (`status.codeqlick.com`, `status.localhost:3000`). */
export function isStatusHost(host: string | null | undefined): boolean {
  if (!host) return false;
  return host.split(':')[0]?.split('.')[0]?.toLowerCase() === STATUS;
}

/** The status host next to any host of the platform: `meetings.codeqlick.com` → `status.codeqlick.com`. */
export function statusHostFor(host: string): string {
  return `${STATUS}.${mainHostOf(host)}`;
}

export type StatusRoute = WebappRoute;

/**
 * Where a request goes on the status host:
 * - `/{locale}` is the route `/{locale}/status-site` (rewritten);
 * - the website's sections and the apps go to the main host;
 * - the sign-in and sign-up pages go to the main host too;
 * - the route's own address (`/{locale}/status-site`) is a 404, except for requests that aren't
 *   navigations (`redirectOld` false: Next.js fetching the route from itself);
 * - anything else is a 404.
 * Paths without a locale are left to next-intl, which adds it first.
 */
export function routeStatus(
  pathname: string,
  host: string,
  protocol: string,
  redirectOld = true,
): StatusRoute {
  const prefix = localeOf(pathname);
  if (!prefix) return { action: 'pass' };
  const { locale, section } = prefix;
  const rest = pathname.slice(locale.length + 1); // '', '/', '/blog', '/status-site'…
  if (section === '' && (rest === '' || rest === '/')) {
    return { action: 'rewrite', to: `/${locale}/${STATUS_ROUTE}` };
  }
  if (section === STATUS_ROUTE) {
    return redirectOld || rest !== `/${STATUS_ROUTE}` ? { action: 'notfound' } : { action: 'pass' };
  }
  // Sign-in and sign-up leave this host (it has no single sign-on client): the main host starts
  // the normal flow. The proxy keeps the query.
  if (section === 'login' || section === 'register') {
    return { action: 'redirect', to: `${protocol}//${mainHostOf(host)}${pathname}` };
  }
  // The console's route folder is no address on any host (architecture 6.3.1).
  if (section === 'cloud') return { action: 'notfound' };
  if (SITE_SECTIONS.includes(section) || WEBAPPS.some((app) => app === section)) {
    return { action: 'redirect', to: `${protocol}//${mainHostOf(host)}${pathname}` };
  }
  return { action: 'notfound' };
}
