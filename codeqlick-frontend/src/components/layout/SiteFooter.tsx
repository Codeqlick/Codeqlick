import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import type { AppLocale } from '@/i18n/routing';
import { Logo } from '@/components/brand/Logo';
import { Link } from '@/i18n/navigation';
import { legalOwner } from '@/lib/env';
import { absoluteUrl } from '@/lib/seo';
import { CONTACT_EMAIL, consoleHref, docsHref, pricingHref, SOCIAL_LINKS } from '@/lib/site';
import styles from './SiteFooter.module.css';

function NavItems({ items }: { items: { href: string; label: string; raw?: boolean }[] }) {
  return items.map((link) => (
    <li key={link.href}>
      {link.raw ? (
        <a href={link.href} className={styles.link}>
          {link.label}
        </a>
      ) : (
        <Link href={link.href} className={styles.link}>
          {link.label}
        </Link>
      )}
    </li>
  ));
}

function FooterLink({
  href,
  locale,
  plain,
  children,
}: {
  href: string;
  locale: string;
  plain?: boolean;
  children: ReactNode;
}) {
  return plain ? (
    <a href={`/${locale}${href}`} className={styles.link}>
      {children}
    </a>
  ) : (
    <Link href={href} className={styles.link}>
      {children}
    </Link>
  );
}

export async function SiteFooter({ locale, plain }: { locale: AppLocale; plain?: boolean }) {
  const t = await getTranslations({ locale, namespace: 'Footer' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const tn = await getTranslations({ locale, namespace: 'Nav' });
  const tw = await getTranslations({ locale, namespace: 'BasicWebsite' });
  // Server Component: rendered once per request (or per revalidation), never re-rendered.
  // oxlint-disable-next-line react/purity
  const year = new Date().getFullYear();

  // The website's pages: client links, or plain ones (a full page load) in the platform's frame.
  const page = (path: string, label: string) =>
    plain ? { href: `/${locale}${path}`, label, raw: true } : { href: path, label };
  const columns = [
    {
      id: 'platform',
      title: t('platform'),
      links: [
        { href: absoluteUrl(`/${locale}#product`), label: tn('product'), raw: true },
        { href: pricingHref(locale), label: tn('pricing'), raw: true },
        { href: docsHref(locale), label: tn('docs'), raw: true },
        { href: consoleHref(locale), label: tn('console'), raw: true },
        page('/blog', tn('blog')),
      ],
    },
    {
      id: 'more',
      title: t('more'),
      links: [
        { href: `/${locale}/menu`, label: 'Menu', raw: true },
        { href: `/${locale}/citas`, label: 'Citas', raw: true },
        { href: `/${locale}/meetings`, label: 'Meetings', raw: true },
        page('/website-check', t('websiteCheck')),
        page('/security-check', t('securityCheck')),
      ],
    },
    {
      id: 'company',
      title: t('company'),
      links: [
        page('/about', tn('about')),
        page('/contact', tn('contact')),
        page('/services', t('services')),
        page('/basic-website', tw('footerLink')),
        page('/work', tn('work')),
        page('/login', t('login')),
      ],
    },
  ];

  return (
    <footer className={styles.footer}>
      <div className={`wrap ${styles.grid}`}>
        <div className={styles.brand}>
          <Logo href={plain ? `/${locale}` : '/'} plain={plain} label={tc('homeLabel')} />
          <ul className={styles.social} aria-label={t('social')}>
            {SOCIAL_LINKS.map((link) => (
              <li key={link.name}>
                <a
                  className={styles.pill}
                  href={link.href}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {link.name}
                </a>
              </li>
            ))}
          </ul>
          <a href={`mailto:${CONTACT_EMAIL}`} className={styles.email}>
            {CONTACT_EMAIL}
          </a>
        </div>

        {columns.map((column) => (
          <nav key={column.id} className={styles.column} aria-labelledby={`footer-${column.id}`}>
            <h2 id={`footer-${column.id}`} className={styles.heading}>
              {column.title}
            </h2>
            <ul className={styles.links}>
              <NavItems items={column.links} />
            </ul>
          </nav>
        ))}
      </div>

      <div className={`wrap ${styles.bottom}`}>
        <p>{t('copyright', { year })}</p>
        <p className={styles.tagline}>{tc('tagline')}</p>
        <ul className={styles.legal}>
          {legalOwner ? (
            <>
              <li>
                <FooterLink href="/legal" locale={locale} plain={plain}>
                  {t('legal')}
                </FooterLink>
              </li>
              <li>
                <FooterLink href="/privacy" locale={locale} plain={plain}>
                  {t('privacy')}
                </FooterLink>
              </li>
            </>
          ) : null}
          <li>
            <FooterLink href="/security" locale={locale} plain={plain}>
              {t('security')}
            </FooterLink>
          </li>
          <li>
            <a href={`/${locale}/terms-of-use`} className={styles.link}>
              {t('platformTerms')}
            </a>
          </li>
          <li>
            <a href={`/${locale}/report`} className={styles.link}>
              {t('report')}
            </a>
          </li>
        </ul>
      </div>
    </footer>
  );
}
