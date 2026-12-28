import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import type { AppLocale } from '@/i18n/routing';
import type { CloudPlanOffer } from '@/lib/api/cloud';
import { formatBytes } from '@/lib/cloud';
import { formatMoney } from '@/lib/format';
import { withVat } from '@/lib/maintenance';
import styles from './landing.module.css';

/** What people choose a plan by; the full comparison is one link away. */
const ROWS = [
  'projectsPerTeam',
  'storageBytesPerTeam',
  'buildsPerMonth',
  'membersPerTeam',
  'domainsPerProject',
  'databasesPerProject',
  'databaseBytes',
] as const;
const BYTES = new Set<string>(['storageBytesPerTeam', 'databaseBytes']);

/** Both plans as cards, with the API's own limits and price (never written in the texts). */
export async function Plans({
  offer,
  locale,
  signUp,
  page,
}: {
  offer: CloudPlanOffer;
  locale: AppLocale;
  signUp: string;
  /** Where the cards are, for the statistics of their buttons. */
  page: 'home' | 'pricing';
}) {
  const t = await getTranslations({ locale, namespace: 'Landing.pricing' });
  const tp = await getTranslations({ locale, namespace: 'Cloud.plan' });
  const number = new Intl.NumberFormat(locale, { useGrouping: 'always' });
  const { price, limits } = offer;
  const money = (cents: number) =>
    formatMoney(cents, price?.currency.toUpperCase() ?? 'EUR', locale);
  const list = (plan: 'FREE' | 'PRO') => (
    <dl className={styles.limits}>
      {ROWS.map((key) => {
        const amount = limits[plan][key] ?? 0;
        return (
          <div key={key}>
            <dt>{tp(`limits.${key}`)}</dt>
            <dd>{BYTES.has(key) ? formatBytes(amount, locale) : number.format(amount)}</dd>
          </div>
        );
      })}
    </dl>
  );

  return (
    <div className={styles.plans}>
      <div className={styles.plan}>
        <h3 className={styles.planName}>{tp('free')}</h3>
        <p className={styles.price}>{money(0)}</p>
        <p className={styles.priceNote}>{t('freeNote')}</p>
        {list('FREE')}
        <Button
          href={signUp}
          external
          variant="outline"
          block
          data-umami-event={`cta-${page}-plan-free`}
        >
          {t('freeCta')}
        </Button>
      </div>
      <div className={`${styles.plan} ${styles.pro}`}>
        <h3 className={styles.planName}>PRO</h3>
        {price ? (
          <>
            <p className={styles.price}>{money(price.amount)}</p>
            <p className={styles.priceNote}>
              {t('proNote', {
                total: money(withVat(price.amount, price.vatPercent)),
                vat: price.vatPercent,
              })}
            </p>
          </>
        ) : null}
        {list('PRO')}
        <Button href={signUp} external block data-umami-event={`cta-${page}-plan-pro`}>
          {t('proCta')}
        </Button>
      </div>
    </div>
  );
}
