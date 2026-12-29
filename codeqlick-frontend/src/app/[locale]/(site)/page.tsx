import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { connection } from 'next/server';
import { CodeExample } from '@/components/home/CodeExample';
import { HeroPicture } from '@/components/home/HeroPicture';
import { HomeProducts } from '@/components/home/HomeProducts';
import { Plans } from '@/components/home/Plans';
import styles from '@/components/home/landing.module.css';
import { Faq, type Question } from '@/components/products/Faq';
import { JsonLd } from '@/components/seo/JsonLd';
import { Button } from '@/components/ui/Button';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { CLOUD_PRO_TERMS_ANCHOR } from '@/content/legal/anchors';
import { resolveLocale } from '@/i18n/locale';
import { Link } from '@/i18n/navigation';
import { getPublicCloudPlan } from '@/lib/api/cloud';
import { env } from '@/lib/env';
import { absoluteUrl, localeAlternates } from '@/lib/seo';
import {
  CONTACT_EMAIL,
  docsHref,
  pricingHref,
  signUpHref,
  SITE_NAME,
  SOCIAL_LINKS,
  TAGLINE,
  termsHref,
} from '@/lib/site';
import home from './page.module.css';

/** The frameworks the platform recognises in a repository (`cloud-detect.ts` in the API). */
const FRAMEWORKS = [
  'Astro',
  'Next.js',
  'Vite',
  'React',
  'Nuxt',
  'SvelteKit',
  'Gatsby',
  'Docusaurus',
  'Eleventy',
];
const STEPS = ['connect', 'preview', 'publish'] as const;

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  return { alternates: localeAlternates(locale) };
}

/**
 * codeqlick.com is the platform's home (architecture 6.2, "The home page"): what it does and what
 * it costs, and nothing else. The other apps have their page; the studio is linked in the footer.
 */
export default async function HomePage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  // Rendered per request, not at build time: the image is built without the API, and that
  // prerender (no prices) would be served until it revalidated. The API call stays cached.
  await connection();
  const [t, offer] = await Promise.all([
    getTranslations({ locale, namespace: 'Landing' }),
    getPublicCloudPlan(),
  ]);
  const signUp = signUpHref(locale);
  const domain = env.CLOUD_HOSTING_DOMAIN;
  const faq = t.raw('faq.items') as Question[];

  return (
    <>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'Organization',
          name: SITE_NAME,
          url: absoluteUrl('/'),
          logo: absoluteUrl('/favicon-512.png'),
          slogan: TAGLINE,
          email: CONTACT_EMAIL,
          sameAs: SOCIAL_LINKS.map((link) => link.href),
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

      <section className={styles.hero}>
        <div className={`wrap ${styles.heroInner}`}>
          <h1 className={styles.heroTitle}>{t('hero.title')}</h1>
          <p className={styles.heroLead}>{t('hero.lead')}</p>
          <div className={styles.actions}>
            <Button href={signUp} external size="lg" data-umami-event="cta-home-signup">
              {t('hero.primary')}
            </Button>
            <a
              href={docsHref(locale)}
              className={buttonClassName({ variant: 'outline', size: 'lg' })}
              data-umami-event="cta-home-docs"
            >
              {t('hero.secondary')}
            </a>
          </div>
          <p className={styles.note}>{t('hero.note')}</p>
          <HeroPicture locale={locale} domain={domain} />
        </div>
      </section>

      <section className={styles.band} aria-labelledby="frameworks-title">
        <div className={`wrap ${styles.frameworks}`}>
          <h2 id="frameworks-title" className={styles.frameworksTitle}>
            {t('frameworks')}
          </h2>
          <ul className={styles.names}>
            {FRAMEWORKS.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
          <p className={styles.note}>{t('frameworksNote')}</p>
        </div>
      </section>

      <section className={`wrap ${styles.sectionTight}`} aria-labelledby="how-title">
        <div className={styles.intro}>
          <h2 id="how-title" className={styles.title}>
            {t('how.title')}
          </h2>
          <p className={`${styles.lead} ${styles.leadOptional}`}>{t('how.lead')}</p>
        </div>
        <ol className={home.steps}>
          {STEPS.map((key, index) => (
            <li key={key} className={home.step}>
              <span className={home.stepNumber} aria-hidden="true">
                {String(index + 1).padStart(2, '0')}
              </span>
              <h3 className={home.stepTitle}>{t(`how.${key}.title`)}</h3>
              <p className={home.stepBody}>{t(`how.${key}.body`)}</p>
            </li>
          ))}
        </ol>
      </section>

      <div className={styles.surface}>
        <section id="product" className={`wrap ${styles.section}`} aria-labelledby="product-title">
          <div className={styles.intro}>
            <h2 id="product-title" className={styles.title}>
              {t('products.title')}
            </h2>
            <p className={`${styles.lead} ${styles.leadOptional}`}>{t('products.lead')}</p>
          </div>
          <HomeProducts locale={locale} domain={domain} free={offer?.limits.FREE} />
          <p className={styles.links}>
            <Link href="/products" data-umami-event="cta-home-products">
              {t('products.seeAll')}
            </Link>
          </p>
        </section>
      </div>

      <section className={styles.dark} aria-labelledby="example-title">
        <div className={`wrap ${styles.section}`}>
          <div className={styles.intro}>
            <h2 id="example-title" className={styles.title}>
              {t('example.title')}
            </h2>
            <p className={styles.lead}>{t('example.lead')}</p>
          </div>
          <CodeExample locale={locale} domain={domain} />
        </div>
      </section>

      <section id="pricing" className={`wrap ${styles.section}`} aria-labelledby="pricing-title">
        <div className={styles.intro}>
          <h2 id="pricing-title" className={styles.title}>
            {t('pricing.title')}
          </h2>
          <p className={styles.lead}>{t('pricing.lead')}</p>
        </div>
        {offer ? (
          <>
            <Plans offer={offer} locale={locale} signUp={signUp} page="home" />
            <p className={styles.links}>
              <a href={pricingHref(locale)}>{t('pricing.compare')}</a>
              <a href={termsHref(locale, CLOUD_PRO_TERMS_ANCHOR[locale])}>{t('pricing.terms')}</a>
            </p>
          </>
        ) : (
          <div>
            <Button href={signUp} external data-umami-event="cta-home-plan-free">
              {t('hero.primary')}
            </Button>
          </div>
        )}
      </section>

      <section className={`wrap ${styles.sectionTight}`} aria-labelledby="faq-title">
        <h2 id="faq-title" className={styles.title}>
          {t('faq.title')}
        </h2>
        <Faq items={faq} />
      </section>

      <section className={home.ctaSection} aria-labelledby="cta-title">
        <div className={home.cta}>
          <div className={home.ctaText}>
            <h2 id="cta-title" className={home.ctaTitle}>
              {t('final.title')}
            </h2>
            <p className={home.ctaBody}>{t('final.body')}</p>
          </div>
          <div className={home.ctaActions}>
            <Button
              href={signUp}
              external
              variant="ink"
              size="lg"
              block
              data-umami-event="cta-home-signup-bottom"
            >
              {t('hero.primary')}
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}
