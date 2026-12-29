import { getTranslations } from 'next-intl/server';
import { ExampleFrame } from './ExampleFrame';
import styles from './pictures.module.css';
import type { PictureProps } from './types';

/** 90 example days: all good but two with a short blip. Not a real service's history. */
const BARS = Array.from({ length: 90 }, (_, index) => index === 24 || index === 63);

function Bars() {
  return (
    <div className={styles.bars}>
      {BARS.map((blip, index) => (
        <i key={index} className={blip ? styles.warnBar : undefined} />
      ))}
    </div>
  );
}

/** The team's Monitors list (monitors belong to the team, not to a project) beside the public status page it feeds. */
export async function MonitoringPicture({ locale, compact }: PictureProps) {
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  const tp = await getTranslations({ locale, namespace: 'Products' });
  return (
    <ExampleFrame
      crumb={t('monitors.title')}
      scope="my-team"
      example={tp('pic.example')}
      compact={compact}
    >
      <div className={compact ? undefined : styles.split}>
        <div className={styles.col}>
          <div className={styles.card}>
            <p className={styles.title}>
              <span>{tp('pic.monitorWebsite')}</span>
              <span className={`${styles.badge} ${styles.ok}`}>{t('monitors.states.UP')}</span>
            </p>
            <p className={styles.small}>{tp('pic.http')}</p>
            <Bars />
          </div>
          {compact ? null : (
            <div className={styles.card}>
              <p className={styles.title}>
                <span>{tp('pic.monitorBackup')}</span>
                <span className={`${styles.badge} ${styles.ok}`}>{t('monitors.states.UP')}</span>
              </p>
              <p className={styles.small}>
                {tp('pic.heartbeat')} · {t('monitors.every', { period: 1440, grace: 30 })}
              </p>
              <Bars />
            </div>
          )}
        </div>
        {compact ? null : (
          <div className={styles.card}>
            <p className={styles.small}>{tp('pic.publicPage')}</p>
            <p className={styles.heading}>{tp('pic.statusTitle')}</p>
            <p className={styles.statusBanner}>{t('status.overall.operational')}</p>
            <p className={styles.title}>{tp('pic.monitorWebsite')}</p>
            <Bars />
            <p className={styles.title}>{tp('pic.monitorBackup')}</p>
            <Bars />
            <p className={styles.small}>{tp('pic.days')}</p>
          </div>
        )}
      </div>
    </ExampleFrame>
  );
}
