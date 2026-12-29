import { getTranslations } from 'next-intl/server';
import { formatBytes } from '@/lib/cloud';
import { ExampleFrame } from './ExampleFrame';
import styles from './pictures.module.css';
import { projectTabs } from './tabs';
import type { PictureProps } from './types';

const USED = 12 * 1024 * 1024;

/** The project's Databases tab: the connection and the usage, then the key-value store. */
export async function DatabasesPicture({ locale, compact, domain, free }: PictureProps) {
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  const tp = await getTranslations({ locale, namespace: 'Products' });
  const max = free?.databaseBytes ?? 0;
  const used = formatBytes(USED, locale);
  // Without the offer the picture shows the size used and no maximum.
  const size =
    max > 0
      ? tp('pic.of', { used, max: formatBytes(max, locale) })
      : tp('pic.used', { size: used });
  const ratio = max > 0 ? Math.min(1, USED / max) : 0.08;
  return (
    <ExampleFrame
      crumb={t('project.tabs.databases')}
      example={tp('pic.example')}
      tabs={projectTabs(t, 'databases')}
      compact={compact}
    >
      <article className={styles.card}>
        <p className={styles.title}>
          <span>my-db</span>
          <span className={`${styles.badge} ${styles.ok}`}>{t('databases.ok')}</span>
        </p>
        <p className={styles.small}>{size}</p>
        <svg className={styles.meter} viewBox="0 0 100 2" preserveAspectRatio="none">
          <rect className={styles.meterTrack} width="100" height="2" rx="1" />
          <rect className={styles.meterFill} width={Math.max(2, ratio * 100)} height="2" rx="1" />
        </svg>
        <div className={styles.copyRow}>
          <span className={styles.conn}>postgresql://cq_…:••••••@pg.{domain}:5432/cq_…</span>
          <span className={styles.button}>{t('common.copy')}</span>
        </div>
        {compact ? null : <p className={styles.small}>{t('databases.passwordHelp')}</p>}
      </article>
      {compact ? null : (
        <article className={styles.card}>
          <p className={styles.title}>{tp('pic.kvTitle')}</p>
          <ul className={styles.list}>
            <li>
              <span className={styles.mono}>config:theme</span>
              <span className={styles.mono}>{'{"dark":true}'}</span>
            </li>
            <li>
              <span className={styles.mono}>visits</span>
              <span className={styles.mono}>1280</span>
            </li>
            <li>
              <span className={styles.mono}>public:flags</span>
              <span className={styles.mono}>{'{"beta":false}'}</span>
            </li>
          </ul>
        </article>
      )}
    </ExampleFrame>
  );
}
