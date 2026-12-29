import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { Logo } from '@/components/brand/Logo';
import { Button } from '@/components/ui/Button';
import { PRODUCTS, productPath } from '@/content/products';
import { consoleHref, docsHref, pricingHref, signUpHref } from '@/lib/site';
import { LocaleSwitcher } from './LocaleSwitcher';
import { MobileNav } from './MobileNav';
import { NavLinks } from './NavLinks';
import { ProductMenu } from './ProductMenu';
import styles from './SiteHeader.module.css';

export async function SiteHeader({ locale, plain }: { locale: AppLocale; plain?: boolean }) {
  const t = await getTranslations({ locale, namespace: 'Nav' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const tp = await getTranslations({ locale, namespace: 'Products' });

  // `plain`: the website's pages as plain links, with the locale in the address.
  const siteLink = (path: string, label: string) =>
    plain ? { href: `/${locale}${path}`, label, raw: true, current: path } : { href: path, label };
  // The products: a list in the desktop menu and under "Product" in the phone's.
  const products = PRODUCTS.map(({ slug }) => ({
    href: plain ? `/${locale}${productPath(slug)}` : productPath(slug),
    name: tp(`items.${slug}.name`),
    line: tp(`items.${slug}.line`),
    raw: plain,
    current: productPath(slug),
  }));
  const productsHref = plain ? `/${locale}/products` : '/products';
  const productLink = {
    href: productsHref,
    label: t('product'),
    raw: plain,
    current: '/products',
    children: [
      ...products.map(({ href, name, raw, current }) => ({
        href,
        label: name,
        raw,
        current,
        exact: true,
      })),
      {
        href: productsHref,
        label: tp('menu.seeAll'),
        raw: plain,
        current: '/products',
        exact: true,
      },
    ],
  };
  const links = [
    { href: pricingHref(locale), label: t('pricing'), raw: true, current: '/pricing' },
    { href: docsHref(locale), label: t('docs'), raw: true, current: '/docs' },
    siteLink('/apps', t('apps')),
    siteLink('/blog', t('blog')),
  ];
  const signIn = { href: consoleHref(locale), label: t('signIn'), raw: true };

  return (
    <header className={styles.header}>
      <div className={`wrap ${styles.inner}`}>
        <Logo href={plain ? `/${locale}` : '/'} plain={plain} label={tc('homeLabel')} />
        <nav className={styles.nav} aria-label={t('label')}>
          <ProductMenu
            label={t('product')}
            panelLabel={tp('menu.label')}
            href={productsHref}
            seeAll={tp('menu.seeAll')}
            items={products}
            current="/products"
            className={styles.link}
            plain={plain}
          />
          <NavLinks items={links} className={styles.link} />
          <LocaleSwitcher className={styles.desktopOnly} />
          <a
            href={signIn.href}
            className={`${styles.signIn} ${styles.desktopOnly}`}
            data-umami-event="cta-header-signin"
          >
            {signIn.label}
          </a>
          <Button
            href={signUpHref(locale)}
            external
            size="sm"
            className={styles.cta}
            data-umami-event="cta-header-signup"
          >
            {t('startFree')}
          </Button>
          <MobileNav
            labels={{ open: t('openMenu'), close: t('closeMenu'), menu: t('menu') }}
            items={[productLink, ...links, signIn]}
            cta={{ href: signUpHref(locale), label: t('startFree') }}
          />
        </nav>
      </div>
    </header>
  );
}
