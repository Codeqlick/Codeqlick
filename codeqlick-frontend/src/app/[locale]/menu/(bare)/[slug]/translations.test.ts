import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicMenu } from '@/lib/menu';

/* The public page in French and German (architecture 4.20, 3d), with the real `MenuView`. */

const api = vi.hoisted(() => ({
  menu: vi.fn(),
  asked: [] as Array<string | undefined>,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => `intl:${key}`,
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound');
  },
  permanentRedirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock('@/lib/api/menus', () => ({
  getPublicMenu: (_slug: string, lang?: string) => {
    api.asked.push(lang);
    return api.menu();
  },
}));
vi.mock('@/lib/webapp-seo', () => ({
  webappOrigin: () => 'https://menu.example',
  webappUrl: (_app: string, locale: string, path = '') => `https://menu.example/${locale}${path}`,
}));
// On the menu host, where `/menu` is not part of an address.
vi.mock('@/lib/webapp-request', () => ({
  appPath: async (path: string) => path.replace('/menu/', '/'),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) =>
    createElement('a', { href: `/link${href}` }, children),
}));

const { default: PublicMenuPage, generateMetadata } = await import('./page');

const menu = {
  id: '11111111-2222-4333-8444-555555555555',
  slug: 'bar-alba',
  kind: 'MENU',
  businessName: 'Bar Alba',
  language: 'ES',
  currency: 'EUR',
  title: 'La carte',
  intro: '',
  address: '',
  openingNote: '',
  note: '',
  indexable: true,
  showBadge: true,
  hasEnglish: true,
  translations: ['EN', 'FR', 'DE'],
  textsLanguage: 'FR',
  logo: null,
  accentColor: null,
  site: null,
  openingHours: {
    mon: [],
    tue: [{ start: '13:00', end: '16:00' }],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
  },
  content: {
    categories: [
      {
        name: 'Entrées',
        items: [{ name: 'Pain', price: '12,50', allergens: ['milk', 'eggs'], soldOut: true }],
      },
    ],
  },
} as unknown as PublicMenu;

const props = (locale: string, lang?: string | string[]) => ({
  params: Promise.resolve({ locale, slug: 'bar-alba' }),
  searchParams: Promise.resolve(lang ? { lang } : {}),
});

const show = (extra: Partial<PublicMenu> = {}) =>
  api.menu.mockResolvedValue({ status: 'found', menu: { ...menu, ...extra } });

/** The page as HTML, spaces of any kind as one plain space. */
const html = async (locale: string, lang?: string | string[]) =>
  renderToStaticMarkup(await PublicMenuPage(props(locale, lang))).replace(/\s/g, ' ');

/** The switcher's links: address, language and whether it is the current one. */
const links = (page: string) =>
  [...page.matchAll(/<a href="([^"]+)" lang="(\w+)" hrefLang="\2"( aria-current="page")?>/g)].map(
    ([, href, lang, current]) => [lang, href, Boolean(current)],
  );

beforeEach(() => {
  api.asked.length = 0;
  api.menu.mockReset();
});

describe('a menu’s page in French and German', () => {
  it('asks for that translation and writes its own words, allergens, days and price', async () => {
    show();
    const page = await html('en', 'fr');
    expect(api.asked).toEqual(['fr']);
    for (const text of [
      'Horaires d&#x27;ouverture',
      'Lundi',
      'Mardi',
      'Mercredi-Dimanche',
      'Fermé',
      'Épuisé',
      'Contient : œufs, lait',
      'Si vous avez une allergie ou une intolérance, demandez-nous.',
      'Créé avec Codeqlick',
      '12,50 €',
    ]) {
      expect(page).toContain(text);
    }
    expect(page).toContain('<nav aria-label="Langues"');
    // A full load to the report form of the URL's locale, with French words on the link.
    expect(page).toContain('<a href="/en/reportar?menu=bar-alba">Signaler cette carte</a>');
  });

  it('keeps German capitals', async () => {
    show({ textsLanguage: 'DE' });
    const page = await html('en', 'de');
    expect(api.asked).toEqual(['de']);
    for (const text of ['Enthält: Eier, Milch', 'Ausverkauft', 'Öffnungszeiten', 'Geschlossen']) {
      expect(page).toContain(text);
    }
    expect(page).toContain('Diese Karte melden');
  });

  it('lists the languages as plain links, the one shown marked', async () => {
    show();
    expect(links(await html('en', 'fr'))).toEqual([
      ['es', '/es/bar-alba', false],
      ['en', '/en/bar-alba', false],
      ['fr', '/en/bar-alba?lang=fr', true],
      ['de', '/en/bar-alba?lang=de', false],
    ]);
  });

  it('shows the original texts with French words for a language not written', async () => {
    show({ translations: ['EN'], textsLanguage: 'ES' });
    const page = await html('en', 'fr');
    expect(page).toContain('Épuisé');
    expect(links(page)).toEqual([
      ['es', '/es/bar-alba', true],
      ['en', '/en/bar-alba', false],
    ]);
  });

  it('has no switcher without translations', async () => {
    show({ translations: [], hasEnglish: false, textsLanguage: 'ES' });
    expect(links(await html('es'))).toEqual([]);
  });

  it('ignores any other `lang` and keeps the EN and ES words', async () => {
    show({ textsLanguage: 'EN' });
    for (const lang of ['pt', ['fr', 'de']]) {
      const page = await html('en', lang);
      expect(page).toContain('intl:view.soldOut');
      expect(page).toContain('<a href="/link/menu/reportar?menu=bar-alba">');
    }
    expect(api.asked).toEqual(['en', 'en']);
  });

  it('keeps `lang` on the way to a renamed menu', async () => {
    api.menu.mockResolvedValue({ status: 'moved', slug: 'bar-nuevo' });
    await expect(PublicMenuPage(props('en', 'de'))).rejects.toThrow(
      'redirect:/en/bar-nuevo?lang=de',
    );
    await expect(PublicMenuPage(props('es'))).rejects.toThrow('redirect:/es/bar-nuevo');
  });

  it('names every address, its own as canonical, with a French description', async () => {
    show();
    const metadata = await generateMetadata(props('en', 'fr'));
    expect(metadata.description).toBe('Carte de Bar Alba.');
    expect(metadata.alternates).toEqual({
      canonical: 'https://menu.example/en/bar-alba?lang=fr',
      languages: {
        es: 'https://menu.example/es/bar-alba',
        en: 'https://menu.example/en/bar-alba',
        fr: 'https://menu.example/en/bar-alba?lang=fr',
        de: 'https://menu.example/en/bar-alba?lang=de',
        'x-default': 'https://menu.example/es/bar-alba',
      },
    });
    // `/es/<slug>?lang=fr` names the `/en/` one.
    expect((await generateMetadata(props('es', 'fr'))).alternates?.canonical).toBe(
      'https://menu.example/en/bar-alba?lang=fr',
    );
  });

  it('marks up the French texts with that address and language', async () => {
    show();
    const script = /<script type="application\/ld\+json">(.*?)<\/script>/.exec(
      await html('en', 'fr'),
    )?.[1];
    expect(JSON.parse(script ?? '{}')).toMatchObject({
      url: 'https://menu.example/en/bar-alba?lang=fr',
      hasMenu: { inLanguage: 'fr' },
    });
  });
});
