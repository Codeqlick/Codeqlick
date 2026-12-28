import type { Metadata } from 'next';
import { connection } from 'next/server';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import { CLOUD_PRO_TERMS_ANCHOR } from '@/content/legal/anchors';
import { resolveLocale } from '@/i18n/locale';
import { getPublicCloudPlan } from '@/lib/api/cloud';
import { pageMetadata } from '@/lib/seo';
import { signUpHref } from '@/lib/site';
import { PlanTable, type PlanRow } from '@/app/[locale]/cloud/PlanTable';
import home from '../page.module.css';
import services from '../services/services.module.css';

type PageProps = { params: Promise<{ locale: string }> };

/** The limits that decide a plan; the documentation has them all. */
const ROWS: readonly PlanRow[] = [
  'projectsPerTeam',
  'storageBytesPerTeam',
  'membersPerTeam',
  'domainsPerProject',
  'buildsPerMonth',
  'databasesPerProject',
  'databaseBytes',
  'bucketsPerProject',
  'bucketBytes',
  'formSubmissionsPerMonth',
  'monitorsPerTeam',
  'analyticsEventsPerMonth',
];

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Pricing' });
  // Not indexed until the switch of the console's address (architecture 6.3.1, slice 3).
  return pageMetadata({
    locale,
    path: '/pricing',
    title: t('metaTitle'),
    description: t('metaDescription'),
    noindex: true,
  });
}

/**
 * The comparison of both plans (architecture 6.3.1). Limits and prices come only from the API's
 * offer: without it the page says so and shows no numbers.
 */
export default async function PricingPage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  // Per request, like the home page: the build has no API to read the prices from.
  await connection();
  const [t, tPlan, offer] = await Promise.all([
    getTranslations({ locale, namespace: 'Pricing' }),
    getTranslations({ locale, namespace: 'Cloud.plan' }),
    getPublicCloudPlan(),
  ]);

  return (
    <>
      <header className={`wrap ${services.header}`}>
        <div className={home.intro}>
          <p className="eyebrow">{t('eyebrow')}</p>
          <h1 className={home.title}>{t('title')}</h1>
          <p className={home.lead}>{t('lead')}</p>
        </div>
      </header>

      <section className={`wrap ${home.section}`} aria-labelledby="plans-title">
        <h2 id="plans-title" className="visually-hidden">
          {tPlan('compare')}
        </h2>
        {offer ? (
          <>
            <p>{t('plansLead')}</p>
            <PlanTable
              t={tPlan}
              limits={offer.limits}
              price={offer.price}
              rows={ROWS}
              locale={locale}
            />
            <p>
              <a href={`/${locale}/cloud/terms-of-use#${CLOUD_PRO_TERMS_ANCHOR[locale]}`}>
                {t('terms')}
              </a>
            </p>
          </>
        ) : (
          <p>{t('unavailable')}</p>
        )}
        <p>
          <Button href={signUpHref(locale)} external data-umami-event="cta-pricing-start">
            {t('start')}
          </Button>
        </p>
      </section>
    </>
  );
}
