import { describe, expect, it } from 'vitest';
import {
  allergenText,
  contentForApi,
  contentIssueCount,
  formatMenuPrice,
  hasTwinTexts,
  isMenuPagePath,
  MENU_ALLERGENS,
  menuLanguageAddresses,
  menuLanguages,
  menuSeoLinks,
  missingTwinCount,
  modeOfErrors,
  resolveTwin,
  translationParam,
  translationQuery,
  twinKeys,
  withoutEnglish,
  type MenuContent,
} from './menu';
import { MENU_WORDS } from './menu-words';

/** Every translation written in every place. */
const content: MenuContent = {
  en: { title: 'Menu' },
  fr: { title: 'La carte', intro: 'Bonjour', openingNote: 'Ouvert', note: 'Merci' },
  de: { title: 'Speisekarte' },
  categories: [
    {
      key: 'aaaaaaaa',
      name: 'Entrantes',
      en: { name: 'Starters' },
      fr: { name: 'Entrées' },
      de: { name: 'Vorspeisen' },
      items: [
        {
          key: 'bbbbbbbb',
          name: 'Pan',
          price: 'desde 3',
          en: { price: 'from 3' },
          fr: { name: 'Pain', price: 'dès 3' },
          de: { name: 'Brot', price: 'ab 3' },
        },
      ],
    },
  ],
};

describe('French and German twins (architecture 4.20, 3d)', () => {
  it('are sent to the API untouched, in every place and for either kind', () => {
    expect(contentForApi(content, 'MENU')).toEqual(content);
    expect(contentForApi(content, 'CATALOGUE')).toEqual(content);
  });

  it('are trimmed, left out when empty, and have no price on a number-only price', () => {
    const sent = contentForApi({
      fr: { title: '  ' },
      de: {},
      categories: [
        {
          name: 'A',
          de: { name: '  ' },
          items: [{ name: 'B', price: '9', fr: { price: 'neuf' }, de: { name: ' b ' } }],
        },
      ],
    });
    expect(sent).toEqual({
      categories: [{ name: 'A', items: [{ name: 'B', price: '9', de: { name: 'b' } }] }],
    });
  });

  it('stay when the English texts are removed', () => {
    const left = withoutEnglish(content);
    expect(hasTwinTexts(left, 'en')).toBe(false);
    expect(left.fr).toEqual(content.fr);
    expect(left.de).toEqual(content.de);
    expect(left.categories[0]?.fr).toEqual({ name: 'Entrées' });
    expect(left.categories[0]?.items[0]?.de).toEqual({ name: 'Brot', price: 'ab 3' });
  });

  it('resolve text by text, with the original as fallback and no twin left', () => {
    const texts = { title: 'Carta', intro: 'Hola', openingNote: '', note: 'Gracias' };
    const german = resolveTwin(texts, content, 'de');
    expect(german.texts).toEqual({ ...texts, title: 'Speisekarte' });
    expect(german.content.categories[0]?.name).toBe('Vorspeisen');
    expect(german.content.categories[0]?.items[0]).toEqual({
      key: 'bbbbbbbb',
      name: 'Brot',
      price: 'ab 3',
    });
    expect(resolveTwin(texts, content, 'fr').texts.intro).toBe('Bonjour');
  });

  it('count and open each translation on its own', () => {
    const texts = { title: 'Carta', intro: 'Hola', openingNote: '', note: '' };
    expect(missingTwinCount(texts, content, 'fr')).toBe(0);
    expect(missingTwinCount(texts, content, 'de')).toBe(1);
    expect(modeOfErrors({ 'categories.0.items.0.fr.name': 'x' })).toBe('fr');
    expect(modeOfErrors({ 'de.title': 'x' })).toBe('de');
    expect(contentIssueCount({ 'fr.title': 'x', 'de.note': 'y', description: 'z' })).toBe(2);
    expect(twinKeys('ES')).toEqual(['en', 'fr', 'de']);
    expect(twinKeys('EN')).toEqual(['fr', 'de']);
  });
});

