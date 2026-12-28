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
}));

const { AppHeader } = await import('./AppHeader');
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
