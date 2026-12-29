import { PRODUCT_SLUGS, productPath } from '@/content/products';
import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import { SERVICE_SLUGS } from '@/components/content/services';
import { localSeoPaths } from '@/content/local-seo';
import { SITE_LOCALES } from '@/i18n/routing';
import { listPortfolio } from '@/lib/api/portfolio';
import { listMenuSitemap } from '@/lib/api/menus';
import { listPosts } from '@/lib/api/posts';
import { getCalculator } from '@/lib/api/calculator';
import { getBookingSlots } from '@/lib/api/bookings';
import { env, legalOwner } from '@/lib/env';
import { menuLanguageAddresses, menuLocale } from '@/lib/menu';
import { absoluteUrl } from '@/lib/seo';
import { isStatusHost } from '@/lib/status-host';
import { statusUrl } from '@/lib/status-seo';
import { webappForHost } from '@/lib/webapps';
import { WEBAPP_PUBLIC_PATHS, webappUrl } from '@/lib/webapp-seo';

const STATIC_PATHS = [
  '',
  '/services',
  '/basic-website',
  '/basic-website/request',
  '/website-check',
  '/security-check',
  ...Object.values(SERVICE_SLUGS).map((slug) => `/services/${slug}`),
  // The local service pages and the web design hub (decision 121).
  ...localSeoPaths(),
  '/work',
  '/blog',
  '/about',
  '/apps',
  '/pricing',
  '/products',
  ...PRODUCT_SLUGS.map((slug) => productPath(slug)),
  '/terms-of-use',
  ...(env.CLOUD_DOCS_URL ? [] : ['/docs']),
  '/contact',
  '/security',
  ...(legalOwner ? ['/legal', '/privacy'] : []),
];

/** Slugs of published content; an unreachable API must not break the sitemap (or the build). */
async function contentPaths(): Promise<{ path: string; lastModified?: string }[]> {
  try {
    const [posts, portfolio] = await Promise.all([
      listPosts({ locale: 'en', pageSize: 100 }),
      listPortfolio({ locale: 'en', pageSize: 100 }),
    ]);
    return [
      ...posts.items.map((post) => ({
        path: `/blog/${post.slug}`,
        lastModified: post.contentUpdatedAt ?? post.publishedAt,
      })),
      ...portfolio.items.map((item) => ({
        path: `/work/${item.slug}`,
        lastModified: item.contentUpdatedAt ?? undefined,
      })),
    ];
  } catch {
    return [];
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Generated per request: a build-time sitemap has no API to read the content slugs from.
  await connection();
  const host = (await headers()).get('host');
  // The status host lists its one page in both languages (decision 151); the website's sitemap
  // doesn't list it.
  if (isStatusHost(host)) {
    return SITE_LOCALES.map((locale) => ({
      url: statusUrl(locale),
      changeFrequency: 'hourly' as const,
      priority: 1,
      alternates: {
        languages: Object.fromEntries(SITE_LOCALES.map((l) => [l, statusUrl(l)])),
      },
    }));
  }
  const app = webappForHost(host);
  // Menu's host lists its home and every indexable menu, once, in the menu's own language
  // (architecture 4.20); its translations are alternates of that entry.
  if (app === 'menu') {
    const menus = await listMenuSitemap();
    return [
      ...SITE_LOCALES.map((locale) => ({
        url: webappUrl('menu', locale),
        changeFrequency: 'weekly' as const,
        priority: 1,
        alternates: {
          languages: Object.fromEntries(SITE_LOCALES.map((l) => [l, webappUrl('menu', l)])),
        },
      })),
      // A menu's translations have addresses of their own, listed as alternates of its entry.
      ...menus.slice(0, 50_000 - SITE_LOCALES.length).map((menu) => {
        const urlOf = (locale: 'es' | 'en') => webappUrl('menu', locale, `/${menu.slug}`);
        const languages = menuLanguageAddresses(menu, urlOf);
        return {
          url: urlOf(menuLocale(menu.language)),
          lastModified: menu.updatedAt,
          changeFrequency: 'weekly' as const,
          priority: 0.6,
          ...(languages ? { alternates: { languages } } : {}),
        };
      }),
    ];
  }
  const appPaths = app ? WEBAPP_PUBLIC_PATHS[app] : undefined;
  // A web app's host that is meant for search lists only its own public pages.
  if (app && appPaths) {
    const entries: { path: string; lastModified?: string }[] = appPaths.map((path) => ({ path }));
    const locales = SITE_LOCALES;
    return entries.flatMap(({ path, lastModified }) =>
      locales.map((locale) => ({
        url: webappUrl(app, locale, path),
        lastModified,
        changeFrequency: 'weekly' as const,
        priority: path === '' ? 1 : 0.5,
        alternates: {
          languages: Object.fromEntries(locales.map((l) => [l, webappUrl(app, l, path)])),
        },
      })),
    );
  }
  const calculator = (await getCalculator()) ? [{ path: '/calculator' }] : [];
  const booking = (await getBookingSlots()) ? [{ path: '/book' }] : [];
  const entries = [
    ...STATIC_PATHS.map((path) => ({ path })),
    ...calculator,
    ...booking,
    ...(await contentPaths()),
  ];

  return entries.flatMap(({ path, lastModified }: { path: string; lastModified?: string }) =>
    SITE_LOCALES.map((locale) => ({
      url: absoluteUrl(`/${locale}${path}`),
      lastModified,
      alternates: {
        languages: Object.fromEntries(SITE_LOCALES.map((l) => [l, absoluteUrl(`/${l}${path}`)])),
      },
    })),
  );
}
