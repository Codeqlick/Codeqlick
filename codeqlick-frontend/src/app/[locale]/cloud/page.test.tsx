import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { CloudPlanOffer } from '@/lib/api/cloud';
import CloudLandingPage from './page';

const catalogues = { en, es } as const;
const api = vi.hoisted(() => ({ offer: vi.fn(), user: vi.fn() }));

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
  setRequestLocale: () => undefined,
}));
vi.mock('@/lib/api/cloud', () => ({ getPublicCloudPlan: api.offer }));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: api.user }));
vi.mock('@/lib/env', () => ({ env: { CLOUD_HOSTING_DOMAIN: 'hosting.example' } }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const limits = new Proxy({} as Record<string, number>, { get: () => 1024 ** 3 });
const offer: CloudPlanOffer = {
  available: true,
  price: { amount: 900, currency: 'eur', interval: 'month', vatPercent: 21 },
  limits: { FREE: limits, PRO: limits },
};

const render = async (locale: 'en' | 'es') =>
  renderToStaticMarkup(await CloudLandingPage({ params: Promise.resolve({ locale }) })).replace(
    /\s/g,
    ' ',
  );

beforeEach(() => {
  api.offer.mockReset().mockResolvedValue(offer);
  api.user.mockReset().mockResolvedValue(null);
});

describe('Cloud’s landing (architecture 4.13)', () => {
  it('compares both plans, with PRO’s price before and with VAT and its terms', async () => {
    const html = await render('es');
    expect(html).toContain('9,00 € al mes + IVA');
    expect(html).toContain('10,89 € con IVA (21 %)');
    expect(html).toContain('/cloud/terms-of-use#plan-pro');
    expect(html).toContain('1 GB');
  });

  it('leaves the plans out while PRO can’t be bought', async () => {
    api.offer.mockResolvedValue(null);
    const html = await render('en');
    expect(html).not.toContain(en.Cloud.landing.plansTitle);
    expect(html).not.toContain('<table');
    expect(html).toContain(en.Cloud.landing.planTitle);
  });

  it('says what Cloud does today in both languages', async () => {
    for (const locale of ['en', 'es'] as const) {
      const html = await render(locale);
      const { publish, services } = catalogues[locale].Cloud.landing;
      for (const { title } of [...publish, ...services]) expect(html).toContain(title);
    }
  });

  it('sends people signed in to their console', async () => {
    api.user.mockResolvedValue({ id: 'u1' });
    const html = await render('en');
    expect(html).toContain('/cloud/console');
    expect(html).not.toContain('/register');
  });
});
