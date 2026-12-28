import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { connection } from 'next/server';
import { BrandSymbol } from '@/components/brand/Symbol';
import { ServiceIcon } from '@/components/content/services';
import { Plans } from '@/components/home/Plans';
import styles from '@/components/home/landing.module.css';
import { JsonLd } from '@/components/seo/JsonLd';
import { Button } from '@/components/ui/Button';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { CLOUD_PRO_TERMS_ANCHOR } from '@/content/legal/anchors';
import { resolveLocale } from '@/i18n/locale';
import { getPublicCloudPlan } from '@/lib/api/cloud';
import { env } from '@/lib/env';
import { absoluteUrl, localeAlternates } from '@/lib/seo';
import { CONTACT_EMAIL, docsHref, signUpHref, SITE_NAME, SOCIAL_LINKS, TAGLINE } from '@/lib/site';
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
const APPS = ['menu', 'citas', 'meetings'] as const;

/** Icon paths (24×24, stroked), like the services'. */
const ICONS = {
  previews: (
    <path d="M6 3v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9" />
  ),
  rollback: <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2" />,
  database: (
    <>
      <ellipse cx="12" cy="5" rx="8" ry="3" />
      <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
    </>
  ),
  storage: <path d="M3 7l2-4h14l2 4v13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 7h18M10 12h4" />,
  domains: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
    </>
  ),
  forms: <path d="M4 4h16v16H4zM8 9h8M8 13h8M8 17h4" />,
  analytics: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  monitors: <path d="M2 12h5l3-8 4 16 3-8h5" />,
} satisfies Record<string, ReactNode>;
const SMALL = ['database', 'storage', 'domains', 'forms', 'analytics', 'monitors'] as const;

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  return { alternates: localeAlternates(locale) };
}

/**
 * codeqlick.com is the platform's home (architecture 6.2, "The home page"): what it does and what
 * it costs. The other apps and the studio come last.
 */
export default async function HomePage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  // Rendered per request, not at build time: the image is built without the API, and that
  // prerender (no prices) would be served until it revalidated. The API call stays cached.
  await connection();
  const [t, ta, offer] = await Promise.all([
    getTranslations({ locale, namespace: 'Landing' }),
    getTranslations({ locale, namespace: 'Apps' }),
    getPublicCloudPlan(),
  ]);
  const signUp = signUpHref(locale);
  const address = `my-site.${env.CLOUD_HOSTING_DOMAIN}`;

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

          <div className={styles.window} aria-hidden="true">
            <div className={styles.windowBody}>
              <div className={styles.bar}>
                <span />
                <span />
                <span />
                <span className={styles.address}>{address}</span>
              </div>
              <div className={styles.panes}>
                <div className={styles.log}>
                  <div>
                    <span className={styles.accent}>$</span> git push origin main
                  </div>
                  <div className={styles.dim}>→ Astro</div>
                  <div className={styles.dim}>→ npm run build</div>
                  <div className={styles.dim}>→ HTTPS</div>
                  <div>
                    <span className={styles.accent}>✓</span> https://{address}
                  </div>
                </div>
                <div className={styles.stages}>
                  {STEPS.map((key) => (
                    <div key={key} className={styles.stage}>
                      {t(`window.${key}`)}
                      <span className={styles.state}>{t(`window.${key}State`)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className={styles.symbol}>
              <BrandSymbol size={48} ringColor="#FFFFFF" />
            </div>
          </div>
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

      <section className={`wrap ${styles.section}`} aria-labelledby="how-title">
        <div className={styles.intro}>
          <h2 id="how-title" className={styles.title}>
            {t('how.title')}
          </h2>
          <p className={styles.lead}>{t('how.lead')}</p>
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
              {t('product.title')}
            </h2>
            <p className={styles.lead}>{t('product.lead')}</p>
          </div>
          <ul className={styles.bento}>
            <li className={`${styles.cell} ${styles.wide}`}>
              <ServiceIcon icon={ICONS.previews} className={styles.cellIcon} />
              <h3 className={styles.cellTitle}>{t('product.previews.title')}</h3>
              <p className={styles.cellBody}>{t('product.previews.body')}</p>
              <div className={styles.rows} aria-hidden="true">
                <div className={styles.row}>
                  <span>main</span>
                  <span className={styles.tag}>{t('product.production')}</span>
                </div>
                <div className={styles.row}>
                  <span>new-header</span>
                  <span className={styles.tag}>{t('product.preview')}</span>
                </div>
              </div>
            </li>
            <li className={`${styles.cell} ${styles.inkCell}`}>
              <ServiceIcon icon={ICONS.rollback} className={styles.cellIcon} />
              <h3 className={styles.cellTitle}>{t('product.rollback.title')}</h3>
              <p className={styles.cellBody}>{t('product.rollback.body')}</p>
              <div className={styles.rows} aria-hidden="true">
                <div className={styles.row}>
                  <span>
                    <span className={styles.accent}>$</span> codeqlick rollback
                  </span>
                </div>
              </div>
            </li>
            {SMALL.map((key) => (
              <li key={key} className={styles.cell}>
                <ServiceIcon icon={ICONS[key]} className={styles.cellIcon} />
                <h3 className={styles.cellTitle}>{t(`product.${key}.title`)}</h3>
                <p className={styles.cellBody}>{t(`product.${key}.body`)}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className={styles.dark} aria-labelledby="cli-title">
        <div className={`wrap ${styles.section} ${styles.split}`}>
          <div className={styles.intro}>
            <h2 id="cli-title" className={styles.title}>
              {t('cli.title')}
            </h2>
            <p className={styles.lead}>{t('cli.lead')}</p>
          </div>
          <pre className={styles.terminal}>
            <span className={styles.accent}>$ </span>npx @codeqlick/cli login{'\n'}
            <span className={styles.accent}>$ </span>npx @codeqlick/cli init{'\n'}
            <span className={styles.accent}>$ </span>npx @codeqlick/cli deploy dist --prod{'\n'}
            <span className={styles.accent}>✓ </span>https://{address}
          </pre>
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
            <Plans offer={offer} locale={locale} signUp={signUp} />
            <p className={styles.links}>
              <a href={`/${locale}/cloud#plans-title`}>{t('pricing.compare')}</a>
              <a href={`/${locale}/cloud/terms-of-use#${CLOUD_PRO_TERMS_ANCHOR[locale]}`}>
                {t('pricing.terms')}
              </a>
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

      <div className={`wrap ${styles.secondary}`}>
        <section className={styles.panel} aria-labelledby="apps-title">
          <h2 id="apps-title" className={styles.panelTitle}>
            {t('apps.title')}
          </h2>
          <ul className={styles.apps}>
            {APPS.map((key) => (
              <li key={key} className={styles.app}>
                <a href={`/${locale}/${key}`} data-umami-event={`cta-home-${key}`}>
                  {ta(`${key}.title`)}
                </a>
                <span>{t(`apps.${key}`)}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className={`${styles.panel} ${styles.blush}`} aria-labelledby="studio-title">
          <h2 id="studio-title" className={styles.panelTitle}>
            {t('studio.title')}
          </h2>
          <p>{t('studio.body')}</p>
          <Button href="/services" variant="outline" data-umami-event="cta-home-studio">
            {t('studio.cta')}
          </Button>
        </section>
      </div>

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
