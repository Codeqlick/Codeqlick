import { getTranslations } from 'next-intl/server';
import styles from '@/components/app/app.module.css';
import type { AppLocale as Locale } from '@/i18n/routing';
import { formatDateTime } from '@/lib/format';

/**
 * "Opted out of follow-up emails on <date>" (decision 156): the person turned the preview
 * follow-up emails off from their link. Read only; nothing here undoes it.
 */
export async function FollowUpOptOutNote({ at, locale }: { at: string | null; locale: Locale }) {
  if (!at) return null;
  const t = await getTranslations({ locale, namespace: 'Admin.leads' });
  return (
    <p className={styles.muted}>{t('followUpsOptedOut', { date: formatDateTime(at, locale) })}</p>
  );
}
