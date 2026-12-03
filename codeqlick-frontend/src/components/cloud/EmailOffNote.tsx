import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { accountUrl } from '@/lib/account-links';
import { anyEmailOff } from '@/lib/email-settings';

/**
 * Under a recipient picker: when someone listed turned the kind off, says their emails won't
 * arrive and links "Your email settings" on the account site (decision 152). Nothing otherwise.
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
  if (!anyEmailOff(members, kind)) return null;
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  return (
    <p className={className}>
      {t('emailSettings.note')}{' '}
      <a href={accountUrl(locale, '/notifications')}>{t('emailSettings.link')}</a>
    </p>
  );
}
