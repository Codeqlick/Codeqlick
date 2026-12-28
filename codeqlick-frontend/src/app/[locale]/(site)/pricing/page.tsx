import type { Metadata } from 'next';
import { connection } from 'next/server';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import { CLOUD_PRO_TERMS_ANCHOR } from '@/content/legal/anchors';
import { resolveLocale } from '@/i18n/locale';
import { getPublicCloudPlan } from '@/lib/api/cloud';
import { pageMetadata } from '@/lib/seo';
import { signUpHref, termsHref } from '@/lib/site';
import { PlanTable, SUMMARY_ROWS } from '@/app/[locale]/cloud/PlanTable';
import { Plans } from '@/components/home/Plans';
import home from '../page.module.css';
import styles from './pricing.module.css';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Pricing' });
  return pageMetadata({
    locale,
    path: '/pricing',
    title: t('metaTitle'),
    description: t('metaDescription'),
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
      <header className={`wrap ${styles.header}`}>
        <div className={home.intro}>
          <p className="eyebrow">{t('eyebrow')}</p>
          <h1 id="pricing-title" className={home.title}>
            {t('title')}
          </h1>
          <p className={home.lead}>{t('lead')}</p>
        </div>
      </header>

      <div className={`wrap ${styles.section}`}>
        {offer ? (
          <>
            <h2 className="visually-hidden">{t('plans')}</h2>
            {/* The same cards as the home page. */}
            <Plans offer={offer} locale={locale} signUp={signUpHref(locale)} page="pricing" />
            <p className={styles.links}>
              <a href={termsHref(locale, CLOUD_PRO_TERMS_ANCHOR[locale])}>{t('terms')}</a>
            </p>
            <section className={styles.compare} aria-labelledby="pricing-compare">
              <h2 id="pricing-compare" className={styles.h2}>
                {t('compare')}
              </h2>
              <PlanTable
                t={tPlan}
                limits={offer.limits}
                rows={SUMMARY_ROWS}
                locale={locale}
                captionHidden
              />
            </section>
          </>
        ) : (
          <>
            <p>{t('unavailable')}</p>
            <p>
              <Button href={signUpHref(locale)} external data-umami-event="cta-pricing-start">
                {t('start')}
              </Button>
            </p>
          </>
        )}
      </div>
    </>
  );
}
