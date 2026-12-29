import type { PlanRow } from '@/app/[locale]/cloud/PlanTable';

/**
 * The platform's products, one page each (architecture 6.2, "The product pages"). The list holds
 * what is not text: the address, which part of the documentation it links to, which limits of
 * the public offer it shows, what it pairs with and how many points and questions its texts have
 * in `Products.items.<slug>` (both languages; a test fails when any part is missing).
 */
export const PRODUCT_SLUGS = [
  'hosting',
  'databases',
  'storage',
  'forms',
  'analytics',
  'monitoring',
] as const;
export type ProductSlug = (typeof PRODUCT_SLUGS)[number];

/** Limits of the offer that the plan table doesn't list; their labels are in `Products.limitLabels`. */
export const EXTRA_LIMITS = [
  'uploadBytes',
  'bucketObjects',
  'publicBucketsPerProject',
  'formsPerProject',
] as const;

/** A limit of the public offer: a row of the plan table, or one of the extra ones. */
export type ProductLimit = PlanRow | (typeof EXTRA_LIMITS)[number];

export type ProductDef = {
  slug: ProductSlug;
  /** The heading of the documentation page the product links to (its anchor, per language). */
  docs: { en: string; es: string };
  /** How many points ("What you get") and questions its texts have. */
  points: number;
  faq: number;
  /** Limits shown from the public offer; a limit the offer lacks is left out. */
  limits: readonly ProductLimit[];
  related: readonly ProductSlug[];
};

export const PRODUCTS: readonly ProductDef[] = [
  {
    slug: 'hosting',
    docs: { en: 'deployments-and-previews', es: 'despliegues-y-vistas-previas' },
    points: 6,
    faq: 4,
    limits: [
      'projectsPerTeam',
      'storageBytesPerTeam',
      'deploymentBytes',
      'uploadBytes',
      'domainsPerProject',
      'buildsPerMonth',
      'buildMinutes',
    ],
    related: ['databases', 'forms', 'monitoring'],
  },
  {
    slug: 'databases',
    docs: { en: 'databases', es: 'bases-de-datos' },
    points: 6,
    faq: 4,
    limits: ['databasesPerProject', 'databaseBytes', 'kvKeysPerProject', 'kvBytesPerProject'],
    related: ['hosting', 'storage'],
  },
  {
    slug: 'storage',
    docs: { en: 'file-storage', es: 'almacenamiento-de-archivos' },
    points: 6,
    faq: 4,
    limits: ['bucketsPerProject', 'bucketBytes', 'bucketObjects', 'publicBucketsPerProject'],
    related: ['hosting', 'databases', 'forms'],
  },
  {
    slug: 'forms',
    docs: { en: 'forms', es: 'formularios' },
    points: 6,
    faq: 4,
    limits: ['formsPerProject', 'formSubmissionsPerMonth'],
    related: ['hosting', 'analytics', 'monitoring'],
  },
  {
    slug: 'analytics',
    docs: { en: 'web-analytics', es: 'analitica-web' },
    points: 6,
    faq: 5,
    limits: ['analyticsEventsPerMonth'],
    related: ['hosting', 'forms', 'monitoring'],
  },
  {
    slug: 'monitoring',
    docs: { en: 'monitors-and-status-page', es: 'monitores-y-pagina-de-estado' },
    points: 6,
    faq: 4,
    limits: ['monitorsPerTeam'],
    related: ['hosting', 'analytics'],
  },
];

export function productBySlug(slug: string): ProductDef | undefined {
  return PRODUCTS.find((product) => product.slug === slug);
}

/** The path of a product's page without the locale. */
export const productPath = (slug: ProductSlug) => `/products/${slug}`;

/** The documentation's address for a product: the page and the heading's anchor. */
export function productDocsPath(product: ProductDef, locale: 'en' | 'es'): string {
  return `/${locale}/docs#${product.docs[locale]}`;
}

/** Fills the addresses a snippet of the messages names: `%DOMAIN%` and `%API%`. */
export function fillSnippet(code: string, values: { domain: string; api: string }): string {
  return code.replaceAll('%DOMAIN%', values.domain).replaceAll('%API%', values.api);
}
