import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { MenuView } from '@/components/menu/MenuView';
import { JsonLd } from '@/components/seo/JsonLd';
import { Link } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import { getPublicMenu } from '@/lib/api/menus';
import { buildMenuLabels, menuSeoLinks, type PublicMenu } from '@/lib/menu';
import { menuJsonLd } from '@/lib/menu-jsonld';
import { appPath } from '@/lib/webapp-request';
import { webappOrigin, webappUrl } from '@/lib/webapp-seo';
import styles from '../bare.module.css';

type PageProps = { params: Promise<{ locale: string; slug: string }> };

/** The canonical and hreflang of the menu's page in `locale`. */
const seoLinks = (menu: PublicMenu, locale: 'es' | 'en') =>
  menuSeoLinks(menu, locale, (l) => webappUrl('menu', l, `/${menu.slug}`));

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale: raw, slug } = await params;
  const locale = resolveLocale(raw);
  const result = await getPublicMenu(slug, locale).catch(() => null);
  if (result?.status !== 'found') return { robots: { index: false, follow: false } };
  const { menu } = result;
  const t = await getTranslations({ locale, namespace: 'Menu.view' });
  return {
    title: { absolute: `${menu.businessName} · ${menu.title}` },
    description: menu.intro || menu.address || t('metaDescription', { name: menu.businessName }),
    // Without English one address (the page in the menu's language, where the short link goes);
    // with English each page is its own canonical and both name each other.
    alternates: seoLinks(menu, locale),
    robots: menu.indexable ? { index: true, follow: true } : { index: false, follow: false },
  };
}

/**
 * A menu's public page (architecture 4.20): server-rendered, no JavaScript, no cookies, no
 * third-party anything (the schema.org block is data, not a script). A renamed link goes on to the new one; a missing, paused or suspended
 * menu is one neutral 404.
 */
export default async function PublicMenuPage({ params }: PageProps) {
  const { locale: raw, slug } = await params;
  const locale = resolveLocale(raw);
  const result = await getPublicMenu(slug, locale);
  if (result.status === 'moved') {
    permanentRedirect(await appPath(`/${locale}/menu/${result.slug}`, locale));
  }
  if (result.status === 'missing') notFound();

  const t = await getTranslations({ locale, namespace: 'Menu' });
  const labels = buildMenuLabels((key) => t(key as never));
  const markup = menuJsonLd(result.menu, {
    url: seoLinks(result.menu, locale).canonical,
    origin: webappOrigin('menu'),
  });

  return (
    <main className={styles.page}>
      {markup ? <JsonLd data={markup} /> : null}
      <MenuView
        menu={result.menu}
        labels={labels}
        uiLocale={locale}
        badgeHref={webappOrigin('menu')}
        footer={
          <p className={styles.report}>
            <Link href={`/menu/reportar?menu=${encodeURIComponent(result.menu.slug)}`}>
              {t('view.report')}
            </Link>
          </p>
        }
      />
    </main>
  );
}
