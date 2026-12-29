import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '@/content/products';
import type { CloudPlanOffer } from '@/lib/api/cloud';
import en from '@/messages/en.json';
import es from '@/messages/es.json';

const catalogues = { en, es } as const;

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
}));
vi.mock('@/lib/env', () => ({
  env: {
    SITE_URL: 'https://codeqlick.com',
    CLOUD_HOSTING_DOMAIN: 'codeqlick.app',
    PUBLIC_API_URL: 'https://api.codeqlick.com/v1',
    CLOUD_DOCS_URL: undefined,
  },
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock('@/components/products/ProductPicture', () => ({
  ProductPicture: ({ slug }: { slug: string }) => <div data-picture={slug} />,
}));

const { ProductPage } = await import('./ProductPage');

const MB = 1024 * 1024;
const limits = new Proxy({} as Record<string, number>, { get: () => 5 * MB });
const offer: CloudPlanOffer = {
  available: true,
  price: null,
  limits: { FREE: limits, PRO: limits },
};

const render = async (slug: string, locale: 'en' | 'es', plan: CloudPlanOffer | null) => {
  const product = PRODUCTS.find((entry) => entry.slug === slug)!;
  return renderToStaticMarkup(await ProductPage({ product, locale, offer: plan }));
};

describe('a product page (architecture 6.2)', () => {
  it('has one h1, a picture, the parts in order and both calls to action, in both languages', async () => {
    for (const product of PRODUCTS) {
      for (const locale of ['en', 'es'] as const) {
        const html = await render(product.slug, locale, offer);
        const where = `${locale}/${product.slug}`;
        expect(html.match(/<h1[ >]/g), where).toHaveLength(1);
        expect(html, where).toContain(`data-picture="${product.slug}"`);
        const order = [
          'id="what"',
          'id="use"',
          'id="limits"',
          'id="good"',
          'id="faq"',
          'id="related"',
          'id="end"',
        ].map((id) => html.indexOf(id));
        expect(
          order.every((position) => position > -1),
          where,
        ).toBe(true);
        expect(order, where).toEqual(order.toSorted((a, b) => a - b));
        expect(html, where).toContain('data-umami-event="cta-product-signup"');
        expect(html, where).toContain(`/${locale}/docs#${product.docs[locale]}`);
        expect(html.match(/<details/g), where).toHaveLength(product.faq);
        // The picture has a text for screen readers.
        expect(html, where).toMatch(/<figcaption class="visually-hidden">/);
      }
    }
  });

  it('says it in the page’s data: a breadcrumb and the questions', async () => {
    const html = await render('forms', 'en', offer);
    expect(html).toContain('"@type":"BreadcrumbList"');
    expect(html).toContain('"@type":"FAQPage"');
    expect(html).toContain('https://codeqlick.com/en/products/forms');
  });

  it('shows the limits of the offer, and leaves out those the offer lacks', async () => {
    const some: CloudPlanOffer = {
      ...offer,
      limits: { FREE: { monitorsPerTeam: 7 }, PRO: { monitorsPerTeam: 70 } },
    };
    const html = await render('monitoring', 'en', some);
    expect(html).toContain(catalogues.en.Cloud.plan.limits.monitorsPerTeam);
    expect(html).toMatch(/<td>7<\/td>/);
    expect(html).toMatch(/<td>70<\/td>/);
    // Hosting needs more limits than this offer has: none of them is written by hand.
    const hosting = await render('hosting', 'en', some);
    expect(hosting).not.toContain('<table');
    expect(hosting).toContain(catalogues.en.Products.limitsOff);
  });

  it('without the offer it shows no numbers and points to the documentation’s limits', async () => {
    for (const locale of ['en', 'es'] as const) {
      const html = await render('databases', locale, null);
      expect(html).not.toContain('<table');
      expect(html).toContain(catalogues[locale].Products.limitsOff);
      // The numbers are in the product's own section of the documentation, not on the pricing page.
      const product = PRODUCTS.find((entry) => entry.slug === 'databases')!;
      expect(html).toContain(`/${locale}/docs#${product.docs[locale]}`);
      expect(html).not.toContain(`/${locale}/pricing`);
    }
  });
});
