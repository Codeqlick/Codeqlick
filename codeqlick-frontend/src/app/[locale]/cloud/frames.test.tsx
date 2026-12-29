import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppFrame } from '@/components/layout/AppFrame';
import { SiteFrame } from '@/components/layout/SiteFrame';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
  setRequestLocale: () => undefined,
}));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: async () => null }));
vi.mock('@/components/layout/SiteHeader', () => ({
  SiteHeader: () => <header data-frame="site-header" />,
}));
vi.mock('@/components/layout/SiteFooter', () => ({
  SiteFooter: () => <footer data-frame="site-footer" />,
}));
vi.mock('@/components/layout/AppHeader', () => ({
  AppHeader: () => <header data-frame="app-header" />,
}));
vi.mock('@/components/layout/AppFooter', () => ({
  AppFooter: () => <footer data-frame="app-footer" />,
}));

import ConsoleFrameLayout from './(console)/layout';
import PlatformPublicLayout from './(public)/layout';

const params = Promise.resolve({ locale: 'es' });

describe("one frame per kind of page on the platform's folder (architecture 6.3.1)", () => {
  it('gives the documentation, terms and report form the website frame', async () => {
    const element = await PlatformPublicLayout({ children: <p>page</p>, params });
    expect(element.type).toBe(SiteFrame);
    const html = renderToStaticMarkup(await SiteFrame(element.props));
    expect(html).toContain('data-frame="site-header"');
    expect(html).toContain('data-frame="site-footer"');
    expect(html).toContain('<main id="main">');
    expect(html).toContain('href="#main"');
    expect(html).not.toContain('app-header');
  });

  it('keeps the console frame for the console and the rest, without the website header', async () => {
    const element = await ConsoleFrameLayout({ children: <p>page</p>, params });
    expect(element.type).toBe(AppFrame);
    const html = renderToStaticMarkup(
      <>
        {element.props.header}
        {element.props.footer}
      </>,
    );
    expect(html).toContain('data-frame="app-header"');
    expect(html).toContain('data-frame="app-footer"');
    expect(html).not.toContain('site-header');
  });
});
