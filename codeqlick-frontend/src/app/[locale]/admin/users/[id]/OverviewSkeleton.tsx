import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import own from './UserOverview.module.css';

/** What the overview shows while the detail is read: the header and the tabs are already there. */
export async function OverviewSkeleton({ locale }: { locale: AppLocale }) {
  const t = await getTranslations({ locale, namespace: 'Admin.users.detail' });
  return (
    <output className={own.skeleton} aria-busy="true">
      <span className={own.srOnly}>{t('loading')}</span>
      {[0, 1].map((block) => (
        <div key={block} className={own.skeletonBlock} aria-hidden="true">
          <div className={own.skeletonTitle} />
          <div className={own.skeletonLine} />
          <div className={own.skeletonLine} />
          <div className={`${own.skeletonLine} ${own.short}`} />
        </div>
      ))}
    </output>
  );
}
