import type { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import type { CloudPlanOffer } from '@/lib/api/cloud';
import { formatBytes } from '@/lib/cloud';
import styles from './cloud.module.css';

/** Every limit the plan page shows side by side, in this order. */
export const PLAN_ROWS = [
  'projectsPerTeam',
  'storageBytesPerTeam',
  'deploymentBytes',
  'membersPerTeam',
  'domainsPerProject',
  'surfaceDomains',
  'buildsPerMonth',
  'buildMinutes',
  'databasesPerProject',
  'databaseBytes',
  'bucketsPerProject',
  'bucketBytes',
  'formSubmissionsPerMonth',
  'monitorsPerTeam',
  'analyticsEventsPerMonth',
  'kvKeysPerProject',
  'kvBytesPerProject',
] as const;
export type PlanRow = (typeof PLAN_ROWS)[number];

/** Shown as sizes. */
const BYTES = new Set<PlanRow>([
  'storageBytesPerTeam',
  'deploymentBytes',
  'databaseBytes',
  'bucketBytes',
  'kvBytesPerProject',
]);

/** The limits that decide a plan, for the pricing page; the documentation has them all. */
export const SUMMARY_ROWS: readonly PlanRow[] = [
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

/** Both plans side by side, on the pricing page and on the team's plan page (architecture 4.13). */
export function PlanTable({
  t,
  limits,
  locale,
  rows = PLAN_ROWS,
  captionHidden = false,
}: {
  /** Of `Cloud.plan`. */
  t: Awaited<ReturnType<typeof getTranslations<'Cloud.plan'>>>;
  limits: CloudPlanOffer['limits'];
  locale: AppLocale;
  rows?: readonly PlanRow[];
  /** The page's own heading names the table: the caption stays for screen readers only. */
  captionHidden?: boolean;
}) {
  // Always grouped: Spanish leaves four digits alone by default (`3000` next to `20.000`).
  const number = new Intl.NumberFormat(locale, { useGrouping: 'always' });
  const value = (key: PlanRow, plan: 'FREE' | 'PRO') => {
    const amount = limits[plan][key] ?? 0;
    return BYTES.has(key) ? formatBytes(amount, locale) : number.format(amount);
  };

  return (
    <div className={styles.dnsWrap}>
      <table className={`${styles.top} ${styles.planTable}`}>
        <caption className={captionHidden ? 'visually-hidden' : undefined}>{t('compare')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('limit')}</th>
            <th scope="col">{t('free')}</th>
            <th scope="col">PRO</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((key) => (
            <tr key={key}>
              <th scope="row">{t(`limits.${key}`)}</th>
              <td>{value(key, 'FREE')}</td>
              <td>{value(key, 'PRO')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
