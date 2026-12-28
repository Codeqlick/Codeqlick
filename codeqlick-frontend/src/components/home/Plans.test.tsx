import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { CloudPlanOffer } from '@/lib/api/cloud';

const catalogues = { en, es } as const;

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
}));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));

const { Plans } = await import('./Plans');

const all = (amount: number) =>
  new Proxy({} as Record<string, number>, { get: () => amount }) as CloudPlanOffer['limits']['PRO'];
const offer: CloudPlanOffer = {
  available: true,
  price: { amount: 900, currency: 'eur', interval: 'month', vatPercent: 21 },
  limits: { FREE: all(3000), PRO: all(20_000) },
};

const render = async (
  locale: 'en' | 'es',
  page: 'home' | 'pricing' = 'home',
  over: Partial<CloudPlanOffer> = {},
) =>
  renderToStaticMarkup(
    await Plans({ offer: { ...offer, ...over }, locale, signUp: '/sign-up', page }),
  ).replace(/\s/g, ' ');

describe('the plans’ cards of the home and pricing pages', () => {
  it('show the API’s price, before and after VAT, and grouped limits in both languages', async () => {
    const spanish = await render('es');
    for (const text of ['0,00 €', '9,00 €', '10,89 € con IVA (21 %)', '>3.000<', '>20.000<']) {
      expect(spanish).toContain(text);
    }
    const english = await render('en');
    for (const text of ['€0.00', '€9.00', '€10.89', '>3,000<', '>20,000<']) {
      expect(english).toContain(text);
    }
  });

  it('show no PRO price when the API gives none', async () => {
    const html = await render('es', 'home', { price: null });
    expect(html).toContain('0,00 €');
    expect(html).not.toMatch(/[1-9]\d*,\d{2} €/);
  });

  it('tell the statistics which page the button is on', async () => {
    expect(await render('en', 'home')).toContain('cta-home-plan-pro');
    const pricing = await render('en', 'pricing');
    expect(pricing).toContain('cta-pricing-plan-free');
    expect(pricing).not.toContain('cta-home');
  });
});
