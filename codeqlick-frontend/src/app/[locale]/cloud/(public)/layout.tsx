import { setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { SiteFrame } from '@/components/layout/SiteFrame';
import { resolveLocale } from '@/i18n/locale';
import styles from './public.module.css';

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
    <SiteFrame locale={locale}>
      <div className={`wrap ${styles.page}`}>{children}</div>
    </SiteFrame>
  );
}
