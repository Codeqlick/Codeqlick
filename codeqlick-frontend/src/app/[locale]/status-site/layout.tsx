import type { Metadata, Viewport } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Logo } from '@/components/brand/Logo';
import { AppFrame } from '@/components/layout/AppFrame';
import footer from '@/components/layout/AppFrame.module.css';
import { APP_NAMESPACES, ClientMessages } from '@/i18n/ClientMessages';
import { resolveLocale } from '@/i18n/locale';
import { DEFAULT_OG_IMAGE } from '@/lib/seo';
import { statusAlternates, statusOrigin, statusUrl } from '@/lib/status-seo';
import styles from './status-site.module.css';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: LayoutProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'StatusSite' });
  return {
    // Relative URLs resolve on the status host.
    metadataBase: new URL(statusOrigin()),
    title: { absolute: t('metaTitle') },
    description: t('metaDescription'),
    alternates: statusAlternates(locale),
    openGraph: {
      type: 'website',
      siteName: 'Codeqlick',
      title: t('metaTitle'),
      description: t('metaDescription'),
      url: statusUrl(locale),
      locale: locale === 'es' ? 'es_ES' : 'en_US',
      images: [DEFAULT_OG_IMAGE],
    },
  };
}

export const viewport: Viewport = { themeColor: '#ffffff' };

/** The status site's frame (status.codeqlick.com, architecture 6.5.1): logo, the page, copyright. */
export default async function StatusSiteLayout({ children, params }: LayoutProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'StatusSite' });
  const common = await getTranslations({ locale, namespace: 'AppMenu.footer' });
  // Server Component: rendered once per request, never re-rendered.
  // oxlint-disable-next-line react/purity
  const year = new Date().getFullYear();

  return (
    <ClientMessages extra={APP_NAMESPACES.cloud}>
      <AppFrame
        header={
          <header className={styles.header}>
            <Logo href="/" size="sm" label={t('homeLabel')} />
            <span className={styles.brand}>{t('brand')}</span>
          </header>
        }
        footer={
          <footer className={footer.footer}>
            <div className={footer.footerInner}>
              <p className={footer.copyright}>{common('copyright', { year })}</p>
            </div>
          </footer>
        }
      >
        {children}
      </AppFrame>
    </ClientMessages>
  );
}
