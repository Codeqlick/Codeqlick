import { getTranslations } from 'next-intl/server';
import { BrandSymbol } from '@/components/brand/Symbol';
import { ExampleFrame } from '@/components/products/ExampleFrame';
import pictures from '@/components/products/pictures.module.css';
import { projectTabs } from '@/components/products/tabs';
import type { AppLocale } from '@/i18n/routing';
import styles from './HeroPicture.module.css';

const STAGES = ['connect', 'publish'] as const;

/**
 * The home page's first picture (architecture 6.2): the console's Deployments page while a push
 * to main goes through the build and production (a push to main has no preview stage). It is
 * drawn in its finished state, so
 * without JavaScript, with reduced motion or before the animation ends nothing is missing; the
 * movement (CSS only, once) only changes colour, opacity and position, never the layout.
 */
export async function HeroPicture({ locale, domain }: { locale: AppLocale; domain: string }) {
  const [t, tl, tp] = await Promise.all([
    getTranslations({ locale, namespace: 'Cloud' }),
    getTranslations({ locale, namespace: 'Landing' }),
    getTranslations({ locale, namespace: 'Products' }),
  ]);
  return (
    <figure className={styles.figure}>
      <div className={styles.stage}>
        <ExampleFrame
          crumb={t('project.tabs.deployments')}
          example={tp('pic.example')}
          tabs={projectTabs(t, 'deployments')}
          tabsFromTablet
        >
          <p className={pictures.terminal}>
            <span className={pictures.prompt}>$ </span>
            {tl('window.push')}
          </p>
          <div className={styles.pipeline}>
            {STAGES.map((key, index) => (
              <div key={key} className={`${styles.step} ${styles[`step${index + 1}`]}`}>
                <span className={styles.stepName}>{tl(`window.${key}`)}</span>
                <span className={styles.stepState}>{tl(`window.${key}State`)}</span>
                <span className={styles.bar} />
              </div>
            ))}
          </div>
          <div className={`${pictures.row} ${styles.fresh}`}>
            <div className={pictures.rowMain}>
              <p className={pictures.title}>
                <span className={pictures.mono}>a1b2c3d4</span>
                <span className={`${pictures.badge} ${pictures.ok}`}>
                  {t('project.productionTag')}
                </span>
                <span>Update the pricing table</span>
              </p>
              <p className={pictures.small}>
                my-site.{domain} · {t('project.files', { count: 42 })}
              </p>
            </div>
            <span className={pictures.button}>{t('deployment.tabs.files')}</span>
          </div>
          <div className={`${pictures.row} ${styles.earlier}`}>
            <div className={pictures.rowMain}>
              <p className={pictures.title}>
                <span className={pictures.mono}>9a4f6b2c</span>
                <span className={pictures.badge}>{t('project.preview')}</span>
                <span>Add the contact page</span>
              </p>
              <p className={pictures.small}>{t('project.files', { count: 38 })}</p>
            </div>
            <span className={pictures.button}>{t('project.promote')}</span>
          </div>
        </ExampleFrame>
        <div className={styles.symbol}>
          <BrandSymbol size={44} ringColor="#FFFFFF" />
        </div>
      </div>
      <figcaption className="visually-hidden">{tl('hero.picture')}</figcaption>
    </figure>
  );
}
