import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PRODUCT_SLUGS } from '@/content/products';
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
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock('@/components/products/ProductPicture', () => ({
  ProductPicture: ({ slug, compact }: { slug: string; compact?: boolean }) => (
    <i data-picture={slug} data-compact={compact ? 'yes' : 'no'} />
  ),
}));

const { HomeProducts } = await import('./HomeProducts');

const render = async (locale: 'en' | 'es') =>
  renderToStaticMarkup(await HomeProducts({ locale, domain: 'codeqlick.app' }));

describe('the home page’s products', () => {
  it('opens each of the six from its own card, with its event, and shows a compact picture of it', async () => {
    for (const locale of ['en', 'es'] as const) {
      const html = await render(locale);
      for (const slug of PRODUCT_SLUGS) {
        expect(html, `${locale}/${slug}`).toMatch(
          new RegExp(`href="/products/${slug}"[^>]*data-umami-event="cta-home-product-${slug}"`),
        );
        expect(html, `${locale}/${slug}`).toContain(`data-picture="${slug}" data-compact="yes"`);
      }
      expect(html.match(/<h3/g), locale).toHaveLength(6);
    }
  });

  it('puts hosting first and large, with three facts, and gives each other product one line', async () => {
    for (const locale of ['en', 'es'] as const) {
      const html = await render(locale);
      expect(html.indexOf('/products/hosting'), locale).toBeLessThan(
        html.indexOf('/products/databases'),
      );
      const items = catalogues[locale].Landing.products.items;
      for (const point of items.hosting.points) expect(html, point).toContain(point);
      for (const slug of PRODUCT_SLUGS) expect(html, slug).toContain(items[slug].line);
      // A promise about speed we can't prove isn't made.
      expect(html).not.toMatch(/in a second|en un segundo/i);
    }
  });
});
