import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ProductPage } from '@/components/products/ProductPage';
import { PRODUCT_SLUGS, productBySlug, productPath } from '@/content/products';
import { resolveLocale } from '@/i18n/locale';
import { SITE_LOCALES } from '@/i18n/routing';
import { getPublicCloudPlan } from '@/lib/api/cloud';
import { pageMetadata, shareImage } from '@/lib/seo';

type PageProps = { params: Promise<{ locale: string; slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return SITE_LOCALES.flatMap((locale) => PRODUCT_SLUGS.map((slug) => ({ locale, slug })));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale: raw, slug } = await params;
  const locale = resolveLocale(raw);
  const product = productBySlug(slug);
  if (!product) return {};
  const t = await getTranslations({ locale, namespace: `Products.items.${product.slug}` });
  return pageMetadata({
    locale,
    path: productPath(product.slug),
    title: t('metaTitle'),
    description: t('metaDescription'),
    images: [shareImage(null, `/${locale}${productPath(product.slug)}/og`, t('metaTitle'))],
  });
}

export default async function ProductRoute({ params }: PageProps) {
  const { locale: raw, slug } = await params;
  const locale = resolveLocale(raw);
  setRequestLocale(locale);
  const product = productBySlug(slug);
  if (!product) notFound();
  // Per request, like the pricing page: the limits come only from the API's offer.
  await connection();
  const offer = await getPublicCloudPlan();
  return <ProductPage product={product} locale={locale} offer={offer} />;
}
