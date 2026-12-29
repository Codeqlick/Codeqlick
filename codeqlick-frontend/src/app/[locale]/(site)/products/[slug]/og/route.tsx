import { getTranslations } from 'next-intl/server';
import { productBySlug } from '@/content/products';
import { resolveLocale } from '@/i18n/locale';
import { env } from '@/lib/env';
import { renderOgImage } from '@/lib/og-image';

/** Social preview image of a product page, drawn with its title. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ locale: string; slug: string }> },
) {
  const { locale: rawLocale, slug } = await params;
  const locale = resolveLocale(rawLocale);
  const product = productBySlug(slug);
  if (!product) return new Response(null, { status: 404 });
  const [t, tp] = await Promise.all([
    getTranslations({ locale, namespace: 'Products' }),
    getTranslations({ locale, namespace: `Products.items.${product.slug}` }),
  ]);
  return renderOgImage({
    eyebrow: `${t('eyebrow')} · ${tp('name')}`,
    title: tp('title'),
    host: new URL(env.SITE_URL).host,
  });
}
