'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import { Button } from '@/components/ui/Button';
import styles from '../../(site)/site.module.css';

/**
 * A failure on the documentation, the terms or the report form keeps the website's frame (the
 * layout above this boundary stays), with a plain link home: it is the platform's document.
 */
export default function PlatformPublicError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('Error');
  const locale = useLocale();
  useEffect(() => reportBrowserError(error), [error]);

  return (
    <section className={styles.narrow}>
      <p className="eyebrow">{t('eyebrow')}</p>
      <h1 className={styles.title}>{t('title')}</h1>
      <p className={`lead ${styles.lead}`}>{t('body')}</p>
      <div className={styles.actions}>
        <Button onClick={reset}>{t('retry')}</Button>
        <Button href={`/${locale}`} variant="outline" external>
          {t('home')}
        </Button>
      </div>
    </section>
  );
}
