import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { MenuView } from '@/components/menu/MenuView';
import { JsonLd } from '@/components/seo/JsonLd';
import { Link } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import { getPublicMenu } from '@/lib/api/menus';
import {
  buildMenuLabels,
  menuAddress,
  menuLanguages,
  menuSeoLinks,
  translationParam,
  type MenuPageLang,
  type PublicMenu,
} from '@/lib/menu';
import { menuJsonLd } from '@/lib/menu-jsonld';
import { MENU_WORDS } from '@/lib/menu-words';
import { appPath } from '@/lib/webapp-request';
import { webappOrigin, webappUrl } from '@/lib/webapp-seo';
import styles from '../bare.module.css';

type PageProps = {
  params: Promise<{ locale: string; slug: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
};

/** The canonical and hreflang of the menu's page in `lang`. */
const seoLinks = (menu: PublicMenu, lang: MenuPageLang) =>
  menuSeoLinks(menu, lang, (locale) => webappUrl('menu', locale, `/${menu.slug}`));

/**
 * What the address asks for: the URL's locale and, with `?lang=fr|de`, that translation. `lang` is
 * the page's language: its texts, its own words and its address.
 */
async function request({ params, searchParams }: PageProps) {
  const { locale: raw, slug } = await params;
  const locale = resolveLocale(raw);
  const translation = translationParam((await searchParams).lang);
  return { locale, slug, translation, lang: translation ?? locale };
}

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const { locale, slug, translation, lang } = await request(props);
  const result = await getPublicMenu(slug, lang).catch(() => null);
  if (result?.status !== 'found') return { robots: { index: false, follow: false } };
  const { menu } = result;
  const fallback = translation
    ? MENU_WORDS[translation].metaDescription(menu.businessName)
    : (await getTranslations({ locale, namespace: 'Menu.view' }))('metaDescription', {
        name: menu.businessName,
      });
  return {
    title: { absolute: `${menu.businessName} · ${menu.title}` },
    description: menu.intro || menu.address || fallback,
    // Without translations one address (the page in the menu's language, where the short link
    // goes); with them each language's page is its own canonical and names the others.
    alternates: seoLinks(menu, lang),
    robots: menu.indexable ? { index: true, follow: true } : { index: false, follow: false },
  };
}

/**
 * A menu's public page (architecture 4.20): server-rendered, no JavaScript, no cookies, no
 * third-party anything (the schema.org block is data, not a script). A renamed link goes on to the new one; a missing, paused or suspended
 * menu is one neutral 404.
 */
export default async function PublicMenuPage(props: PageProps) {
  const { locale, slug, translation, lang } = await request(props);
  const result = await getPublicMenu(slug, lang);
  if (result.status === 'moved') {
    const path = await appPath(`/${locale}/menu/${result.slug}`, locale);
    permanentRedirect(translation ? `${path}?lang=${translation}` : path);
  }
  if (result.status === 'missing') notFound();

  const { menu } = result;
  const t = await getTranslations({ locale, namespace: 'Menu' });
  const words = translation ? MENU_WORDS[translation] : null;
  const labels = words ?? buildMenuLabels((key) => t(key as never));
  const markup = menuJsonLd(menu, {
    url: seoLinks(menu, lang).canonical,
    origin: webappOrigin('menu'),
  });

  // The switcher's links are this host's own paths, so they work wherever the page is served.
  const paths = {
    es: await appPath(`/es/menu/${menu.slug}`, 'es'),
    en: await appPath(`/en/menu/${menu.slug}`, 'en'),
  };
  const shown = menu.textsLanguage.toLowerCase();
  const reportLink = `/menu/reportar?menu=${encodeURIComponent(menu.slug)}`;

  return (
    <main className={styles.page}>
      {markup ? <JsonLd data={markup} /> : null}
      <MenuView
        menu={menu}
        labels={labels}
        uiLocale={lang}
        languages={{
          label: words?.languages ?? t('view.languages'),
          links: menuLanguages(menu).map((code) => ({
            lang: code,
            href: menuAddress(code, (to) => paths[to]),
            current: code === shown,
          })),
        }}
        badgeHref={webappOrigin('menu')}
        footer={
          <p className={styles.report}>
            {words ? (
              // A full load: the report form is in the URL's locale, and so is `<html lang>` then.
              <a href={await appPath(`/${locale}${reportLink}`, locale)}>{words.report}</a>
            ) : (
              <Link href={reportLink}>{t('view.report')}</Link>
            )}
          </p>
        }
      />
    </main>
  );
}
