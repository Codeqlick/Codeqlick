import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { SiteFrame } from '@/components/layout/SiteFrame';
import { resolveLocale } from '@/i18n/locale';
import styles from './public.module.css';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

/** The titles end like the website's own ("Pricing — Codeqlick"), not like the console's. */
export async function generateMetadata({ params }: Pick<LayoutProps, 'params'>): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Metadata' });
  return { title: { template: `%s — ${t('siteName')}`, default: t('defaultTitle') } };
}

/**
 * The platform's public pages (documentation, terms, report form) wear the website's frame, so
 * the header, the footer and the spacing are the same as the pricing page's (architecture 6.3.1).
 * No analytics tracker here: these three pages never had one.
 */
export default async function PlatformPublicLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  return (
    <SiteFrame locale={locale} plain>
      <div className={`wrap ${styles.page}`}>{children}</div>
    </SiteFrame>
  );
}
