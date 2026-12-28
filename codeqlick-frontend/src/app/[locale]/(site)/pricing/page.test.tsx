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
// An async Server Component, shared with the home page (its own test is the home page's).
vi.mock('@/components/home/Plans', () => ({
  Plans: ({ offer }: { offer: { price: { amount: number } } }) => (
    <p data-plans>plans: {offer.price.amount}</p>
  ),
}));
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
  it('puts the plans’ cards first, then the comparison under its own heading, in both languages', async () => {
    for (const locale of ['en', 'es'] as const) {
      const html = await render(locale);
      const cards = html.indexOf('data-plans');
      const heading = html.indexOf(catalogues[locale].Pricing.compare);
      const table = html.indexOf('<table');
      expect(cards, locale).toBeGreaterThan(-1);
      expect(heading, locale).toBeGreaterThan(cards);
      expect(table, locale).toBeGreaterThan(heading);
      expect(html, locale).toContain('<h2');
      // The price is in the cards: not a row of the table, and no loose line about the console.
      expect(html.slice(table), locale).not.toContain(catalogues[locale].Cloud.plan.priceRow);
      expect(html, locale).not.toMatch(/consola|from the console/);
    }
    expect(await render('es')).toContain('1 GB');
  });

  it('groups thousands the same way in Spanish: 3.000 as well as 20.000', async () => {
    const limits = {
      FREE: new Proxy({} as Record<string, number>, { get: () => 3000 }),
      PRO: new Proxy({} as Record<string, number>, { get: () => 20000 }),
    };
    api.offer.mockResolvedValue({ ...offer, limits });
    const html = await render('es');
    expect(html).toContain('3.000');
    expect(html).toContain('20.000');
    expect(html).not.toMatch(/>3000</);
  });

  it('says so and shows no numbers while there is no offer', async () => {
    api.offer.mockResolvedValue(null);
    for (const locale of ['en', 'es'] as const) {
      const html = await render(locale);
      expect(html).toContain(catalogues[locale].Pricing.unavailable.replaceAll("'", '&#x27;'));
      expect(html).not.toContain('<table');
      expect(html).not.toContain('data-plans');
      expect(html).not.toMatch(/\d+[.,]\d{2}/);
    }
  });

  it('is indexed (the switch is done) and has its own canonical', async () => {
    const metadata = await generateMetadata({ params: Promise.resolve({ locale: 'es' }) });
    expect(metadata.robots).toBeUndefined();
    expect(metadata.alternates?.canonical).toBe('/es/pricing');
  });

  it('has both languages for every text', () => {
    expect(Object.keys(en.Pricing).toSorted()).toEqual(Object.keys(es.Pricing).toSorted());
  });
});
