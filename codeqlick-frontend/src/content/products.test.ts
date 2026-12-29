import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { getOutline } from '@/lib/markdown-outline';
import { cloudDocs } from './cloud-docs';
import {
  EXTRA_LIMITS,
  PRODUCTS,
  PRODUCT_SLUGS,
  fillSnippet,
  productDocsPath,
  productPath,
} from './products';

const catalogues = { en, es } as const;
const LOCALES = ['en', 'es'] as const;
const DOMAIN = 'codeqlick.app';
const API = 'https://api.codeqlick.com/v1';

type Item = {
  name: string;
  line: string;
  metaTitle: string;
  metaDescription: string;
  title: string;
  lead: string;
  picture: string;
  docsSection: string;
  points: { title: string; text: string }[];
  useTitle: string;
  useLead: string;
  useNote: string;
  code: string;
  goodTitle: string;
  good: string[];
  faq: { q: string; a: string }[];
  atLimit: string;
};

const item = (locale: 'en' | 'es', slug: string) =>
  (catalogues[locale].Products.items as Record<string, Item>)[slug]!;

/** Every string of an item, flattened. */
function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (value && typeof value === 'object') return Object.values(value).flatMap(texts);
  return [];
}

describe('the product list (architecture 6.2)', () => {
  it('has the six products, once each, in the page’s order', () => {
    expect(PRODUCTS.map((product) => product.slug)).toEqual([...PRODUCT_SLUGS]);
    expect(new Set(PRODUCT_SLUGS).size).toBe(6);
  });

  it('has every part of every product in both languages, with no empty text', () => {
    for (const locale of LOCALES) {
      expect(Object.keys(catalogues[locale].Products.items).toSorted(), locale).toEqual(
        [...PRODUCT_SLUGS].toSorted(),
      );
      for (const product of PRODUCTS) {
        const data = item(locale, product.slug);
        const where = `${locale}/${product.slug}`;
        for (const key of [
          'name',
          'line',
          'metaTitle',
          'metaDescription',
          'title',
          'lead',
          'picture',
          'docsSection',
          'useTitle',
          'useLead',
          'useNote',
          'code',
          'goodTitle',
          'atLimit',
        ] as const) {
          expect(data[key]?.trim(), `${where} ${key}`).toBeTruthy();
        }
        expect(data.points, where).toHaveLength(product.points);
        expect(data.faq, where).toHaveLength(product.faq);
        expect(data.good.length, where).toBeGreaterThan(0);
        for (const text of texts(data)) expect(text.trim(), where).not.toBe('');
        // A search result's title and description keep to their room.
        expect(data.metaTitle.length, where).toBeLessThanOrEqual(60);
        expect(data.metaDescription.length, where).toBeLessThanOrEqual(200);
      }
    }
  });

  it('has the same shape in English and Spanish', () => {
    const shape = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(shape)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shape(inner)]))
          : typeof value;
    expect(shape(es.Products)).toEqual(shape(en.Products));
  });

  it('links only to products and to headings of the documentation that exist', () => {
    for (const product of PRODUCTS) {
      for (const related of product.related) {
        expect(PRODUCT_SLUGS, `${product.slug} → ${related}`).toContain(related);
        expect(related).not.toBe(product.slug);
      }
      for (const locale of LOCALES) {
        const ids = getOutline(cloudDocs(locale, DOMAIN, API)).flatMap((entry) => [
          entry.id,
          ...entry.children.map((child) => child.id),
        ]);
        expect(ids, `${locale} #${product.docs[locale]}`).toContain(product.docs[locale]);
        expect(productDocsPath(product, locale)).toBe(`/${locale}/docs#${product.docs[locale]}`);
      }
      expect(productPath(product.slug)).toBe(`/products/${product.slug}`);
    }
  });

  it('writes no plan limit by hand: sizes and counts come from the public offer', () => {
    // A size (GB, MB) or a count of a limited thing; "64 KB" and "30 days" are not plan limits.
    const sizes = /\b\d[\d.,]*\s?(GB|MB|TB)\b/i;
    const counts =
      /\b\d[\d.,]*\s+(projects|domains|databases|buckets|monitors|builds|members|proyectos|dominios|bases de datos|monitores|compilaciones|miembros)\b/i;
    for (const locale of LOCALES) {
      for (const product of PRODUCTS) {
        for (const text of texts(item(locale, product.slug))) {
          expect(text, `${locale}/${product.slug}: ${text}`).not.toMatch(sizes);
          expect(text, `${locale}/${product.slug}: ${text}`).not.toMatch(counts);
        }
      }
    }
  });

  it('shows only limits the plan table has', () => {
    const rows: string[] = [...Object.keys(en.Cloud.plan.limits), ...EXTRA_LIMITS];
    for (const product of PRODUCTS) {
      for (const limit of product.limits) expect(rows, `${product.slug} ${limit}`).toContain(limit);
    }
  });

  it('has a label for every limit the plan table does not list', () => {
    for (const locale of LOCALES) {
      const labels = catalogues[locale].Products.limitLabels as Record<string, string>;
      for (const key of EXTRA_LIMITS) expect(labels[key]?.trim(), `${locale} ${key}`).toBeTruthy();
    }
  });

  it('opens each at-limit sentence without repeating the label that comes before it', () => {
    for (const locale of LOCALES) {
      for (const product of PRODUCTS) {
        expect(item(locale, product.slug).atLimit, `${locale}/${product.slug}`).not.toMatch(
          /^(at the limit|al llegar al límite)/i,
        );
      }
    }
  });

  it('copies its snippets from the documentation', () => {
    // Lines each snippet shares with the documentation, as written there.
    const shared: Record<string, string[]> = {
      hosting: [
        'npx @codeqlick/cli login',
        'npx @codeqlick/cli init',
        'npx @codeqlick/cli deploy dist --prod',
      ],
      databases: ['psql "postgresql://cq_…:<password>@pg.codeqlick.app:5432/cq_…?sslmode=require"'],
      storage: ["region: 'garage'", 'forcePathStyle: true'],
      forms: [
        '<form action="https://api.codeqlick.com/v1/cloud/forms/cqf_…" method="POST">',
        '<input name="_gotcha" style="display:none" tabindex="-1" autocomplete="off">',
      ],
      analytics: [
        '<script defer src="https://api.codeqlick.com/v1/cloud/analytics/script.js"></script>',
      ],
      monitoring: [
        'curl -fsS https://api.codeqlick.com/v1/cloud/heartbeats/cqh_…',
        'curl -fsS "https://api.codeqlick.com/v1/cloud/heartbeats/cqh_…?status=fail"',
      ],
    };
    for (const locale of LOCALES) {
      const docs = cloudDocs(locale, DOMAIN, API);
      for (const product of PRODUCTS) {
        const code = fillSnippet(item(locale, product.slug).code, { domain: DOMAIN, api: API });
        expect(code, `${locale}/${product.slug}`).not.toMatch(/%[A-Z]+%/);
        for (const written of shared[product.slug]!) {
          const line = locale === 'es' ? written.replace('<password>', '<contraseña>') : written;
          expect(code, `${locale}/${product.slug} snippet`).toContain(line);
          // The docs write the code's addresses too, apart from the storage endpoint and region.
          if (!['storage', 'hosting'].includes(product.slug) || line.startsWith('npx')) {
            expect(docs, `${locale}/${product.slug} docs`).toContain(line.replace(/^ +/, ''));
          }
        }
      }
    }
    // The storage endpoint is the one the docs name.
    expect(cloudDocs('en', DOMAIN, API)).toContain('https://s3.codeqlick.app');
    expect(fillSnippet(item('en', 'storage').code, { domain: DOMAIN, api: API })).toContain(
      'https://s3.codeqlick.app',
    );
  });

  it('says plainly that hosting has no servers or functions yet', () => {
    expect(item('en', 'hosting').good.join(' ')).toMatch(/no servers, no functions/);
    expect(item('es', 'hosting').good.join(' ')).toMatch(/ni funciones/);
  });

  it('puts only the HTML into the analytics snippet, so pasting it into a page is safe', () => {
    for (const locale of LOCALES) {
      const code = item(locale, 'analytics').code.trim();
      const lines = code.split('\n').filter((line) => line.trim() !== '');
      for (const line of lines) expect(line.trim(), `${locale}: ${line}`).toMatch(/^<.*>$/);
      expect(code).not.toContain('codeqlick.track');
      expect(code).toContain('<script defer src="%API%/cloud/analytics/script.js"></script>');
    }
  });

  it('does not say that the analytics keep no IP address without saying where it is logged', () => {
    for (const locale of LOCALES) {
      const analytics = item(locale, 'analytics');
      const claims = texts(analytics).filter((text) => /\bIP\b/.test(text));
      expect(claims.length).toBeGreaterThan(0);
      // Every claim about the IP says it is about the statistics, and one says where it is logged.
      for (const text of claims)
        expect(text, `${locale}: ${text}`).toMatch(
          /statistic|estadística|access log|registro de acceso/i,
        );
      expect(claims.join(' '), locale).toMatch(/14/);
      // No promise that a cookie banner is never needed.
      expect(texts(analytics).join(' ')).not.toMatch(
        /no (cookie )?banner is needed|sin (aviso|banner)[^.]*necesit|no necesitas/i,
      );
    }
  });

  it('keeps its claims inside the limits of the code', () => {
    for (const locale of LOCALES) {
      const all = (slug: string) => texts(item(locale, slug)).join(' ');
      // The databases' role can't create databases: the good-to-know says so.
      expect(all('databases')).toMatch(/prisma migrate dev/);
      // Forms refuse other sites' posts, they don't flag them.
      expect(texts(item(locale, 'forms').points[2]).join(' ')).not.toMatch(
        /flagged[^.]*other (pages|sites)|marca[^.]*otras (páginas|webs)/i,
      );
      // The monitors run where the sites are, and the page says so.
      expect(item(locale, 'monitoring').good.join(' ')).toMatch(/server|servidor/);
    }
  });
});
