import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { CloudPlanOffer } from '@/lib/api/cloud';

const catalogues = { en, es } as const;
const api = vi.hoisted(() => ({ offer: vi.fn() }));

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
  setRequestLocale: () => undefined,
}));
vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('@/lib/api/cloud', () => ({ getPublicCloudPlan: api.offer }));
vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://codeqlick.com' } }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const { default: PricingPage, generateMetadata } = await import('./page');

const limits = new Proxy({} as Record<string, number>, { get: () => 1024 ** 3 });
const offer: CloudPlanOffer = {
  available: true,
  price: { amount: 900, currency: 'eur', interval: 'month', vatPercent: 21 },
  limits: { FREE: limits, PRO: limits },
};

const render = async (locale: 'en' | 'es') =>
  renderToStaticMarkup(await PricingPage({ params: Promise.resolve({ locale }) })).replace(
    /\s/g,
    ' ',
  );

beforeEach(() => api.offer.mockReset().mockResolvedValue(offer));

describe('the pricing page (architecture 6.3.1)', () => {
  it('compares both plans with the offer’s limits and price, in both languages', async () => {
    const es = await render('es');
    expect(es).toContain('<table');
    expect(es).toContain('9,00 € al mes + IVA');
    expect(es).toContain('10,89 € con IVA (21 %)');
    expect(es).toContain('1 GB');
    const en = await render('en');
    expect(en).toContain('<table');
    expect(en).toContain('€9.00 a month + VAT');
  });

  it('says so and shows no numbers while there is no offer', async () => {
    api.offer.mockResolvedValue(null);
    for (const locale of ['en', 'es'] as const) {
      const html = await render(locale);
      expect(html).toContain(catalogues[locale].Pricing.unavailable.replaceAll("'", '&#x27;'));
      expect(html).not.toContain('<table');
      expect(html).not.toMatch(/\d+[.,]\d{2}/);
    }
  });

  it('is not indexed until the console’s switch, and has its own canonical', async () => {
    const metadata = await generateMetadata({ params: Promise.resolve({ locale: 'es' }) });
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.alternates?.canonical).toBe('/es/pricing');
  });

  it('has both languages for every text', () => {
    expect(Object.keys(en.Pricing).toSorted()).toEqual(Object.keys(es.Pricing).toSorted());
  });
});