describe('the words of a French or German page', () => {
  it('has every allergen by its name in Regulation (EU) 1169/2011', () => {
    expect(MENU_ALLERGENS.map((allergen) => MENU_WORDS.fr.allergens[allergen])).toEqual([
      'Céréales contenant du gluten',
      'Crustacés',
      'Œufs',
      'Poissons',
      'Arachides',
      'Soja',
      'Lait',
      'Fruits à coque',
      'Céleri',
      'Moutarde',
      'Graines de sésame',
      'Anhydride sulfureux et sulfites',
      'Lupin',
      'Mollusques',
    ]);
    expect(MENU_ALLERGENS.map((allergen) => MENU_WORDS.de.allergens[allergen])).toEqual([
      'Glutenhaltiges Getreide',
      'Krebstiere',
      'Eier',
      'Fische',
      'Erdnüsse',
      'Sojabohnen',
      'Milch',
      'Schalenfrüchte',
      'Sellerie',
      'Senf',
      'Sesamsamen',
      'Schwefeldioxid und Sulphite',
      'Lupinen',
      'Weichtiere',
    ]);
  });

  it('lowercases French names and keeps German capitals', () => {
    const line = (language: 'fr' | 'de') =>
      allergenText(
        ['milk', 'eggs'],
        MENU_WORDS[language].allergens,
        MENU_WORDS[language].contains,
        language,
      );
    expect(line('fr')).toBe('Contient : œufs, lait');
    expect(line('de')).toBe('Enthält: Eier, Milch');
  });

  it('names the seven days', () => {
    expect(Object.values(MENU_WORDS.fr.days)).toEqual([
      'Lundi',
      'Mardi',
      'Mercredi',
      'Jeudi',
      'Vendredi',
      'Samedi',
      'Dimanche',
    ]);
    expect(Object.values(MENU_WORDS.de.days)).toEqual([
      'Montag',
      'Dienstag',
      'Mittwoch',
      'Donnerstag',
      'Freitag',
      'Samstag',
      'Sonntag',
    ]);
  });

  it('formats a number price for fr-FR and de-DE and leaves a text one', () => {
    const plain = (text: string) => text.replace(/\s/g, ' ');
    expect(plain(formatMenuPrice('12,50', 'EUR', 'FR'))).toBe('12,50 €');
    expect(plain(formatMenuPrice('12.5', 'EUR', 'DE'))).toBe('12,50 €');
    expect(plain(formatMenuPrice('9', 'GBP', 'DE'))).toBe('9 £');
    expect(formatMenuPrice('ab 9', 'EUR', 'DE')).toBe('ab 9');
  });
});

describe('the addresses of a translated menu', () => {
  const urlOf = (locale: 'es' | 'en') => `https://m/${locale}/bar`;
  const menu = { language: 'ES' as const, translations: ['EN' as const, 'FR' as const] };
  const addresses = {
    es: 'https://m/es/bar',
    en: 'https://m/en/bar',
    fr: 'https://m/en/bar?lang=fr',
  };
  const languages = { ...addresses, 'x-default': 'https://m/es/bar' };

  it('lists the own language first and then each translation, in one order', () => {
    expect(menuLanguages({ language: 'ES', translations: ['DE', 'EN', 'FR'] })).toEqual([
      'es',
      'en',
      'fr',
      'de',
    ]);
    expect(menuLanguages({ language: 'EN', translations: ['DE'] })).toEqual(['en', 'de']);
    expect(menuLanguages({ language: 'ES', translations: [], hasEnglish: false })).toEqual([]);
    expect(menuLanguageAddresses(menu, urlOf)).toEqual(addresses);
  });

  it('makes each language its own canonical and names all of them', () => {
    for (const lang of ['es', 'en', 'fr'] as const) {
      expect(menuSeoLinks(menu, lang, urlOf)).toEqual({ canonical: addresses[lang], languages });
    }
  });

  it('points a language the menu does not have to its own, with no hreflang', () => {
    expect(menuSeoLinks(menu, 'de', urlOf)).toEqual({ canonical: addresses.es });
    const english = { language: 'EN' as const, translations: ['FR' as const] };
    expect(menuSeoLinks(english, 'es', urlOf)).toEqual({ canonical: addresses.en });
    expect(menuSeoLinks(english, 'fr', urlOf).languages).toEqual({
      en: addresses.en,
      fr: addresses.fr,
      'x-default': addresses.en,
    });
  });

  it('has no hreflang when hidden from search engines', () => {
    expect(menuSeoLinks({ ...menu, indexable: false }, 'fr', urlOf)).toEqual({
      canonical: addresses.fr,
    });
  });

  it('inside a website keeps its page for ES and EN, and French is its own', () => {
    const linked = { ...menu, site: { origin: 'https://bar.es', english: true } };
    expect(menuSeoLinks(linked, 'es', urlOf)).toEqual({ canonical: 'https://bar.es/carta' });
    expect(menuSeoLinks(linked, 'en', urlOf)).toEqual({ canonical: 'https://bar.es/en/carta' });
    expect(menuSeoLinks(linked, 'fr', urlOf)).toEqual({ canonical: addresses.fr });
    // Without German texts the page shows the Spanish ones.
    expect(menuSeoLinks(linked, 'de', urlOf)).toEqual({ canonical: 'https://bar.es/carta' });
  });
});

describe('?lang=', () => {
  it('counts only when it is exactly fr or de', () => {
    expect(translationParam('fr')).toBe('fr');
    expect(translationParam('de')).toBe('de');
    for (const value of ['en', 'FR', '', undefined, null, ['fr']]) {
      expect(translationParam(value)).toBeNull();
    }
    expect(translationQuery(new URLSearchParams('lang=de'))).toBe('de');
    expect(translationQuery(new URLSearchParams('lang=de&lang=fr'))).toBeNull();
  });

  it('knows a menu’s public page from the app’s own', () => {
    expect(isMenuPagePath('/en/menu/bar-alba')).toBe(true);
    expect(isMenuPagePath('/es/menu/reportar-x')).toBe(true);
    for (const path of [
      '/en/menu',
      '/en/menu/reportar',
      '/en/menu/plan',
      '/en/menu/editar/1',
      '/en/blog/x',
    ]) {
      expect(isMenuPagePath(path), path).toBe(false);
    }
  });
});
