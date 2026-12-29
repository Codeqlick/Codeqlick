import 'server-only';
import type { Metadata } from 'next';
import { SITE_LOCALES, routing } from '@/i18n/routing';
import { env } from '@/lib/env';
import { DEFAULT_OG_IMAGE } from '@/lib/seo';
import { webappHost, type Webapp } from '@/lib/webapps';

/** The web app's own origin next to SITE_URL: https://codeqlick.com → https://meetings.codeqlick.com */
export function webappOrigin(app: Webapp): string {
  // The platform lives on the website itself (architecture 6.3.1); the old host answers 410.
  if (app === 'cloud') return new URL(env.SITE_URL).origin;
  // Menu's address is set explicitly (MENU_URL) so the QR the API draws and the web's links agree.
  if (app === 'menu' && env.MENU_URL) return env.MENU_URL;
  const site = new URL(env.SITE_URL);
  return `${site.protocol}//${webappHost(app, site.host)}`;
}

/**
 * A page of the web app as people (and search engines) reach it on its host, without the origin:
 * `webappPath('meetings', 'es', '/rooms')` → `/es/rooms` (the proxy rewrites it to the app's route).
 */
export function webappPath(_app: Webapp, locale: string, path = ''): string {
  return `/${locale}${path}`;
}

/** Absolute URL of a page of the web app on its host. */
export function webappUrl(app: Webapp, locale: string, path = ''): string {
  return `${webappOrigin(app)}${webappPath(app, locale, path)}`;
}

/** Canonical + hreflang (x-default: the default locale) of a web app's page, absolute on its host. */
export function webappAlternates(
  app: Webapp,
  locale: string,
  path = '',
): NonNullable<Metadata['alternates']> {
  const languages: Record<string, string> = {};
  for (const l of SITE_LOCALES) languages[l] = webappUrl(app, l, path);
  languages['x-default'] = webappUrl(app, routing.defaultLocale, path);
  return { canonical: webappUrl(app, locale, path), languages };
}

/**
 * The web apps' public pages, the only ones their host lists in sitemap.xml (locale-less paths):
 * the home of Meetings and of Citas, the two that explain themselves to people who aren't signed
 * in (architecture 6.2). Menu lists its own pages, and none for Cloud: its pages are the
 * website's now, and its old host lists nothing.
 */
export const WEBAPP_PUBLIC_PATHS: Partial<Record<Webapp, string[]>> = {
  meetings: [''],
  citas: [''],
};

/**
 * What a web app's home says about itself to search engines and to whoever shares its link:
 * canonical and hreflang, the page listed, and its own title, description and address for the
 * previews (a page-level `openGraph` replaces the layout's, so the shared fields are repeated).
 */
export function webappHomeMetadata(
  app: Webapp,
  locale: string,
  { title, description }: { title: string; description: string },
): Metadata {
  const url = webappUrl(app, locale);
  return {
    alternates: webappAlternates(app, locale),
    robots: { index: true, follow: true },
    openGraph: {
      type: 'website',
      siteName: 'Codeqlick',
      title,
      description,
      url,
      locale: locale === 'es' ? 'es_ES' : 'en_US',
      images: [DEFAULT_OG_IMAGE],
    },
    twitter: { card: 'summary_large_image', title, description, images: [DEFAULT_OG_IMAGE.url] },
  };
}
