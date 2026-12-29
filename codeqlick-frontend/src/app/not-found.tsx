import '@/styles/globals.css';
import { getLocale, getTranslations } from 'next-intl/server';
import { AppNotFound, isNotFoundApp } from '@/components/layout/AppNotFound';
import { SiteFooter } from '@/components/layout/SiteFooter';
import { SiteHeader } from '@/components/layout/SiteHeader';
import { ClientMessages } from '@/i18n/ClientMessages';
import { localeOrDefault } from '@/i18n/locale';
import { headers } from 'next/headers';
import { PLATFORM_PAGE_HEADER } from '@/lib/csp-app';
import { requestWebapp } from '@/lib/webapp-request';
import { NotFoundContent } from './[locale]/(site)/NotFoundContent';
import { fontVariables } from './fonts';

// Every URL that matches no route, rendered on the server. The root layout is a passthrough, so
// this renders the whole document; the locale comes from the proxy (next-intl), or the default for
// paths it skips (e.g. unknown files).
export default async function RootNotFound() {
  const locale = localeOrDefault(await getLocale());
  const t = await getTranslations({ locale, namespace: 'Common' });
  // On the host of Cloud, Citas or Meetings the 404 keeps the app's frame (architecture 6.6).
  // On the main host, the console's short addresses (`/es/console/…`) are Cloud's pages: the
  // proxy says so in a header it sets itself (it deletes a visitor's own first, on every path it
  // handles). The paths its matcher skips are files (a single segment with a dot, `/x.y`, or a
  // file under the file folders): `/x.y` is skipped and does render this page, but never as the
  // console's, which has no such address.
  const platform = (await headers()).get(PLATFORM_PAGE_HEADER) === '1';
  const app = platform ? 'cloud' : await requestWebapp();

  return (
    <html lang={locale} className={fontVariables}>
      <head>
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      </head>
      <body>
        {isNotFoundApp(app) ? (
          <AppNotFound app={app} locale={locale} />
        ) : (
          <ClientMessages locale={locale}>
            <a className="skip-link" href="#main">
              {t('skipToContent')}
            </a>
            <SiteHeader locale={locale} />
            <main id="main">
              <NotFoundContent locale={locale} />
            </main>
            <SiteFooter locale={locale} />
          </ClientMessages>
        )}
      </body>
    </html>
  );
}
