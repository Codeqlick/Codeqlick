import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { QrMark } from './QrMark';
import type { ExampleItem } from './example';
import styles from './AppPictures.module.css';

/** The allergens of the three example dishes, by the keys of `Menu.allergens`. */
const ALLERGENS = [['gluten', 'eggs'], ['gluten'], ['gluten', 'molluscs']] as const;
/** The last dish is the sold-out one. */
const SOLD_OUT = 2;

/**
 * Menu's picture (architecture 6.2, slice 3): a menu's public page on a phone, with its allergens
 * in words and a sold-out dish, beside the A5 poster with its QR. The words are the page's and the
 * poster's own (`Menu.view`, `Menu.poster`). The QR is a real one of `address`, Menu's own address,
 * so scanning the picture opens Menu.
 */
export async function MenuPicture({ locale, address }: { locale: AppLocale; address: string }) {
  const [t, tv, tposter, tall, tpic] = await Promise.all([
    getTranslations({ locale, namespace: 'AppPages.menu' }),
    getTranslations({ locale, namespace: 'Menu.view' }),
    getTranslations({ locale, namespace: 'Menu.poster' }),
    getTranslations({ locale, namespace: 'Menu.allergens' }),
    getTranslations({ locale, namespace: 'Products.pic' }),
  ]);
  const items = t.raw('pic.items') as ExampleItem[];
  const categories = t.raw('pic.categories') as string[];
  const host = new URL(address).host;
  return (
    <figure className={styles.figure}>
      <div className={styles.stage} aria-hidden="true">
        <span className={styles.exampleTag}>{tpic('example')}</span>
        <div className={styles.menuPair}>
          <div className={styles.phone}>
            <div className={styles.screen}>
              <div>
                <p className={styles.business}>{t('pic.business')}</p>
                <p className={styles.hours}>{t('pic.hours')}</p>
              </div>
              <ul className={styles.chips}>
                {categories.map((name, index) => (
                  <li key={name} className={`${styles.chip} ${index === 1 ? styles.chipOn : ''}`}>
                    {name}
                  </li>
                ))}
              </ul>
              <p className={styles.category}>{t('pic.category')}</p>
              <ul className={styles.items}>
                {items.map((item, index) => (
                  <li
                    key={item.name}
                    className={`${styles.item} ${index === SOLD_OUT ? styles.soldOut : ''}`}
                  >
                    <div className={styles.itemMain}>
                      <p className={styles.itemName}>{item.name}</p>
                      <p className={styles.contains}>
                        {tv('contains')}{' '}
                        {ALLERGENS[index]!.map((key) => tall(key).toLocaleLowerCase(locale)).join(
                          ', ',
                        )}
                      </p>
                      {index === SOLD_OUT ? (
                        <span className={styles.soldTag}>{tv('soldOut')}</span>
                      ) : null}
                    </div>
                    <span className={styles.price}>{item.price}</span>
                  </li>
                ))}
              </ul>
              <p className={styles.fine}>{tv('allergenNote')}</p>
              <p className={styles.made}>{tv('madeWith')}</p>
            </div>
          </div>
          <div className={styles.poster}>
            <p className={styles.posterTitle}>{tposter('scanMenu')}</p>
            <p className={styles.posterName}>{t('pic.business')}</p>
            <QrMark text={address} />
            <p className={styles.posterLink}>{host}</p>
            <p className={styles.fine}>{tposter('madeWith')}</p>
          </div>
        </div>
      </div>
      <figcaption className="visually-hidden">{t('picture')}</figcaption>
    </figure>
  );
}
