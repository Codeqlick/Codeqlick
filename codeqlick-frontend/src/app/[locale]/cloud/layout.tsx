import type { Metadata, Viewport } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { APP_NAMESPACES, ClientMessages } from '@/i18n/ClientMessages';
import { WebappProvider } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import { requestShortApp } from '@/lib/webapp-request';
import { webappOrigin } from '@/lib/webapp-seo';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: LayoutProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  const title = t('metaTitle');
  const description = t('metaDescription');
  return {
    // The console is on the website's own host (architecture 6.3.1). The empty `alternates` drops
    // the home page's canonical, which every page would inherit from the root layout; the public
    // ones (docs, terms, the report form, a team's status page) set their own.
    metadataBase: new URL(webappOrigin('cloud')),
    title: { absolute: title, template: '%s · Codeqlick' },
    description,
    alternates: {},
    openGraph: {
      type: 'website',
      siteName: 'Codeqlick',
      title,
      description,
      locale: locale === 'es' ? 'es_ES' : 'en_US',
    },
  };
}

export const viewport: Viewport = { themeColor: '#ffffff' };

/**
 * What every page of the platform shares: the messages it needs and the short links on the main
 * host. The frame is each group's own: `(console)` the console's, `(public)` the website's.
 */
export default async function CloudLayout({ children, params }: LayoutProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  // On the main host (`/console`) links are the short addresses.
  const webapp = (await requestShortApp()) === 'cloud' ? 'cloud' : null;

  return (
    <ClientMessages extra={APP_NAMESPACES.cloud}>
      <WebappProvider app={webapp}>{children}</WebappProvider>
    </ClientMessages>
  );
}
