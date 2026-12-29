import { getTranslations } from 'next-intl/server';
import { Markdown } from '@/components/markdown/Markdown';
import { JsonLd } from '@/components/seo/JsonLd';
import { Button } from '@/components/ui/Button';
import { ProductPicture } from '@/components/products/ProductPicture';
import {
  EXTRA_LIMITS,
  fillSnippet,
  productBySlug,
  productPath,
  type ProductDef,
} from '@/content/products';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type { CloudPlanOffer } from '@/lib/api/cloud';
import { formatBytes } from '@/lib/cloud';
import { env } from '@/lib/env';
import { productDocsHref } from '@/lib/product-docs';
import { absoluteUrl } from '@/lib/seo';
import { pricingHref, signUpHref } from '@/lib/site';
import styles from './ProductPage.module.css';

type Point = { title: string; text: string };
type Question = { q: string; a: string };

/** Bytes limits are shown as sizes, the others as numbers. */
const BYTES = new Set([
  'storageBytesPerTeam',
  'deploymentBytes',
  'databaseBytes',
  'bucketBytes',
  'kvBytesPerProject',
  'uploadBytes',
]);

const isExtra = (key: string): key is (typeof EXTRA_LIMITS)[number] =>
  (EXTRA_LIMITS as readonly string[]).includes(key);

const FENCE: Record<ProductDef['slug'], string> = {
  hosting: 'sh',
  databases: 'sh',
  storage: 'js',
  forms: 'html',
  analytics: 'html',
  monitoring: 'sh',
};

/**
 * One product's page (architecture 6.2): what it is for, a picture of it, what it does, how it is
 * used, its limits from the public offer, what to know, questions, related products, the call to
 * action. Every part is read from `content/products.ts` and `Products.items.<slug>`.
 */
