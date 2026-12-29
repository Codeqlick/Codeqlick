import { getTranslations } from 'next-intl/server';
import { Logo } from '@/components/brand/Logo';
import type { AppLocale } from '@/i18n/routing';
import type { AuthUser } from '@/lib/api/types';
import type { AppMenuConfig } from '@/lib/app-menus';
import type { Webapp } from '@/lib/webapps';
import { APP_MESSAGES, AppMenu } from './AppMenu';
import styles from './AppMenu.module.css';

type AppHeaderProps = {
  app: Webapp;
  locale: AppLocale;
  config: AppMenuConfig;
  /** The signed-in person (the menu's avatar and user card), or null. */
  user: AuthUser | null;
};

/**
 * Every web app's header (decision 107): the Codeqlick logo, the app's wordmark, and on the right the
 * ☰ button of the menu drawer (with the person's avatar when signed in).
 */
export async function AppHeader({ app, locale, config, user }: AppHeaderProps) {
  const intl = await getTranslations({ locale });
  const t = (key: string) => intl(`${APP_MESSAGES[app]}.${key}` as never);
  return (
    <header className={styles.header}>
      <div className={styles.brand}>
        {app === 'cloud' ? (
          // The console and the website are two documents with two policies (architecture 6.3.1):
          // the way to the website's home page is a full page load, not a client-side navigation.
          <Logo href={`/${locale}`} plain size="sm" label={t('homeLabel')} />
        ) : (
          <Logo href={`/${app}`} size="sm" label={t('homeLabel')} />
        )}
        {/* The console has no wordmark of its own: it is Codeqlick (architecture 6.3.1). */}
        {app === 'cloud' ? null : <span className={styles.brandApp}>{t('brand')}</span>}
      </div>
      <div className={styles.actions}>
        <AppMenu app={app} locale={locale} config={config} user={user} />
      </div>
    </header>
  );
}
