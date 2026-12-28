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
// An async Server Component: its own tests are the pricing page's and the card's.
vi.mock('@/components/home/Plans', () => ({
  Plans: ({ offer }: { offer: { price: { amount: number } } }) => (
    <p>plans from the API: {offer.price.amount}</p>
  ),
}));
vi.mock('@/lib/env', () => ({
  env: { SITE_URL: 'https://codeqlick.com', CLOUD_HOSTING_DOMAIN: 'codeqlick.app' },
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const { default: HomePage } = await import('./page');

const limits = new Proxy({} as Record<string, number>, { get: () => 1024 ** 3 });
const offer: CloudPlanOffer = {
  available: true,
  price: { amount: 987, currency: 'eur', interval: 'month', vatPercent: 21 },
  limits: { FREE: limits, PRO: limits },
};

const render = async (locale: 'en' | 'es') =>
  renderToStaticMarkup(await HomePage({ params: Promise.resolve({ locale }) }));

describe('the home page and its plans', () => {
  beforeEach(() => api.offer.mockReset());

  it('shows no price and no plan card while the API has no offer, in both languages', async () => {
    // getPublicCloudPlan answers null when the API is down, slow or PRO isn't on sale.
    api.offer.mockResolvedValue(null);
    for (const locale of ['en', 'es'] as const) {
      const html = await render(locale);
      const pricing = html.slice(html.indexOf('id="pricing"'));
      expect(pricing, locale).not.toMatch(/\d+[.,]\d{2}\s*(?:€|EUR)|(?:€|EUR)\s*\d/);
      expect(pricing, locale).not.toContain(`/${locale}/pricing`);
      // The free sign-up is still there, on this same host and as a plain link.
      expect(html, locale).toContain(`href="/${locale}/register?next=/${locale}/console"`);
    }
  });

  it('shows the API’s price, and the links to pricing and the terms, when there is an offer', async () => {
    api.offer.mockResolvedValue(offer);
    const html = await render('en');
    expect(html).toContain('href="/en/pricing"');
    expect(html).toContain('href="/en/terms-of-use#');
    expect(html).toContain('plans from the API: 987');
  });
});
