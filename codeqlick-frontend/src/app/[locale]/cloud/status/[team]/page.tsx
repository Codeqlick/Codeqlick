import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { PublicStatusPage } from '@/components/cloud/PublicStatusPage';
import { resolveLocale } from '@/i18n/locale';
import { getCloudPublicStatus, type CloudPublicStatus } from '@/lib/api/cloud';
import { isApiError } from '@/lib/api/errors';
import { statusAlternates } from '@/lib/status-seo';
import { webappAlternates } from '@/lib/webapp-seo';

type PageProps = { params: Promise<{ locale: string; team: string }> };

async function load(team: string): Promise<CloudPublicStatus> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(team)) notFound();
  try {
    return await getCloudPublicStatus(team);
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale: raw, team } = await params;
  const locale = resolveLocale(raw);
  const status = await load(team);
  const t = await getTranslations({ locale, namespace: 'Cloud.status' });
  return {
    title: { absolute: `${status.title} · ${t('suffix')}` },
    description: status.intro ?? t(`overall.${status.overall}`),
    // The platform's own page is indexed on the status host (decision 151); no redirect.
    alternates: status.platform
      ? statusAlternates(locale)
      : webappAlternates('cloud', locale, `/status/${team}`),
  };
}

/** A team's public status page (architecture 4.13, decision 39). */
export default async function PublicStatusRoute({ params }: PageProps) {
  const { locale: raw, team } = await params;
  const locale = resolveLocale(raw);
  setRequestLocale(locale);
  const status = await load(team);
  return <PublicStatusPage status={status} locale={locale} team={team} />;
}
