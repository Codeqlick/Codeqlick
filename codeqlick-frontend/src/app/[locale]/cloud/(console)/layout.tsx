import type { ReactNode } from 'react';
import { setRequestLocale } from 'next-intl/server';
import { AppFooter } from '@/components/layout/AppFooter';
import { AppFrame } from '@/components/layout/AppFrame';
import { AppHeader } from '@/components/layout/AppHeader';
import { resolveLocale } from '@/i18n/locale';
import { cloudMenu } from '@/lib/app-menus';
import { getCurrentUser } from '@/lib/auth/session';
import { cloudDocsUrl } from '@/lib/cloud-docs-url';

/**
 * The console's own frame (on codeqlick.com, architecture 4.13): light colours, no site header.
 * The console, the CLI sign-in, invitations, GitHub's return, a team's status page and the shared
 * analytics report wear it; the documentation, terms and report form wear the website's
 * (`(public)/layout.tsx`, architecture 6.3.1).
 */
export default async function ConsoleFrameLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  const user = await getCurrentUser();
  const docsHref = cloudDocsUrl(locale);
  return (
    <AppFrame
      header={
        <AppHeader
          app="cloud"
          locale={locale}
          config={cloudMenu(locale, { signedIn: Boolean(user) }, docsHref)}
          user={user}
        />
      }
      footer={<AppFooter app="cloud" locale={locale} docsHref={docsHref} />}
    >
      {children}
    </AppFrame>
  );
}
