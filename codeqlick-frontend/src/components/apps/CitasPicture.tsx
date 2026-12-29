import { getTranslations } from 'next-intl/server';
import { ExampleFrame } from '@/components/products/ExampleFrame';
import pictures from '@/components/products/pictures.module.css';
import type { AppLocale } from '@/i18n/routing';
import { dayFormatter, EXAMPLE_DAYS, weekdayFormatter } from './example';
import styles from './AppPictures.module.css';

const PICKED_DAY = 0;
const PICKED_TIME = 2;

/**
 * Citas's picture (architecture 6.2, slice 3): a booking page as a visitor sees it, with the free
 * days and times of its form (`Citas.public` has the page's own words) and the button to book.
 * Nothing here is a control.
 */
export async function CitasPicture({ locale, host }: { locale: AppLocale; host: string }) {
  const [t, tp, tpic] = await Promise.all([
    getTranslations({ locale, namespace: 'AppPages.citas' }),
    getTranslations({ locale, namespace: 'Citas.public' }),
    getTranslations({ locale, namespace: 'Products.pic' }),
  ]);
  const counts = t.raw('pic.counts') as number[];
  const times = t.raw('pic.times') as string[];
  const day = dayFormatter(locale);
  return (
    <figure className={styles.figure}>
      <div className={styles.stage}>
        <ExampleFrame scope={host} crumb={`${locale}/${t('pic.slug')}`} example={tpic('example')}>
          <div className={styles.book}>
            <p className={styles.bookTitle}>{t('pic.service')}</p>
            <p className={pictures.small}>
              {tp('with', { name: t('pic.owner') })} ·{' '}
              <span className={pictures.badge}>{tp('minutes', { count: 30 })}</span>
            </p>
            <p className={styles.legend}>{tp('dayQuestion')}</p>
            <div className={styles.days}>
              {EXAMPLE_DAYS.map((date, index) => (
                <span
                  key={date.toISOString()}
                  className={`${styles.day} ${index === PICKED_DAY ? styles.picked : ''}`}
                >
                  <span>{day.format(date)}</span>
                  <small>{tp('freeCount', { count: counts[index] ?? 0 })}</small>
                </span>
              ))}
            </div>
            <p className={styles.legend}>
              {tp('timeQuestion')} <small>{tp('zone', { zone: 'Madrid' })}</small>
            </p>
            <div className={styles.times}>
              {times.map((time, index) => (
                <span
                  key={time}
                  className={`${styles.time} ${index === PICKED_TIME ? styles.picked : ''}`}
                >
                  {time}
                </span>
              ))}
            </div>
            <p className={styles.chosen}>
              {tp('chosen', {
                when: `${weekdayFormatter(locale).format(EXAMPLE_DAYS[PICKED_DAY]!)}, ${times[PICKED_TIME] ?? ''}`,
              })}
            </p>
            <div className={styles.fields}>
              <span className={styles.field}>
                <span>{tp('name')}</span>
                <span className={styles.box} />
              </span>
              <span className={styles.field}>
                <span>{tp('email')}</span>
                <span className={styles.box} />
              </span>
            </div>
            <div className={pictures.actions}>
              <span className={`${pictures.button} ${pictures.hot}`}>{tp('book')}</span>
            </div>
          </div>
        </ExampleFrame>
      </div>
      <figcaption className="visually-hidden">{t('picture')}</figcaption>
    </figure>
  );
}
