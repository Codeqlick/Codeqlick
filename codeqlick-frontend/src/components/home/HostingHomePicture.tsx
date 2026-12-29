import { getTranslations } from 'next-intl/server';
import { ExampleFrame } from '@/components/products/ExampleFrame';
import pictures from '@/components/products/pictures.module.css';
import type { AppLocale } from '@/i18n/routing';
import styles from './HostingHomePicture.module.css';

/**
 * Hosting's picture on the home page, different from the first one: a teammate's comment on one
 * page of a preview deployment, as the console's Comments tab shows it.
 */
export async function HostingHomePicture({ locale }: { locale: AppLocale }) {
  const [tc, tp, tl] = await Promise.all([
    getTranslations({ locale, namespace: 'Cloud.comments' }),
    getTranslations({ locale, namespace: 'Products' }),
    getTranslations({ locale, namespace: 'Landing.products.items.hosting' }),
  ]);
  return (
    <ExampleFrame crumb={tc('title')} example={tp('pic.example')}>
      <div className={styles.thread}>
        <p className={pictures.title}>
          <span className={pictures.mono}>e5f6a7b8</span>
          <span className={`${pictures.mono} ${pictures.small}`}>/</span>
          <span className={pictures.badge}>{tc('device.desktop')}</span>
          <span className={`${pictures.badge} ${pictures.ok}`}>{tc('openBadge')}</span>
        </p>
        <p className={pictures.small}>
          <b>{tp('pic.formAda')}</b>
        </p>
        <p>{tl('comment')}</p>
        <p className={pictures.actions}>
          <span className={pictures.button}>{tc('openOnPreview')}</span>
          <span className={pictures.button}>{tc('reply')}</span>
        </p>
      </div>
    </ExampleFrame>
  );
}
