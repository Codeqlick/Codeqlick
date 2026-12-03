import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { PublicStatusPage } from '@/components/cloud/PublicStatusPage';
import { resolveLocale } from '@/i18n/locale';
import { getPlatformPublicStatus, type CloudPublicStatus } from '@/lib/api/cloud';
import { isApiError } from '@/lib/api/errors';
import { isStatusHost } from '@/lib/status-host';
import { statusAlternates } from '@/lib/status-seo';

type PageProps = { params: Promise<{ locale: string }> };

/**
 * The platform's status, found by the API through its own id (decision 151). A 404 on every other
 * host (the route is only reached through the status host's rewrite) and while the API answers
 * 404 (no platform team, or its page is not enabled): nothing is indexed then.
 */
async function load(): Promise<CloudPublicStatus> {
  const incoming = await headers();
  const host = incoming.get('x-forwarded-host')?.split(',')[0]?.trim() || incoming.get('host');
  if (!isStatusHost(host)) notFound();
  try {
    return await getPlatformPublicStatus();
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const status = await load();
  const t = await getTranslations({ locale, namespace: 'Cloud.status' });
  return {
    title: { absolute: `${status.title} · ${t('suffix')}` },
    description: status.intro ?? t(`overall.${status.overall}`),
    alternates: statusAlternates(locale),
    robots: { index: true, follow: true },
  };
}

/** status.codeqlick.com (architecture 6.5.1, decision 151): the page of the platform's team. */
export default async function StatusSitePage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  const status = await load();
  return <PublicStatusPage status={status} locale={locale} team={null} />;
}