export async function ProductPage({
  product,
  locale,
  offer,
}: {
  product: ProductDef;
  locale: AppLocale;
  offer: CloudPlanOffer | null;
}) {
  const [t, tp, tl, tm] = await Promise.all([
    getTranslations({ locale, namespace: 'Products' }),
    getTranslations({ locale, namespace: `Products.items.${product.slug}` }),
    getTranslations({ locale, namespace: 'Cloud.plan' }),
    getTranslations({ locale, namespace: 'Markdown' }),
  ]);
  const points = tp.raw('points') as Point[];
  const faq = tp.raw('faq') as Question[];
  const good = tp.raw('good') as string[];
  const code = fillSnippet(tp.raw('code') as string, {
    domain: env.CLOUD_HOSTING_DOMAIN,
    api: env.PUBLIC_API_URL,
  });
  const number = new Intl.NumberFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
    useGrouping: 'always',
  });
  const limit = (plan: 'FREE' | 'PRO', key: ProductDef['limits'][number]) => {
    const amount = offer?.limits[plan][key];
    if (amount === undefined || amount === null) return null;
    return BYTES.has(key) ? formatBytes(amount, locale) : number.format(amount);
  };
  // A limit the offer lacks is left out, never written by hand.
  const limits = product.limits
    .map((key) => ({ key, free: limit('FREE', key), pro: limit('PRO', key) }))
    .filter((row) => row.free !== null && row.pro !== null);
  const url = absoluteUrl(`/${locale}${productPath(product.slug)}`);
  const name = tp('name');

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
            { '@type': 'ListItem', position: 3, name, item: url },
          ],
        }}
      />
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: faq.map((item) => ({
            '@type': 'Question',
            name: item.q,
            acceptedAnswer: { '@type': 'Answer', text: item.a },
          })),
        }}
      />
      <header className={`wrap ${styles.hero}`}>
        <nav aria-label={t('breadcrumbLabel')}>
          <ol className={styles.crumbs}>
            <li>
              <Link href="/products">{t('breadcrumbRoot')}</Link>
            </li>
            <li aria-current="page">{name}</li>
          </ol>
        </nav>
        <h1 className={styles.title}>{tp('title')}</h1>
        <p className={styles.lead}>{tp('lead')}</p>
        <div className={styles.buttons}>
          <Button href={signUpHref(locale)} external data-umami-event="cta-product-signup">
            {t('startFree')}
          </Button>
          <Button href={productDocsHref(product, locale)} external variant="outline">
            {t('docsCta')}
          </Button>
        </div>
      </header>

      <section className={styles.stage} aria-label={name}>
        <div className="wrap">
          <figure className={styles.figure}>
            <ProductPicture
              slug={product.slug}
              locale={locale}
              domain={env.CLOUD_HOSTING_DOMAIN}
              free={offer?.limits.FREE}
            />
            <figcaption className="visually-hidden">{tp('picture')}</figcaption>
          </figure>
        </div>
      </section>

      <section className={`wrap ${styles.section}`} aria-labelledby="what">
        <h2 id="what" className={styles.sectionTitle}>
          {t('whatTitle')}
        </h2>
        <ul className={styles.points}>
          {points.map((point) => (
            <li key={point.title} className={styles.point}>
              <h3 className={styles.pointTitle}>{point.title}</h3>
              <p className={styles.pointText}>{point.text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className={`wrap ${styles.section}`} aria-labelledby="use">
        <div className={styles.use}>
          <div className={styles.useText}>
            <h2 id="use" className={styles.sectionTitle}>
              {tp('useTitle')}
            </h2>
            <p className={styles.note}>{tp('useLead')}</p>
            <p className={styles.note}>{tp('useNote')}</p>
            <a className={styles.link} href={productDocsHref(product, locale)}>
              {t('docsLink', { section: tp('docsSection') })}
            </a>
          </div>
          <div className={styles.codeWrap}>
            <Markdown
              copyCode={{ copy: tm('copy'), copied: tm('copied'), failed: tm('copyFailed') }}
            >
              {`\`\`\`${FENCE[product.slug]}\n${code}\n\`\`\``}
            </Markdown>
          </div>
        </div>
      </section>

      <section className={`wrap ${styles.section}`} aria-labelledby="limits">
        <h2 id="limits" className={styles.sectionTitle}>
          {t('limitsTitle')}
        </h2>
        {limits.length > 0 ? (
          <>
            <p className={styles.note}>{t('limitsLead')}</p>
            <table className={styles.limitsTable} aria-labelledby="limits">
              <thead>
                <tr>
                  <th scope="col">{t('limitsName')}</th>
                  <th scope="col">{t('limitsFree')}</th>
                  <th scope="col">{t('limitsPro')}</th>
                </tr>
              </thead>
              <tbody>
                {limits.map((row) => (
                  <tr key={row.key}>
                    <th scope="row">
                      {isExtra(row.key) ? t(`limitLabels.${row.key}`) : tl(`limits.${row.key}`)}
                    </th>
                    <td>{row.free}</td>
                    <td>{row.pro}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : (
          <p className={styles.note}>{t('limitsOff')}</p>
        )}
        <p className={styles.atLimit}>
          <strong>{t('atLimitTitle')}</strong> {tp('atLimit')}
        </p>
        {limits.length > 0 ? (
          <a className={styles.link} href={pricingHref(locale)}>
            {t('limitsPricing')}
          </a>
        ) : (
          <a className={styles.link} href={productDocsHref(product, locale)}>
            {t('docsLink', { section: tp('docsSection') })}
          </a>
        )}
      </section>

      <section className={`wrap ${styles.section}`} aria-labelledby="good">
        <div className={styles.good}>
          <h2 id="good">{tp('goodTitle')}</h2>
          {good.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      </section>

      <section className={`wrap ${styles.section}`} aria-labelledby="faq">
        <h2 id="faq" className={styles.sectionTitle}>
          {t('faqTitle')}
        </h2>
        <div className={styles.faq}>
          {faq.map((item) => (
            <details key={item.q}>
              <summary>{item.q}</summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
      </section>

      <section className={`wrap ${styles.section}`} aria-labelledby="related">
        <h2 id="related" className={styles.sectionTitle}>
          {t('relatedTitle')}
        </h2>
        <ul className={styles.related}>
          {product.related.map((slug) => {
            const other = productBySlug(slug);
            if (!other) return null;
            return (
              <li key={slug}>
                <Link href={productPath(slug)} className={styles.relatedLink}>
                  <span className={styles.relatedName}>{t(`items.${slug}.name`)}</span>
                  <span className={styles.relatedLine}>{t(`items.${slug}.line`)}</span>
                  <span className={styles.relatedGo}>
                    {t('relatedCta', { name: t(`items.${slug}.name`) })}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      <section className={styles.end} aria-labelledby="end">
        <div className={`wrap ${styles.endInner}`}>
          <h2 id="end" className={styles.endTitle}>
            {t('ctaTitle')}
          </h2>
          <p className={styles.endBody}>{t('ctaBody')}</p>
          <div className={styles.endButtons}>
            <Button href={signUpHref(locale)} external data-umami-event="cta-product-signup">
              {t('startFree')}
            </Button>
            <Button
              href={productDocsHref(product, locale)}
              external
              variant="outline"
              className={styles.onInk}
            >
              {t('docsCta')}
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}
