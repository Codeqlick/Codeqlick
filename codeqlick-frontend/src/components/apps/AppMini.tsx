import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import styles from './AppPictures.module.css';

type App = 'menu' | 'citas' | 'meetings';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toLocaleUpperCase())
    .join('');

/**
 * The small picture on each card of `/apps` (architecture 6.2, slice 3): the same example data as
 * the app's own page, much smaller, with the "example data" label. Decoration: the card's heading
 * and text say what it shows.
 */
export async function AppMini({ app, locale }: { app: App; locale: AppLocale }) {
  const [t, tpic] = await Promise.all([
    getTranslations({ locale, namespace: `AppPages.${app}` }),
    getTranslations({ locale, namespace: 'Products.pic' }),
  ]);
  const tag = <span className={styles.miniTag}>{tpic('example')}</span>;

  if (app === 'menu') {
    const tv = await getTranslations({ locale, namespace: 'Menu.view' });
    const items = t.raw('pic.items') as { name: string; price: string }[];
    return (
      <div className={styles.mini} aria-hidden="true">
        {tag}
        <p className={styles.business}>{t('pic.business')}</p>
        <ul className={styles.miniRows}>
          {items.map((item, index) => (
            <li
              key={item.name}
              className={`${styles.miniRow} ${index === 2 ? styles.soldOut : ''}`}
            >
              <span>
                {item.name}
                {index === 2 ? <span className={styles.soldTag}> {tv('soldOut')}</span> : null}
              </span>
              <span className={styles.price}>{item.price}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (app === 'citas') {
    const tp = await getTranslations({ locale, namespace: 'Citas.public' });
    const times = (t.raw('pic.times') as string[]).slice(0, 4);
    const day = new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
      timeZone: 'UTC',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
    return (
      <div className={styles.mini} aria-hidden="true">
        {tag}
        <p className={styles.bookTitle}>{t('pic.service')}</p>
        <div className={styles.days}>
          {[1, 2, 3].map((n) => (
            <span key={n} className={`${styles.day} ${n === 1 ? styles.picked : ''}`}>
              {day.format(new Date(Date.UTC(2027, 2, n)))}
            </span>
          ))}
        </div>
        <p className={styles.legend}>
          {tp('timeQuestion')} <small>{tp('zone', { zone: 'Madrid' })}</small>
        </p>
        <div className={styles.times}>
          {times.map((time, index) => (
            <span key={time} className={`${styles.time} ${index === 2 ? styles.picked : ''}`}>
              {time}
            </span>
          ))}
        </div>
      </div>
    );
  }

  const people = t.raw('pic.people') as string[];
  return (
    <div className={styles.mini} aria-hidden="true">
      {tag}
      <div className={styles.miniTiles}>
        {people.map((name) => (
          <span key={name} className={styles.miniTile}>
            <span className={styles.miniAvatar}>{initials(name)}</span>
          </span>
        ))}
      </div>
      <div className={styles.miniDock}>
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
