import type { Metadata } from 'next';
import { connection } from 'next/server';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { JsonLd } from '@/components/seo/JsonLd';
import { Button } from '@/components/ui/Button';
import { ProductPicture } from '@/components/products/ProductPicture';
import page from '@/components/products/ProductPage.module.css';
import { PRODUCTS, productPath } from '@/content/products';
import { Link } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import { getPublicCloudPlan } from '@/lib/api/cloud';
import { env } from '@/lib/env';
import { absoluteUrl, pageMetadata } from '@/lib/seo';
import { signUpHref } from '@/lib/site';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Products.index' });
  return pageMetadata({
    locale,
    path: '/products',
    title: t('metaTitle'),
    description: t('metaDescription'),
  });
}

/** The six products of the platform, each with its picture (architecture 6.2). */
export default async function ProductsPage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  await connection();
  const [t, ti, offer] = await Promise.all([
    getTranslations({ locale, namespace: 'Products' }),
    getTranslations({ locale, namespace: 'Products.index' }),
    getPublicCloudPlan(),
  ]);

  return (
    <>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            {
              '@type': 'ListItem',
              position: 1,
              name: 'Codeqlick',
              item: absoluteUrl(`/${locale}`),
            },
            {
              '@type': 'ListItem',
              position: 2,
              name: t('breadcrumbRoot'),
              item: absoluteUrl(`/${locale}/products`),
            },
          ],
        }}
      />
      <header className={`wrap ${page.hero}`}>
        <p className="eyebrow">{t('eyebrow')}</p>
        <h1 className={page.title}>{ti('title')}</h1>
        <p className={page.lead}>{ti('lead')}</p>
        <div className={page.buttons}>
          <Button href={signUpHref(locale)} external data-umami-event="cta-product-signup">
            {t('startFree')}
          </Button>
        </div>
      </header>

      <section className={`wrap ${page.section}`} aria-label={t('menu.label')}>
        <ol className={page.rows}>
          {PRODUCTS.map((product, index) => (
            <li key={product.slug} className={page.rowItem}>
              <div className={page.rowText}>
                <span className={page.rowNum}>{String(index + 1).padStart(2, '0')}</span>
                <h2 className={page.rowName}>{t(`items.${product.slug}.name`)}</h2>
                <p className={page.rowLine}>{t(`items.${product.slug}.line`)}</p>
                <Link href={productPath(product.slug)} className={page.link}>
                  {ti('seeProduct', { name: t(`items.${product.slug}.name`) })}
                </Link>
              </div>
              <div className={page.rowPicture}>
                <ProductPicture
                  slug={product.slug}
                  locale={locale}
                  compact
                  domain={env.CLOUD_HOSTING_DOMAIN}
                  free={offer?.limits.FREE}
                />
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className={page.end} aria-labelledby="end">
        <div className={`wrap ${page.endInner}`}>
          <h2 id="end" className={page.endTitle}>
            {ti('ctaTitle')}
          </h2>
          <p className={page.endBody}>{ti('ctaBody')}</p>
          <div className={page.endButtons}>
            <Button href={signUpHref(locale)} external data-umami-event="cta-product-signup">
              {t('startFree')}
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}
