import { getTranslations } from 'next-intl/server';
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

export async function SiteFooter({ locale }: { locale: AppLocale }) {
  const t = await getTranslations({ locale, namespace: 'Footer' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const tn = await getTranslations({ locale, namespace: 'Nav' });
  const tw = await getTranslations({ locale, namespace: 'BasicWebsite' });
  // Server Component: rendered once per request (or per revalidation), never re-rendered.
  // oxlint-disable-next-line react/purity
  const year = new Date().getFullYear();

  const columns = [
    {
      id: 'platform',
      title: t('platform'),
      links: [
        { href: absoluteUrl(`/${locale}#product`), label: tn('product'), raw: true },
        { href: pricingHref(locale), label: tn('pricing'), raw: true },
        { href: docsHref(locale), label: tn('docs'), raw: true },
        { href: consoleHref(locale), label: tn('console'), raw: true },
        { href: '/blog', label: tn('blog') },
      ],
    },
    {
      id: 'more',
      title: t('more'),
      links: [
        { href: `/${locale}/menu`, label: 'Menu', raw: true },
        { href: `/${locale}/citas`, label: 'Citas', raw: true },
        { href: `/${locale}/meetings`, label: 'Meetings', raw: true },
        { href: '/website-check', label: t('websiteCheck') },
        { href: '/security-check', label: t('securityCheck') },
      ],
    },
    {
      id: 'company',
      title: t('company'),
      links: [
        { href: '/about', label: tn('about') },
        { href: '/contact', label: tn('contact') },
        { href: '/services', label: t('services') },
        { href: '/basic-website', label: tw('footerLink') },
        { href: '/work', label: tn('work') },
        { href: '/login', label: t('login') },
      ],
    },
  ];

  return (
    <footer className={styles.footer}>
      <div className={`wrap ${styles.grid}`}>
        <div className={styles.brand}>
          <Logo href="/" label={tc('homeLabel')} />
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
                <Link href="/legal" className={styles.link}>
                  {t('legal')}
                </Link>
              </li>
              <li>
                <Link href="/privacy" className={styles.link}>
                  {t('privacy')}
                </Link>
              </li>
            </>
          ) : null}
          <li>
            <Link href="/security" className={styles.link}>
              {t('security')}
            </Link>
          </li>
          <li>
            <Link href="/terms-of-use" className={styles.link}>
              {t('platformTerms')}
            </Link>
          </li>
          <li>
            <Link href="/report" className={styles.link}>
              {t('report')}
            </Link>
          </li>
        </ul>
      </div>
    </footer>
  );
}
