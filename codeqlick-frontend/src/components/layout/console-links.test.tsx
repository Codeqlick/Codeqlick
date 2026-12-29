import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';

const catalogues = { en, es } as const;

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace?: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      ...(namespace ? { namespace: namespace as never } : {}),
    }),
}));
vi.mock('./AppMenu', () => ({
  APP_MESSAGES: { cloud: 'Cloud', meetings: 'Meetings' },
  AppMenu: () => null,
}));
// A client-side link, which the tests tell apart from a plain one by its marker.
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href} data-client-link="">
      {children}
    </a>
  ),
  usePathname: () => '/es/docs',
}));
// The language switch may stay a client link.
vi.mock('./LocaleSwitcher', () => ({ LocaleSwitcher: () => null }));

const { AppHeader } = await import('./AppHeader');
const { SiteHeader } = await import('./SiteHeader');
const { SiteFooter } = await import('./SiteFooter');
const { NotFoundContent } = await import('@/app/[locale]/(site)/NotFoundContent');

const config = {
  sections: [],
  footer: [],
  signInHref: '/login',
  registerHref: '/register',
  profile: null,
};

/**
 * Between the console and the website a link is a plain `<a>` (a full page load), because a
 * document keeps the policy it was loaded with (architecture 6.3.1).
 */
describe('links from the console to the website', () => {
  it('the logo of the console’s header is a plain link to the home page', async () => {
    const html = renderToStaticMarkup(
      await AppHeader({ app: 'cloud', locale: 'es', config, user: null }),
    );
    expect(html).toContain('href="/es"');
    expect(html).not.toContain('data-client-link');
    // The `cloud` wordmark is gone: the console is just Codeqlick.
    expect(html).not.toContain('brandApp');
    expect(html).not.toMatch(/>cloud</i);
  });

  it('the other apps’ logo keeps going to their own home', async () => {
    const html = renderToStaticMarkup(
      await AppHeader({ app: 'meetings', locale: 'es', config, user: null }),
    );
    expect(html).toContain('data-client-link');
  });

  it('the not-found page in the console’s frame leads to the website with a plain link', async () => {
    const plain = renderToStaticMarkup(
      await NotFoundContent({ locale: 'en', inApp: true, homeHref: '/en' }),
    );
    expect(plain).toContain('href="/en"');
    expect(plain).not.toContain('data-client-link');
    // Anywhere else it is as it was.
    const other = renderToStaticMarkup(await NotFoundContent({ locale: 'en', inApp: true }));
    expect(other).toContain('data-client-link');
  });
});

/** The other way round: the website's frame inside the platform's own pages (docs, terms, report). */
describe('links from the platform’s public pages to the website', () => {
  it('the header and the footer are plain links to full addresses, with the locale', async () => {
    const html = renderToStaticMarkup(
      <>
        {await SiteHeader({ locale: 'es', plain: true })}
        {await SiteFooter({ locale: 'es', plain: true })}
      </>,
    );
    expect(html).not.toContain('data-client-link');
    for (const path of ['/es', '/es/apps', '/es/blog', '/es/about', '/es/security', '/es/login']) {
      expect(html, path).toContain(`href="${path}"`);
    }
  });

  it('on the website itself they stay client links, but the terms and the report form are plain', async () => {
    const header = renderToStaticMarkup(await SiteHeader({ locale: 'es' }));
    expect(header).toContain('data-client-link');
    const footer = renderToStaticMarkup(await SiteFooter({ locale: 'es' }));
    expect(footer).toContain('data-client-link');
    for (const path of ['/es/terms-of-use', '/es/report']) {
      expect(footer).toMatch(new RegExp(`<a href="${path}"(?! data-client-link)`));
    }
  });
});
