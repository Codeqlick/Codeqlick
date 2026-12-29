import { readFileSync } from 'node:fs';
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
// The three async pictures and the example have their own tests next to them.
vi.mock('@/components/home/HeroPicture', () => ({ HeroPicture: () => <figure data-hero /> }));
vi.mock('@/components/home/HomeProducts', () => ({ HomeProducts: () => <ul data-products /> }));
vi.mock('@/components/home/CodeExample', () => ({ CodeExample: () => <div data-example /> }));
vi.mock('@/lib/env', () => ({
  env: {
    SITE_URL: 'https://codeqlick.com',
    CLOUD_HOSTING_DOMAIN: 'codeqlick.app',
    PUBLIC_API_URL: 'https://api.codeqlick.com/v1',
  },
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

  it('has one h1 and its sections in order: picture, frameworks, steps, products, example, prices, questions', async () => {
    api.offer.mockResolvedValue(offer);
    for (const locale of ['en', 'es'] as const) {
      const html = await render(locale);
      expect(html.match(/<h1[ >]/g), locale).toHaveLength(1);
      const marks = [
        'data-hero',
        'frameworks-title',
        'how-title',
        'data-products',
        'data-example',
        'id="pricing"',
        'faq-title',
        'cta-title',
      ].map((mark) => html.indexOf(mark));
      expect(
        marks.every((position) => position > -1),
        locale,
      ).toBe(true);
      expect(marks, locale).toEqual(marks.toSorted((a, b) => a - b));
      expect(html.replace(/<pre[\s\S]*?<\/pre>/g, ''), locale).not.toMatch(/<[a-z][^>]* style=/);
    }
  });

  it('stops every movement of the first picture under reduced motion', () => {
    const css = readFileSync('src/components/home/HeroPicture.module.css', 'utf8');
    const block = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toMatch(/\.step,\s*\.bar,\s*\.fresh\s*\{\s*animation: none;/);
    // Only paint, opacity and position move: nothing that changes the layout.
    const keyframes = [...css.matchAll(/@keyframes [^{]+\{([\s\S]*?)\n\}/g)]
      .map((m) => m[1])
      .join('');
    expect(keyframes).not.toMatch(/\b(width|height|margin|padding|top|left|right|bottom)\s*:/);
  });

  it('shows in the page, word for word, the questions it gives search engines', async () => {
    api.offer.mockResolvedValue(offer);
    const unescape = (text: string) =>
      text
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/g, "'")
        .replace(/&amp;/g, '&');
    for (const locale of ['en', 'es'] as const) {
      const html = await render(locale);
      const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map(
          (m) =>
            JSON.parse(m[1]!) as {
              '@type': string;
              mainEntity?: { name: string; acceptedAnswer: { text: string } }[];
            },
        )
        .find((data) => data['@type'] === 'FAQPage')!;
      expect(ld.mainEntity, locale).toHaveLength(4);
      const visible = unescape(html);
      for (const item of ld.mainEntity!) {
        expect(visible, `${locale}: ${item.name}`).toContain(
          `<summary>${item.name}</summary><p>${item.acceptedAnswer.text}</p>`,
        );
      }
    }
  });

  it('says what can be hosted and what cannot yet, in the first question', () => {
    expect(catalogues.en.Landing.faq.items[0]!.a).toMatch(
      /servers, functions or apps with a backend/,
    );
    expect(catalogues.es.Landing.faq.items[0]!.a).toMatch(
      /servidores, funciones ni aplicaciones con backend/,
    );
  });

  it('says only what the downloads and the limits really are', () => {
    // 20 is the backend's KEPT_DEPLOYMENTS; the answer names what is stored, not "any deployment".
    const plans = readFileSync('../codeqlick-backend/src/modules/cloud/cloud-plans.ts', 'utf8');
    const kept = /export const KEPT_DEPLOYMENTS = (\d+);/.exec(plans)?.[1];
    expect(kept).toBe('20');
    for (const locale of ['en', 'es'] as const) {
      const items = catalogues[locale].Landing.faq.items;
      expect(items[3]!.a, locale).toContain(`${kept}`);
      expect(items[3]!.a, locale).not.toMatch(/any deployment|cualquier despliegue/i);
      expect(items[2]!.a, locale).not.toMatch(/^Codeqlick (deletes|no borra)/);
    }
    expect(catalogues.en.Landing.faq.items[2]!.a).toMatch(/^Reaching a limit deletes nothing\./);
    expect(catalogues.es.Landing.faq.items[2]!.a).toMatch(/^Llegar a un límite no borra nada\./);
  });
});
