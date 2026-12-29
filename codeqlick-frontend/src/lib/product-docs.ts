import 'server-only';
import { LIMITS_DOCS, productDocsPath, type ProductDef } from '@/content/products';
import { cloudDocsHref } from '@/lib/cloud-docs-url';
import { env } from '@/lib/env';

/**
 * Where a product's "documentation" link goes: the heading of its part on `/docs`; with the
 * public documentation site set up (`CLOUD_DOCS_URL`), that site's home, whose anchors are its own.
 */
export function productDocsHref(product: ProductDef, locale: 'en' | 'es'): string {
  return env.CLOUD_DOCS_URL
    ? cloudDocsHref(env.CLOUD_DOCS_URL, locale)
    : productDocsPath(product, locale);
}

/** Where the numbers of the plans are when the public offer isn't available. */
export function limitsDocsHref(locale: 'en' | 'es'): string {
  return env.CLOUD_DOCS_URL
    ? cloudDocsHref(env.CLOUD_DOCS_URL, locale)
    : `/${locale}/docs#${LIMITS_DOCS[locale]}`;
}
