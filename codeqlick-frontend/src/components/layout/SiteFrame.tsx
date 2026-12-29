import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import type { AppLocale } from '@/i18n/routing';
import { SiteFooter } from './SiteFooter';
import { SiteHeader } from './SiteHeader';

/**
 * The website's own frame (architecture 6.3.1, "One frame per kind of page"): the skip link, the
 * header, `main#main` and the footer. The public pages of the website and the platform's public
 * pages (documentation, terms, report form) all render through it, so they cannot drift apart.
 * The analytics tracker is not part of it: only the website's own layout adds that.
 */
export async function SiteFrame({
  locale,
  children,
  plain,
}: {
  locale: AppLocale;
  children: ReactNode;
  /**
   * The website's own links (logo, menu, footer) are plain `<a>`, a full page load: for a frame
   * inside the platform's document, whose image policy is stricter than the website's, so a
   * client-side navigation to the website would keep it (architecture 6.3.1). The language
   * switch stays a client link.
   */
  plain?: boolean;
}) {
  const t = await getTranslations({ locale, namespace: 'Common' });
  return (
    <div className="site-shell">
      <a className="skip-link" href="#main">
        {t('skipToContent')}
      </a>
      <SiteHeader locale={locale} plain={plain} />
      <main id="main">{children}</main>
      <SiteFooter locale={locale} plain={plain} />
    </div>
  );
}
