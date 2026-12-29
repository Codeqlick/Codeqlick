import { getTranslations } from 'next-intl/server';
import { ExampleFrame } from './ExampleFrame';
import styles from './pictures.module.css';
import { projectTabs } from './tabs';
import type { PictureProps } from './types';

/** The project's Deployments tab: the published deployment, a preview and a rollback. */
export async function HostingPicture({ locale, compact, domain }: PictureProps) {
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  const tp = await getTranslations({ locale, namespace: 'Products' });
  return (
    <ExampleFrame
      crumb={t('project.tabs.deployments')}
      example={tp('pic.example')}
      tabs={projectTabs(t, 'deployments')}
      compact={compact}
    >
      {compact ? null : (
        <p className={styles.terminal}>
          <span className={styles.prompt}>$ </span>npx @codeqlick/cli deploy dist --prod
        </p>
      )}
      <div className={styles.row}>
        <div className={styles.rowMain}>
          <p className={styles.title}>
            <span className={styles.mono}>a1b2c3d4</span>
            <span className={`${styles.badge} ${styles.ok}`}>{t('project.productionTag')}</span>
            <span>Update the pricing table</span>
          </p>
          <p className={styles.small}>
            my-site.{domain} · {t('project.files', { count: 42 })} · 7c1e9f3
          </p>
        </div>
        <span className={styles.button}>{t('deployment.tabs.files')}</span>
      </div>
      <div className={styles.row}>
        <div className={styles.rowMain}>
          <p className={styles.title}>
            <span className={styles.mono}>e5f6a7b8</span>
            <span className={styles.badge}>{t('project.preview')}</span>
            <span>Fix the footer links</span>
          </p>
          <p className={styles.small}>
            {t('project.branchAddress')}: my-site--b-fix-footer.{domain}
          </p>
          <p className={styles.small}>{t('project.files', { count: 42 })} · 3d2b8a0</p>
        </div>
        <span className={styles.button}>{t('project.promote')}</span>
      </div>
      {compact ? null : (
        <div className={styles.row}>
          <div className={styles.rowMain}>
            <p className={styles.title}>
              <span className={styles.mono}>c9d0e1f2</span>
              <span className={styles.badge}>{t('project.kept')}</span>
              <span>Add the contact page</span>
            </p>
            <p className={styles.small}>{t('project.files', { count: 38 })} · 9a4f6b2</p>
            <span className={styles.callout}>{tp('pic.rollback')}</span>
          </div>
          <span className={`${styles.button} ${styles.hot}`}>{t('project.promote')}</span>
        </div>
      )}
    </ExampleFrame>
  );
}
