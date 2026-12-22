import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { absoluteUrl } from '@/lib/seo';
import { isStatusHost } from '@/lib/status-host';
import { statusOrigin } from '@/lib/status-seo';
import { webappForHost } from '@/lib/webapps';
import { webappOrigin } from '@/lib/webapp-seo';

/** Pages behind the account on every host (the site's and the web apps'). */
const ACCOUNT_PAGES = [
  '/*/admin',
  '/*/portal',
  '/*/login',
  '/*/forgot-password',
  '/*/reset-password',
];

/**
 * Menu's own routes, which are not public pages (architecture 4.20): the editor, the poster, the
 * availability list, the plan page and the report form, short and with the route's name, in both
 * languages.
 */
const MENU_APP_PAGES = [
  '/editar/',
  '/cartel/',
  '/disponibilidad/',
  '/reportar$',
  '/plan$',
  '/qr/',
  '/*/editar/',
  '/*/cartel/',
  '/*/disponibilidad/',
  '/*/reportar$',
  '/*/plan$',
  '/*/qr/',
  '/*/menu/',
  ...ACCOUNT_PAGES,
];

/** robots.txt: the website's, on every host; the status host's allows everything; the menu host's allows only its public pages. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  // The status host (decision 151) is public and has no account pages.
  if (isStatusHost((await headers()).get('host'))) {
    return {
      rules: [{ userAgent: '*', allow: '/' }],
      sitemap: `${statusOrigin()}/sitemap.xml`,
    };
  }
  if (webappForHost((await headers()).get('host')) === 'menu') {
    return {
      rules: [{ userAgent: '*', allow: '/', disallow: MENU_APP_PAGES }],
      sitemap: `${webappOrigin('menu')}/sitemap.xml`,
    };
  }
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ACCOUNT_PAGES }],
    sitemap: absoluteUrl('/sitemap.xml'),
  };
}
