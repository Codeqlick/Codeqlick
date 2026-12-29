import { setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Analytics } from '@/components/layout/Analytics';
import { SiteFrame } from '@/components/layout/SiteFrame';
import { resolveLocale } from '@/i18n/locale';

export default async function SiteLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);

  return (
    <>
      <SiteFrame locale={locale}>{children}</SiteFrame>
      <Analytics />
    </>
  );
}
