import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { accountUrl } from '@/lib/account-links';
import { anyEmailOff } from '@/lib/email-settings';

/**
 * Under a recipient picker: always links "Your email settings" on the account site, and when
 * someone listed turned the kind off, says their emails won't arrive (decision 152).
 */
export async function EmailOffNote({
  locale,
  members,
  kind,
  className,
}: {
  locale: AppLocale;
  members: ReadonlyArray<{ emailOff?: readonly string[] }>;
  kind: string;
  className?: string;
}) {
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  return (
    <p className={className}>
      {anyEmailOff(members, kind) ? `${t('emailSettings.note')} ` : null}
      <a href={accountUrl(locale, '/notifications')}>{t('emailSettings.link')}</a>
    </p>
  );
}
