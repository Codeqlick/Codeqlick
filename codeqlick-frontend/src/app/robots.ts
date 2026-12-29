import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { routing } from '@/i18n/routing';
import { absoluteUrl } from '@/lib/seo';
import { isStatusHost } from '@/lib/status-host';
import { statusOrigin } from '@/lib/status-seo';
import { webappForHost } from '@/lib/webapps';
import { WEBAPP_PUBLIC_PATHS, webappOrigin } from '@/lib/webapp-seo';

/** Pages behind the account on every host (the site's and the web apps'). */
const ACCOUNT_PAGES = [
  '/*/admin',
  '/*/portal',
  '/*/login',
  '/*/forgot-password',
  '/*/reset-password',
];

/**
 * The console and the pages of an account on codeqlick.com (architecture 6.3.1), with and
 * without the locale: nothing for a search engine. Only the main host: the console's own host
 * answers as it always has.
 */
const PLATFORM_ACCOUNT_PAGES = ['console', 'cli', 'invite', 'github'].flatMap((name) =>
  ['', ...routing.locales.map((locale) => `/${locale}`)].flatMap((prefix) => [
    // Exact forms: a blog post called `clientes-…` or `github-…` stays listed.
    `${prefix}/${name}$`,
    `${prefix}/${name}/`,
    `${prefix}/${name}?`,
  ]),
);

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
  const app = webappForHost((await headers()).get('host'));
  if (app === 'menu') {
    return {
      rules: [{ userAgent: '*', allow: '/', disallow: MENU_APP_PAGES }],
      sitemap: `${webappOrigin('menu')}/sitemap.xml`,
    };
  }
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: app ? ACCOUNT_PAGES : [...ACCOUNT_PAGES, ...PLATFORM_ACCOUNT_PAGES],
      },
    ],
    // A host that lists its own pages points to its own sitemap, the others to the website's.
    sitemap:
      app && WEBAPP_PUBLIC_PATHS[app]
        ? `${webappOrigin(app)}/sitemap.xml`
        : absoluteUrl('/sitemap.xml'),
  };
}
