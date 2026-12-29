import { getTranslations } from 'next-intl/server';
import { ProductPicture } from '@/components/products/ProductPicture';
import { HostingHomePicture } from './HostingHomePicture';
import { ProductIcon } from './ProductIcon';
import { PRODUCTS, productPath, type ProductSlug } from '@/content/products';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type { CloudPlanOffer } from '@/lib/api/cloud';
import styles from './HomeProducts.module.css';

/** Hosting first and large, then the others in cards of different sizes (never six equal boxes). */
const ORDER: ProductSlug[] = [
  'hosting',
  'databases',
  'forms',
  'storage',
  'analytics',
  'monitoring',
];
const SIZE: Record<ProductSlug, string> = {
  hosting: styles.hosting!,
  databases: styles.half!,
  forms: styles.half!,
  storage: styles.third!,
  analytics: styles.third!,
  monitoring: styles.third!,
};

/**
 * The home page's products (architecture 6.2): each one with a small piece of its picture, one
 * line and a link to its page. The pictures are the product pages' own, in their compact form.
 */
export async function HomeProducts({
  locale,
  domain,
  free,
}: {
  locale: AppLocale;
  domain: string;
  free?: CloudPlanOffer['limits']['FREE'] | null;
}) {
  const [t, tp] = await Promise.all([
    getTranslations({ locale, namespace: 'Landing.products' }),
    getTranslations({ locale, namespace: 'Products' }),
  ]);
  return (
    <ul className={styles.grid}>
      {ORDER.map((slug) => {
        const product = PRODUCTS.find((entry) => entry.slug === slug)!;
        const name = tp(`items.${product.slug}.name`);
        const points = slug === 'hosting' ? (t.raw('items.hosting.points') as string[]) : [];
        return (
          <li key={slug} className={`${styles.card} ${SIZE[slug]}`}>
            <ProductIcon slug={slug} className={styles.icon} />
            <div className={styles.text}>
              <h3 className={styles.name}>{name}</h3>
              <p className={styles.line}>{t(`items.${slug}.line`)}</p>
              {points.length > 0 ? (
                <ul className={styles.points}>
                  {points.map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>
              ) : null}
              <Link
                href={productPath(slug)}
                className={styles.link}
                data-umami-event={`cta-home-product-${slug}`}
              >
                {tp('relatedCta', { name })}
              </Link>
            </div>
            <div className={styles.picture}>
              {slug === 'hosting' ? (
                <HostingHomePicture locale={locale} domain={domain} />
              ) : (
                <ProductPicture slug={slug} locale={locale} domain={domain} free={free} compact />
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
