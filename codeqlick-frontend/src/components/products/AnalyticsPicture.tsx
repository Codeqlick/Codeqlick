import { getTranslations } from 'next-intl/server';
import { ExampleFrame } from './ExampleFrame';
import styles from './pictures.module.css';
import { projectTabs } from './tabs';
import type { PictureProps } from './types';

/** Thirty days of example page views: a steady week-by-week shape, not a real site's. */
const DAYS = [
  42, 48, 51, 46, 30, 22, 28, 45, 52, 58, 55, 41, 26, 31, 50, 57, 63, 60, 49, 29, 34, 55, 61, 68,
  64, 52, 33, 38, 59, 66,
];

/** The project's Analytics tab: visitors, the visits chart and the top pages and sources. */
export async function AnalyticsPicture({ locale, compact }: PictureProps) {
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  const tp = await getTranslations({ locale, namespace: 'Products' });
  const number = new Intl.NumberFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
    useGrouping: 'always',
  });
  const previous = t('analytics.previous.30d');
  return (
    <ExampleFrame
      crumb={t('project.tabs.analytics')}
      example={tp('pic.example')}
      tabs={projectTabs(t, 'analytics')}
      compact={compact}
    >
      <div className={styles.actions}>
        <span className={`${styles.badge} ${styles.ok}`}>{t('analytics.on')}</span>
        <span className={styles.badge}>{t('analytics.periods.30d')}</span>
      </div>
      {compact ? null : (
        <div className={styles.stats}>
          <div className={styles.stat}>
            <span className={styles.small}>{t('analytics.visitors')}</span>
            <span className={styles.statValue}>{number.format(1240)}</span>
            <span className={styles.small}>
              {t('analytics.changeVs', { value: '+12 %', previous })}
            </span>
          </div>
          <div className={styles.stat}>
            <span className={styles.small}>{t('analytics.pageviews')}</span>
            <span className={styles.statValue}>{number.format(3870)}</span>
            <span className={styles.small}>
              {t('analytics.changeVs', { value: '+8 %', previous })}
            </span>
          </div>
        </div>
      )}
      <svg className={styles.chart} viewBox="0 0 300 50" preserveAspectRatio="none">
        <line className={styles.chartAxis} x1="0" y1="49.5" x2="300" y2="49.5" />
        {DAYS.map((value, index) => (
          <rect
            key={index}
            className={index === DAYS.length - 1 ? styles.chartBar : styles.chartBarSoft}
            x={index * 10 + 1}
            y={48 - value * 0.7}
            width="8"
            height={value * 0.7}
            rx="1.5"
          />
        ))}
      </svg>
      {compact ? null : (
        <div className={styles.split}>
          <div>
            <p className={styles.title}>{t('analytics.pages')}</p>
            <ul className={styles.list}>
              <li>
                <span className={styles.mono}>/</span>
                <span className={styles.num}>{number.format(1520)}</span>
              </li>
              <li>
                <span className={styles.mono}>/pricing</span>
                <span className={styles.num}>{number.format(840)}</span>
              </li>
              <li>
                <span className={styles.mono}>/contact</span>
                <span className={styles.num}>{number.format(410)}</span>
              </li>
            </ul>
          </div>
          <div>
            <p className={styles.title}>{t('analytics.referrers')}</p>
            <ul className={styles.list}>
              <li>
                <span className={styles.mono}>search.example</span>
                <span className={styles.num}>{number.format(520)}</span>
              </li>
              <li>
                <span className={styles.mono}>news.example.org</span>
                <span className={styles.num}>{number.format(190)}</span>
              </li>
              <li>
                <span className={styles.mono}>utm: newsletter</span>
                <span className={styles.num}>{number.format(95)}</span>
              </li>
            </ul>
          </div>
        </div>
      )}
    </ExampleFrame>
  );
}
