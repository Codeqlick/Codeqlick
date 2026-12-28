import type { Metadata, Viewport } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { APP_NAMESPACES, ClientMessages } from '@/i18n/ClientMessages';
import { AppHeader } from '@/components/layout/AppHeader';
import { AppFrame } from '@/components/layout/AppFrame';
import { AppFooter } from '@/components/layout/AppFooter';
import { cloudMenu } from '@/lib/app-menus';
import { cloudDocsUrl } from '@/lib/cloud-docs-url';
import { WebappProvider } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import { getCurrentUser } from '@/lib/auth/session';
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
    title: { absolute: title, template: '%s · Codeqlick Cloud' },
    description,
    alternates: {},
    openGraph: {
      type: 'website',
      siteName: 'Codeqlick Cloud',
      title,
      description,
      locale: locale === 'es' ? 'es_ES' : 'en_US',
    },
  };
}

export const viewport: Viewport = { themeColor: '#ffffff' };

/** Codeqlick Cloud's own frame (the console on codeqlick.com, architecture 4.13): light colours, no site header. */
export default async function CloudLayout({ children, params }: LayoutProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  const user = await getCurrentUser();
  const docsHref = cloudDocsUrl(locale);
  // On cloud.codeqlick.com and on the main host (`/console`), links are the short addresses.
  const webapp = (await requestShortApp()) === 'cloud' ? 'cloud' : null;

  return (
    <ClientMessages extra={APP_NAMESPACES.cloud}>
      <WebappProvider app={webapp}>
        <AppFrame
          header={
            <AppHeader
              app="cloud"
              locale={locale}
              config={cloudMenu(locale, { signedIn: Boolean(user) }, docsHref)}
              user={user}
            />
          }
          footer={<AppFooter app="cloud" locale={locale} docsHref={docsHref} />}
        >
          {children}
        </AppFrame>
      </WebappProvider>
    </ClientMessages>
  );
}
