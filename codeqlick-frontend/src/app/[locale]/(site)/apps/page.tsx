import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { AppMini } from '@/components/apps/AppMini';
import { Badge } from '@/components/ui/Badge';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { resolveLocale } from '@/i18n/locale';
import { pageMetadata } from '@/lib/seo';
import styles from './apps.module.css';

type PageProps = { params: Promise<{ locale: string }> };

/** The apps, in the order of their cards, with the route each one opens on its subdomain. */
const APPS = ['meetings', 'citas', 'menu'] as const;

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Apps' });
  return pageMetadata({
    locale,
    path: '/apps',
    title: t('metaTitle'),
    description: t('metaDescription'),
  });
}

/** Codeqlick's apps beside the platform (architecture 6.3), each opening on its subdomain. */
export default async function AppsPage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'Apps' });

  return (
    <>
      <header className={`wrap ${styles.header}`}>
        <div className={styles.intro}>
          <p className="eyebrow">{t('eyebrow')}</p>
          <h1 className={styles.title}>{t('title')}</h1>
          <p className={styles.lead}>{t('lead')}</p>
        </div>
      </header>

      <section className={`wrap ${styles.list}`} aria-label={t('listLabel')}>
        <ul className={styles.apps}>
          {APPS.map((app) => (
            <li key={app} className={styles.card}>
              <div className={styles.picture}>
                <AppMini app={app} locale={locale} />
              </div>
              <div className={styles.head}>
                <h2 className={styles.name}>{t(`${app}.title`)}</h2>
                <Badge>{t(`${app}.badge`)}</Badge>
              </div>
              <p className={styles.body}>{t(`${app}.body`)}</p>
              <a
                href={`/${locale}/${app}`}
                className={buttonClassName({})}
                data-umami-event={`apps-${app}`}
              >
                {t(`${app}.open`)}
              </a>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
