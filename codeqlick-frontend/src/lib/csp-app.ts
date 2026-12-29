/**
 * Which kind of page a request is for the Content Security Policy (architecture 6.4): the app
 * named by the host's first label, or, on the main host, the platform's console and public pages,
 * which show text written by others and so get the apps' stricter image rule (architecture
 * 6.3.1). Pure, so the proxy and the tests share it.
 */
import { isAccountHost } from './account-host';
import { isStatusHost } from './status-host';
import { isPlatformPath, webappForHost } from './webapps';

export function cspApp(host: string, pathname: string): string | null {
  if (isAccountHost(host)) return 'account';
  if (isStatusHost(host)) return 'status';
  const app = webappForHost(host);
  if (app) return app;
  return isPlatformPath(pathname) ? 'cloud' : null;
}

/**
 * Set by the proxy on a request it rewrote from the main host's short address of a platform page
 * (`/es/console/…`), for the not-found page, which can't tell otherwise that it is the console's
 * (architecture 6.3.1). The proxy deletes a visitor's own copy first.
 */
export const PLATFORM_PAGE_HEADER = 'x-platform-page';
/** Its value for the documentation, the terms and the report form (the website's frame). */
export const PLATFORM_PUBLIC_VALUE = 'public';
