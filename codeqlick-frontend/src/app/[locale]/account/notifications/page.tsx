import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/app/PageHeader';
import styles from '@/components/app/app.module.css';
import { EmailSwitches } from '@/components/account/EmailSwitches';
import { Alert } from '@/components/ui/Alert';
import { resolveLocale } from '@/i18n/locale';
import { accountApps, getPreferences } from '@/lib/api/auth';
import { requireUser } from '@/lib/auth/session';
import { hasSwitches, visibleEmailGroups } from '@/lib/email-settings';
import { setEmailKindAction } from '../actions';

/**
 * Every optional email of the account, app by app (architecture 6.5, decision 152): for every
 * role, a group per app the person uses, a switch per email and, collapsed, what is always sent.
 */
export default async function AccountNotificationsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveLocale((await params).locale);
  await requireUser(locale);
  const t = await getTranslations({ locale, namespace: 'AccountSite' });
  const tc = await getTranslations({ locale, namespace: 'Common' });

  const [preferences, apps] = await Promise.all([
    getPreferences(),
    accountApps()
      .then((result) => result.items)
      .catch(() => null),
  ]);
  if (apps === null) {
    return (
      <div className={styles.stack}>
        <PageHeader title={t('nav.notifications')} lead={t('notifications.lead')} />
        <Alert tone="error">{tc('genericError')}</Alert>
      </div>
    );
  }
  const groups = visibleEmailGroups(apps);

  return (
    <div className={styles.stack}>
      <PageHeader title={t('nav.notifications')} lead={t('notifications.lead')} />
      {groups.length === 0 ? <p className={styles.muted}>{t('notifications.none')}</p> : null}
      {groups.length > 0 && !hasSwitches(groups) ? (
        <p className={styles.muted}>{t('notifications.noneOptional')}</p>
      ) : null}

      {groups.map((group) => (
        <section key={group.id} className={styles.panel} aria-labelledby={`email-${group.id}`}>
          <h2 id={`email-${group.id}`} className={styles.panelTitle}>
            {t(`notifications.groups.${group.id}`)}
          </h2>
          {group.kinds.length > 0 ? (
            <EmailSwitches
              switches={group.kinds.map((kind) => ({
                kind,
                label: t(`notifications.kinds.${kind}.label`),
                hint: t(`notifications.kinds.${kind}.hint`),
                checked: preferences.emails[kind] !== false,
              }))}
              save={setEmailKindAction.bind(null, locale)}
              failed={tc('genericError')}
            />
          ) : null}
          <details className={styles.alwaysSent}>
            <summary>{t('notifications.alwaysTitle')}</summary>
            <p className={styles.muted}>{t('notifications.alwaysLead')}</p>
            <ul>
              {group.always.map((item) => (
                <li key={item}>{t(`notifications.always.${item}`)}</li>
              ))}
            </ul>
          </details>
        </section>
      ))}
    </div>
  );
}
