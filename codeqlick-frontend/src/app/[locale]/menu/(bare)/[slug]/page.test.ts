import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicMenu } from '@/lib/menu';

const api = vi.hoisted(() => ({
  menu: vi.fn(),
  asked: [] as Array<[string, string | undefined]>,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/lib/api/menus', () => ({
  getPublicMenu: (slug: string, lang?: string) => {
    api.asked.push([slug, lang]);
    return api.menu();
  },
}));
vi.mock('@/lib/webapp-seo', () => ({
  webappOrigin: () => 'https://menu.example',
  webappUrl: (_app: string, locale: string, path = '') => `https://menu.example/${locale}${path}`,
}));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('@/components/menu/MenuView', () => ({ MenuView: () => null }));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));

const { default: PublicMenuPage, generateMetadata } = await import('./page');

const base = {
  slug: 'bar-alba',
  kind: 'MENU',
  businessName: 'Bar Alba',
  language: 'ES',
  currency: 'EUR',
  title: 'Carta',
  intro: 'Cocina de casa',
  address: '',
  openingNote: '',
  note: '',
  indexable: true,
  showBadge: true,
  hasEnglish: true,
  textsLanguage: 'ES',
  site: null,
  openingHours: null,
  content: { categories: [] },
} as unknown as PublicMenu;

function show(menu: Partial<PublicMenu>) {
  api.menu.mockResolvedValue({ status: 'found', menu: { ...base, ...menu } });
}
const props = (locale: string) => ({
  params: Promise.resolve({ locale, slug: 'bar-alba' }),
  searchParams: Promise.resolve({}),
});
const site = { origin: 'https://bar-alba.es', english: true };

beforeEach(() => {
  api.asked.length = 0;
  api.menu.mockReset();
});

describe('the public menu page metadata with a live website (architecture 4.20, 2b)', () => {
  it('points both languages to the website pages, with no hreflang of its own, and stays indexable', async () => {
    show({ site });
    const es = await generateMetadata(props('es'));
    expect(es.alternates).toEqual({ canonical: 'https://bar-alba.es/carta' });
    expect(es.robots).toEqual({ index: true, follow: true });
    const en = await generateMetadata(props('en'));
    expect(en.alternates).toEqual({ canonical: 'https://bar-alba.es/en/carta' });
    expect(en.alternates).not.toHaveProperty('languages');
  });

  it('sends the English page to /carta when the website has no English', async () => {
    show({ site: { origin: 'https://bar-alba.es', english: false } });
    expect((await generateMetadata(props('en'))).alternates).toEqual({
      canonical: 'https://bar-alba.es/carta',
    });
  });

  it('with noindex names no website and no alternates, whatever the link', async () => {
    show({ site, indexable: false });
    for (const locale of ['es', 'en']) {
      const metadata = await generateMetadata(props(locale));
      expect(metadata.robots).toEqual({ index: false, follow: false });
      expect(metadata.alternates).toEqual({ canonical: `https://menu.example/${locale}/bar-alba` });
    }
  });

  it('keeps its own canonical and hreflang while the link is not live', async () => {
    show({ site: null });
    const metadata = await generateMetadata(props('es'));
    expect(metadata.alternates).toEqual({
      canonical: 'https://menu.example/es/bar-alba',
      languages: {
        es: 'https://menu.example/es/bar-alba',
        en: 'https://menu.example/en/bar-alba',
        'x-default': 'https://menu.example/es/bar-alba',
      },
    });
  });

  it('asks the API for the page language and is noindex when the menu is missing', async () => {
    show({ site });
    await generateMetadata(props('en'));
    expect(api.asked).toEqual([['bar-alba', 'en']]);
    api.menu.mockResolvedValue({ status: 'missing' });
    expect((await generateMetadata(props('es'))).robots).toEqual({ index: false, follow: false });
  });
});

describe('the public menu page’s look (architecture 4.20, 3b)', () => {
  it('hands the logo and the accent colour to the page’s view', async () => {
    const look = { logo: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp', accentColor: '#0a6b4f' };
    show(look);
    const [, view] = (await PublicMenuPage(props('es'))).props.children;
    expect(view.props.menu).toMatchObject(look);
  });
});

describe('the public menu page’s schema.org markup (architecture 4.20, 3c)', () => {
  /** The `<script>` the page writes, as HTML; empty when it writes none. */
  async function script(menu: Partial<PublicMenu>) {
    show(menu);
    const [markup] = (await PublicMenuPage(props('es'))).props.children;
    return markup ? renderToStaticMarkup(markup) : '';
  }

  it('writes it with the page’s canonical', async () => {
    const html = await script({});
    expect(html).toMatch(/^<script type="application\/ld\+json">/);
    const data = JSON.parse(html.replace(/^<script[^>]*>|<\/script>$/g, ''));
    expect(data).toMatchObject({ '@type': 'Restaurant', url: 'https://menu.example/es/bar-alba' });
  });

  it('writes none for a menu hidden from search engines or shown inside a website', async () => {
    expect(await script({ indexable: false })).toBe('');
    expect(await script({ site })).toBe('');
  });

  it('keeps a `</script>` in a name from closing the tag', async () => {
    const html = await script({ businessName: '</script><img src=x>' });
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).toContain('\\u003c/script>\\u003cimg');
  });
});
