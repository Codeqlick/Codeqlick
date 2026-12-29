import { getTranslations } from 'next-intl/server';
import { formatBytes } from '@/lib/cloud';
import { ExampleFrame } from './ExampleFrame';
import styles from './pictures.module.css';
import { projectTabs } from './tabs';
import type { PictureProps } from './types';

const MB = 1024 * 1024;

/** The project's Storage tab: a private bucket with its keys, and a public one with its CORS. */
export async function StoragePicture({ locale, compact, free }: PictureProps) {
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  const tp = await getTranslations({ locale, namespace: 'Products' });
  const max = free?.bucketBytes ?? 0;
  const usage = (bytes: number, count: number) => {
    const used = formatBytes(bytes, locale);
    const size =
      max > 0
        ? tp('pic.of', { used, max: formatBytes(max, locale) })
        : tp('pic.used', { size: used });
    return `${size} · ${tp('pic.objects', { count })}`;
  };
  return (
    <ExampleFrame
      crumb={t('project.tabs.storage')}
      example={tp('pic.example')}
      tabs={projectTabs(t, 'storage')}
      compact={compact}
    >
      <article className={styles.card}>
        <p className={styles.title}>
          <span>my-site-uploads</span>
          <span className={styles.badge}>{tp('pic.bucketPrivate')}</span>
        </p>
        <p className={styles.small}>{usage(180 * MB, 412)}</p>
        {compact ? null : (
          <>
            <p className={styles.small}>{tp('pic.keyLabel')}</p>
            <ul className={styles.list}>
              <li>
                <span className={styles.mono}>server-upload</span>
                <span className={`${styles.badge} ${styles.info}`}>{t('storage.readWrite')}</span>
              </li>
              <li>
                <span className={styles.mono}>reports</span>
                <span className={styles.badge}>{t('storage.readOnly')}</span>
              </li>
            </ul>
          </>
        )}
      </article>
      <article className={styles.card}>
        <p className={styles.title}>
          <span>my-site-images</span>
          <span className={`${styles.badge} ${styles.warn}`}>{t('storage.public.badge')}</span>
        </p>
        <p className={styles.small}>{usage(64 * MB, 96)}</p>
        {compact ? null : (
          <p className={styles.small}>
            {t('storage.cors.title')}: https://my-site.example.com · GET
          </p>
        )}
      </article>
    </ExampleFrame>
  );
}
