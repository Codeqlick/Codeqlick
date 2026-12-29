import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { MenuPlanOffer } from '@/lib/menu';
import MenuLandingPage from './page';

const catalogues = { en, es } as const;
const api = vi.hoisted(() => ({ offer: vi.fn(), user: vi.fn() }));

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
}));
vi.mock('@/lib/api/menus', () => ({
  getPublicMenuPlan: api.offer,
  getMenuPlanOffer: async () => null,
  listMenus: async () => ({ items: [], limits: null, plan: 'FREE' }),
  getMenu: async () => null,
}));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: api.user }));
vi.mock('@/lib/env', () => ({
  env: { SITE_URL: 'https://codeqlick.example' },
  legalOwner: { name: 'Owner' },
}));
vi.mock('@/lib/webapp-seo', () => ({
  webappHomeMetadata: () => ({}),
  webappOrigin: () => 'https://menu.codeqlick.example',
}));
// The async parts of the landing have their own tests (components/apps).
vi.mock('@/components/apps/MenuPicture', () => ({
  MenuPicture: () => <div data-picture="menu" />,
}));
vi.mock('@/components/apps/AppLanding', () => ({
  AppLanding: ({ children, paidNote }: { children: React.ReactNode; paidNote?: boolean }) => (
    <div data-landing="menu" data-paid-note={String(paidNote)}>
      {children}
    </div>
  ),
}));
vi.mock('../actions', () => ({ deleteMenuAction: vi.fn(), toggleMenuAction: vi.fn() }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const limits = { categories: 20, itemsPerCategory: 60 };
const offer: MenuPlanOffer = {
  available: true,
  price: { amountCents: 500, currency: 'eur', interval: 'month', vatPercent: 21 },
  limits: {
    FREE: { ...limits, menus: 1, photos: 20, showBadge: true },
    PAID: { ...limits, menus: 5, photos: 60, showBadge: false },
  },
};

const render = async (locale: 'en' | 'es') =>
  renderToStaticMarkup(await MenuLandingPage({ params: Promise.resolve({ locale }) })).replace(
    /\s/g,
    ' ',
  );

beforeEach(() => {
  api.offer.mockReset().mockResolvedValue(offer);
  api.user.mockReset().mockResolvedValue(null);
});

describe('Menu’s landing (architecture 4.20, 3e)', () => {
  it('compares both plans signed out, with the price before and with VAT', async () => {
    const html = await render('es');
    expect(html).toContain(es.Menu.landing.plansTitle);
    expect(html).toContain('5,00 € al mes + IVA');
    expect(html).toContain('6,05 € con IVA (21 %)');
    expect(html).toContain('/es/terms#plan-de-pago-de-menu');
  });

  it('says nothing of plans while the paid one can’t be bought', async () => {
    api.offer.mockResolvedValue(null);
    const html = await render('en');
    expect(html).not.toContain(en.Menu.landing.plansTitle);
    expect(html).not.toContain('<table');
  });

  it('shows the picture and the sections to visitors, and the paid-plan answer only with the offer', async () => {
    let html = await render('es');
    expect(html).toContain('data-picture="menu"');
    expect(html).toContain('data-paid-note="true"');
    api.offer.mockResolvedValue(null);
    html = await render('es');
    expect(html).toContain('data-paid-note="false"');
  });

  it('keeps the signed-in page as it was: no picture, features folded', async () => {
    api.user.mockResolvedValue({ id: 'u1' });
    const html = await render('es');
    expect(html).not.toContain('data-picture');
    expect(html).not.toContain('data-landing');
    expect(html).toContain('<details');
  });

  it('doesn’t repeat it to people signed in', async () => {
    api.user.mockResolvedValue({ id: 'u1' });
    expect(await render('en')).not.toContain(en.Menu.landing.plansTitle);
    expect(api.offer).not.toHaveBeenCalled();
  });
});
