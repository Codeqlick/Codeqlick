import { getTranslations } from 'next-intl/server';
import { ExampleFrame } from '@/components/products/ExampleFrame';
import pictures from '@/components/products/pictures.module.css';
import type { AppLocale } from '@/i18n/routing';
import styles from './HostingHomePicture.module.css';

/**
 * Hosting's picture on the home page, different from the first one: a preview of a branch with a
 * teammate's comment on one of its pages, as the console's Comments tab shows it.
 */
export async function HostingHomePicture({
  locale,
  domain,
}: {
  locale: AppLocale;
  domain: string;
}) {
  const [t, tc, tp, tl] = await Promise.all([
    getTranslations({ locale, namespace: 'Cloud.project' }),
    getTranslations({ locale, namespace: 'Cloud.comments' }),
    getTranslations({ locale, namespace: 'Products' }),
    getTranslations({ locale, namespace: 'Landing.products.items.hosting' }),
  ]);
  return (
    <ExampleFrame crumb={tc('title')} example={tp('pic.example')}>
      <div className={`${pictures.row} ${styles.previewRow}`}>
        <div className={pictures.rowMain}>
          <p className={pictures.title}>
            <span className={pictures.mono}>e5f6a7b8</span>
            <span className={pictures.badge}>{t('preview')}</span>
            <span>Fix the footer links</span>
          </p>
          <p className={pictures.small}>
            {t('branchAddress')}: my-site--b-fix-footer.{domain}
          </p>
        </div>
        <span className={pictures.button}>{t('promote')}</span>
      </div>
      <div className={pictures.card}>
        <p className={pictures.title}>
          <span className={pictures.mono}>/</span>
          <span className={`${pictures.badge} ${pictures.ok}`}>{tc('openBadge')}</span>
        </p>
        <p className={pictures.small}>
          <b>{tp('pic.formAda')}</b> · {tc('device.desktop')}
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
