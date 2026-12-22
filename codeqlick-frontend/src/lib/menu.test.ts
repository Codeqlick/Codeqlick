import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';
import es from '../messages/es.json';
import {
  accentProblem,
  allergenText,
  buildMenuLabels,
  canonicalHours,
  groupHours,
  hoursToText,
  readHours,
  menuAccent,
  contentForApi,
  menuPhotoPath,
  photoCount,
  contentIssueCount,
  defaultTitle,
  formatMenuPrice,
  hasTwinTexts,
  hasWrittenContent,
  isPauseOnly,
  termsBlockEmptySave,
  type MenuSettings,
  isNumberPrice,
  issueMode,
  menuLanguageAddresses,
  menuSeoLinks,
  missingTwinCount,
  modeOfErrors,
  resolveTwin,
  withoutEnglish,
  isValidMenuSlug,
  issueKind,
  mapIssuePaths,
  MENU_ALLERGENS,
  moveItem,
  normalizeSlugInput,
  shortLink,
  suggestSlug,
  visibleCategories,
} from './menu';

/** The nbsp and narrow nbsp Intl puts before a currency sign, as plain spaces for readability. */
const plain = (text: string) => text.replace(/[  ]/g, ' ');

describe('formatMenuPrice', () => {
  it('writes a plain number for the language, with the currency', () => {
    expect(plain(formatMenuPrice('12,50', 'EUR', 'ES'))).toBe('12,50 €');
    expect(formatMenuPrice('12.5', 'EUR', 'EN')).toBe('€12.50');
    expect(plain(formatMenuPrice('12', 'EUR', 'ES'))).toBe('12 €');
    expect(formatMenuPrice('9', 'GBP', 'EN')).toBe('£9');
  });

  it('shows any other text exactly as typed', () => {
    expect(formatMenuPrice('desde 9', 'EUR', 'ES')).toBe('desde 9');
    expect(formatMenuPrice('Market price', 'USD', 'EN')).toBe('Market price');
    expect(formatMenuPrice('12 €', 'EUR', 'ES')).toBe('12 €');
  });

  it('gives nothing for no price', () => {
    expect(formatMenuPrice(undefined, 'EUR', 'EN')).toBe('');
    expect(formatMenuPrice('  ', 'EUR', 'EN')).toBe('');
  });
});

describe('allergenText', () => {
  const names = Object.fromEntries(MENU_ALLERGENS.map((a) => [a, en.Menu.allergens[a]])) as Record<
    (typeof MENU_ALLERGENS)[number],
    string
  >;

  it('lists the allergens in words, in the regulation order', () => {
    expect(allergenText(['milk', 'gluten'], names, 'Contains:', 'en')).toBe(
      'Contains: gluten, milk',
    );
  });

  it('says nothing for none: the page never claims "allergen-free"', () => {
    expect(allergenText([], names, 'Contains:', 'en')).toBe('');
    expect(allergenText(undefined, names, 'Contains:', 'en')).toBe('');
  });

  it('ignores what is not an allergen', () => {
    expect(allergenText(['gluten', 'unicorn'], names, 'Contains:', 'en')).toBe('Contains: gluten');
  });
});

describe('the words of the page', () => {
  it('exist in English and Spanish, with the allergen note for the law', () => {
    for (const messages of [en, es]) {
      const labels = buildMenuLabels((key) => {
        const value = key
          .split('.')
          .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], messages.Menu);
        expect(typeof value, key).toBe('string');
        return value as string;
      });
      expect(labels.allergenNote.length).toBeGreaterThan(10);
      expect(Object.keys(labels.allergens)).toHaveLength(14);
      expect(Object.keys(labels.days)).toHaveLength(7);
    }
    expect(es.Menu.view.allergenNote).toBe('Si tienes alguna alergia o intolerancia, pregúntanos.');
  });

  it('has every key of one language in the other', () => {
    const keys = (node: unknown, prefix = ''): string[] =>
      typeof node === 'object' && node
        ? Object.entries(node).flatMap(([key, value]) => keys(value, `${prefix}${key}.`))
        : [prefix];
    expect(keys(es.Menu)).toEqual(keys(en.Menu));
    expect(keys(es.Admin.menus)).toEqual(keys(en.Admin.menus));
  });
});

describe('slugs', () => {
  it('normalises what is typed', () => {
    expect(normalizeSlugInput('Café Ñam')).toBe('cafe-nam');
    expect(normalizeSlugInput('mi  bar__2')).toBe('mi-bar-2');
    expect(normalizeSlugInput('a/b?c')).toBe('abc');
    expect(normalizeSlugInput('x'.repeat(60))).toHaveLength(40);
  });

  it('suggests a link from the name, without dashes at the ends', () => {
    expect(suggestSlug('  Bar El Rincón! ')).toBe('bar-el-rincon');
    expect(suggestSlug('¡¡¡')).toBe('');
  });

  it('checks the rules: 3-40 characters, lowercase, digits, single dashes', () => {
    expect(isValidMenuSlug('mi-bar')).toBe(true);
    expect(isValidMenuSlug('ab')).toBe(false);
    expect(isValidMenuSlug('Mi-bar')).toBe(false);
    expect(isValidMenuSlug('mi--bar')).toBe(false);
    expect(isValidMenuSlug('-mi-bar')).toBe(false);
    expect(isValidMenuSlug('a'.repeat(41))).toBe(false);
  });

  it('writes the short link without a double slash', () => {
    expect(shortLink('https://menu.codeqlick.com/', 'mi-bar')).toBe(
      'https://menu.codeqlick.com/mi-bar',
    );
  });

  it('suggests the default title by kind and language', () => {
    expect(defaultTitle('MENU', 'ES')).toBe('Carta');
    expect(defaultTitle('CATALOGUE', 'EN')).toBe('Catalogue');
  });
});

describe('the API errors by field', () => {
  it('maps content paths to the rows the editor shows', () => {
    expect(
      mapIssuePaths([
        { path: 'content.categories.0.items.1.name', message: 'Required' },
        { path: 'content.categories.2.name', message: 'Too long' },
        { path: 'slug', message: 'That link is reserved' },
        { path: 'content.categories.0.items.1.name', message: 'second one is ignored' },
        { path: '', message: 'Something' },
      ]),
    ).toEqual({
      'categories.0.items.1.name': 'Required',
      'categories.2.name': 'Too long',
      slug: 'That link is reserved',
      _form: 'Something',
    });
  });

  it('counts only the content problems', () => {
    expect(
      contentIssueCount({ slug: 'x', 'categories.0.name': 'y', 'categories.1.name': 'z' }),
    ).toBe(2);
  });

  it('classifies the messages so they can be said in the right language', () => {
    expect(issueKind('That link is reserved')).toBe('reserved');
    expect(issueKind('Links are not allowed')).toBe('links');
    expect(issueKind('Slug already taken')).toBe('taken');
    expect(issueKind('String must contain at most 80 characters')).toBe('tooLong');
    expect(issueKind('Too small: expected at least 1 character')).toBe('required');
    expect(issueKind('Invalid input')).toBe('invalid');
    expect(issueKind('Whatever')).toBe('other');
  });
});

describe('the content', () => {
  const content = {
    categories: [
      {
        key: 'aaaaaaaa',
        name: 'Starters',
        items: [
          { key: 'bbbbbbbb', name: 'Soup', hidden: true },
          { name: ' Bread ', price: ' 3 ', description: '  ', allergens: ['gluten' as const] },
        ],
      },
      { name: 'Empty', items: [{ name: 'Hidden', hidden: true }] },
    ],
  };

  it('leaves hidden items and empty categories out, as the page does', () => {
    const shown = visibleCategories(content);
    expect(shown).toHaveLength(1);
    expect(shown[0]?.items.map((item) => item.name)).toEqual([' Bread ']);
  });

  it('prepares it for the API: trimmed, no empty optionals, no keys never given', () => {
    const sent = contentForApi(content, 'MENU');
    expect(sent.categories[0]?.items[1]).toEqual({
      name: 'Bread',
      price: '3',
      allergens: ['gluten'],
    });
    expect(sent.categories[0]?.items[0]).toEqual({ key: 'bbbbbbbb', name: 'Soup', hidden: true });
  });

  it('drops allergens on a catalogue', () => {
    expect(contentForApi(content, 'CATALOGUE').categories[0]?.items[1]).toEqual({
      name: 'Bread',
      price: '3',
    });
  });

  it('moves items and ignores impossible moves', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 1, 2)).toEqual(['a', 'b']);
  });
});

describe('English texts (part 2a)', () => {
  const texts = { title: 'Carta', intro: 'Hola', openingNote: '', note: '' };
  const content = {
    en: { title: 'Menu' },
    categories: [
      {
        name: 'Entrantes',
        en: { name: 'Starters' },
        items: [
          { name: 'Croquetas', description: 'Caseras', price: '8,50', en: { name: 'Croquettes' } },
          { name: 'Pan', price: 'desde 3' },
          { name: 'Agua', en: {} },
        ],
      },
    ],
  };

  it('counts the originals without twin, not empty optionals nor number-only prices', () => {
    // intro, Croquetas description, Pan name, Pan price (text), Agua name.
    expect(missingTwinCount(texts, content, 'en')).toBe(5);
    expect(
      missingTwinCount(
        { title: '', intro: '', openingNote: '', note: '' },
        { categories: [{ name: '', items: [{ name: '', price: '12' }] }] },
        'en',
      ),
    ).toBe(0);
  });

  it('is complete when every written text has its twin', () => {
    const done = {
      en: { title: 'Menu', intro: 'Hi' },
      categories: [
        { name: 'A', en: { name: 'a' }, items: [{ name: 'B', price: '9', en: { name: 'b' } }] },
      ],
    };
    expect(missingTwinCount({ ...texts }, done, 'en')).toBe(0);
  });

  it('sends only written twins, trimmed, and never an empty en', () => {
    const sent = contentForApi(content);
    expect(sent.en).toEqual({ title: 'Menu' });
    expect(sent.categories[0]?.en).toEqual({ name: 'Starters' });
    expect(sent.categories[0]?.items[0]?.en).toEqual({ name: 'Croquettes' });
    expect(sent.categories[0]?.items[2]).toEqual({ name: 'Agua' });
    const blank = contentForApi({
      en: { title: '  ' },
      categories: [{ name: 'A', en: {}, items: [{ name: 'B', en: { price: ' ' } }] }],
    });
    expect(JSON.stringify(blank)).not.toContain('"en"');
  });

  it('knows whether there are twins and can remove them explicitly', () => {
    expect(hasTwinTexts(content, 'en')).toBe(true);
    expect(hasTwinTexts(withoutEnglish(content), 'en')).toBe(false);
    expect(hasTwinTexts({ categories: [{ name: 'A', en: {}, items: [] }] }, 'en')).toBe(false);
  });

  it('keeps a twin with its item when the items move', () => {
    const items = content.categories[0]!.items;
    const moved = moveItem(items, 0, 1);
    expect(moved[1]?.en?.name).toBe('Croquettes');
  });

  it('resolves the English page text by text, with the original as fallback', () => {
    const resolved = resolveTwin(texts, content, 'en');
    expect(resolved.texts.title).toBe('Menu');
    expect(resolved.texts.intro).toBe('Hola');
    expect(resolved.content.categories[0]?.name).toBe('Starters');
    expect(resolved.content.categories[0]?.items[0]).toMatchObject({
      name: 'Croquettes',
      description: 'Caseras',
      price: '8,50',
    });
    expect(JSON.stringify(resolved.content)).not.toContain('"en"');
  });

  it('opens the mode where the first error is', () => {
    expect(issueMode('categories.0.items.1.en.price')).toBe('en');
    expect(issueMode('en.title')).toBe('en');
    expect(issueMode('categories.0.name')).toBe('original');
    expect(issueMode('language')).toBe('original');
    expect(modeOfErrors({ 'categories.0.en.name': 'x', slug: 'y' })).toBe('en');
    expect(modeOfErrors({ slug: 'y', 'en.note': 'x' })).toBe('original');
    expect(modeOfErrors({})).toBeNull();
  });

  it('recognises the API words about English texts on the language', () => {
    expect(issueKind('Remove the English texts first')).toBe('englishTexts');
    expect(contentIssueCount({ 'en.title': 'x', language: 'y', 'categories.0.en.name': 'z' })).toBe(
      2,
    );
  });
});

describe('addresses of a menu with English', () => {
  const urlOf = (locale: 'es' | 'en') => `https://menu.example/${locale}/bar`;

  it('has one address without English: the page in the menu language, no hreflang', () => {
    expect(menuSeoLinks({ language: 'ES', hasEnglish: false }, 'en', urlOf)).toEqual({
      canonical: 'https://menu.example/es/bar',
    });
    expect(menuSeoLinks({ language: 'EN', hasEnglish: false }, 'es', urlOf)).toEqual({
      canonical: 'https://menu.example/en/bar',
    });
    expect(menuLanguageAddresses({ language: 'ES', hasEnglish: false }, urlOf)).toBeUndefined();
  });

  it('with English each page is its own canonical and both name each other', () => {
    const menu = { language: 'ES' as const, hasEnglish: true };
    expect(menuSeoLinks(menu, 'en', urlOf)).toEqual({
      canonical: 'https://menu.example/en/bar',
      languages: {
        es: 'https://menu.example/es/bar',
        en: 'https://menu.example/en/bar',
        'x-default': 'https://menu.example/es/bar',
      },
    });
    expect(menuSeoLinks(menu, 'es', urlOf).canonical).toBe('https://menu.example/es/bar');
    expect(menuLanguageAddresses(menu, urlOf)).toEqual({
      es: 'https://menu.example/es/bar',
      en: 'https://menu.example/en/bar',
    });
  });
});

describe('canonical of a menu shown inside a website', () => {
  const urlOf = (locale: 'es' | 'en') => `https://menu.example/${locale}/bar`;
  const site = { origin: 'https://bar-alba.es', english: true };

  it('points both pages to the website page of the same language, with no hreflang', () => {
    const menu = { language: 'ES' as const, hasEnglish: true, indexable: true, site };
    expect(menuSeoLinks(menu, 'es', urlOf)).toEqual({ canonical: 'https://bar-alba.es/carta' });
    expect(menuSeoLinks(menu, 'en', urlOf)).toEqual({ canonical: 'https://bar-alba.es/en/carta' });
  });

  it('sends the English page to /carta when the website has no English version', () => {
    const menu = {
      language: 'ES' as const,
      hasEnglish: true,
      site: { origin: 'https://bar-alba.es', english: false },
    };
    expect(menuSeoLinks(menu, 'en', urlOf).canonical).toBe('https://bar-alba.es/carta');
  });

  it('names no website for a menu hidden from search engines', () => {
    const menu = { language: 'ES' as const, hasEnglish: true, indexable: false, site };
    expect(menuSeoLinks(menu, 'en', urlOf)).toEqual({ canonical: 'https://menu.example/en/bar' });
  });

  it('keeps its own canonical while the link is not live (no site)', () => {
    const menu = { language: 'ES' as const, hasEnglish: false, site: null };
    expect(menuSeoLinks(menu, 'en', urlOf)).toEqual({ canonical: 'https://menu.example/es/bar' });
  });

  it('knows the API words for an English menu on a website', () => {
    expect(
      issueKind('This menu is shown on a website, which is in Spanish: it cannot be in English'),
    ).toBe('linkedEnglish');
  });
});

describe('English twins, edge cases', () => {
  it('keeps a twin of an empty original (it stays reachable and is sent)', () => {
    const sent = contentForApi({
      categories: [
        { name: 'A', items: [{ name: 'B', en: { description: 'Old text', price: 'from 9' } }] },
      ],
    });
    expect(sent.categories[0]?.items[0]?.en).toEqual({ description: 'Old text', price: 'from 9' });
  });

  it('has no price twin for a price that is only a number', () => {
    expect(isNumberPrice('12,50')).toBe(true);
    expect(isNumberPrice('desde 9')).toBe(false);
    expect(isNumberPrice('')).toBe(false);
    const content = {
      categories: [{ name: 'A', items: [{ name: 'B', price: '12', en: { price: '12 euros' } }] }],
    };
    expect(contentForApi(content).categories[0]?.items[0]).toEqual({ name: 'B', price: '12' });
    expect(
      resolveTwin({ title: '', intro: '', openingNote: '', note: '' }, content, 'en').content
        .categories[0]?.items[0]?.price,
    ).toBe('12');
  });

  it('counts English texts as written content for a new menu', () => {
    expect(hasWrittenContent({ categories: [{ name: '', items: [{ name: '' }] }] })).toBe(false);
    expect(
      hasWrittenContent({
        categories: [{ name: '', en: { name: 'Starters' }, items: [{ name: '' }] }],
      }),
    ).toBe(true);
    expect(hasWrittenContent({ en: { title: 'Menu' }, categories: [] })).toBe(true);
    expect(hasWrittenContent({ categories: [{ name: 'A', items: [] }] })).toBe(true);
  });

  it('removes a twin with its item or category', () => {
    const content = {
      categories: [
        { name: 'A', en: { name: 'a' }, items: [{ name: 'B', en: { name: 'b' } }, { name: 'C' }] },
        { name: 'D', en: { name: 'd' }, items: [{ name: 'E' }] },
      ],
    };
    const noItem = {
      categories: content.categories.map((c) => ({
        ...c,
        items: c.items.filter((i) => i.name !== 'B'),
      })),
    };
    expect(JSON.stringify(contentForApi(noItem))).not.toContain('"b"');
    const noCategory = { categories: content.categories.filter((c) => c.name !== 'A') };
    expect(JSON.stringify(contentForApi(noCategory))).not.toContain('"a"');
    expect(JSON.stringify(contentForApi(noCategory))).toContain('"d"');
  });

  it('names no alternates for a page hidden from search engines', () => {
    const urlOf = (l: 'es' | 'en') => `https://m/${l}/bar`;
    expect(
      menuSeoLinks({ language: 'ES', hasEnglish: true, indexable: false }, 'en', urlOf),
    ).toEqual({ canonical: 'https://m/en/bar' });
  });
});

describe('the terms of Menu in the editor (decision 149)', () => {
  const loaded: MenuSettings = {
    slug: 'bar-alba',
    kind: 'MENU',
    businessName: 'Bar Alba',
    language: 'ES',
    currency: 'EUR',
    title: 'Carta',
    intro: '',
    address: '',
    openingNote: '',
    note: '',
    enabled: true,
    indexable: true,
  };
  const saved = JSON.stringify(loaded);

  it('a pause is the one change of enabled going off', () => {
    expect(isPauseOnly(saved, { ...loaded, enabled: false }, false)).toBe(true);
  });

  it('is not a pause when anything else changed, the content changed or it is switched on', () => {
    expect(isPauseOnly(saved, { ...loaded, enabled: false, title: 'Otra' }, false)).toBe(false);
    expect(isPauseOnly(saved, { ...loaded, enabled: false }, true)).toBe(false);
    expect(isPauseOnly(saved, loaded, false)).toBe(false);
    const paused = JSON.stringify({ ...loaded, enabled: false });
    expect(isPauseOnly(paused, loaded, false)).toBe(false);
    expect(isPauseOnly('null', { ...loaded, enabled: false }, false)).toBe(false);
  });

  it('an empty save asks for the terms only while they are asked, unticked, on a saved menu', () => {
    const state = { asking: true, accepted: false, isNew: false, dirty: false };
    expect(termsBlockEmptySave(state)).toBe(true);
    expect(termsBlockEmptySave({ ...state, accepted: true })).toBe(false);
    expect(termsBlockEmptySave({ ...state, dirty: true })).toBe(false);
    expect(termsBlockEmptySave({ ...state, asking: false })).toBe(false);
    expect(termsBlockEmptySave({ ...state, isNew: true })).toBe(false);
  });
});

describe('photos of menu items (architecture 4.20, 3a)', () => {
  const menuId = '11111111-2222-4333-8444-555555555555';
  const file = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';
  const content = {
    categories: [
      {
        name: 'A',
        items: [
          { name: 'x', photo: file },
          { name: 'y', photo: file, hidden: true },
          { name: 'z' },
        ],
      },
      { name: 'B', items: [{ name: 'w', photo: file }] },
    ],
  };

  it('counts every item with one, hidden ones included', () => {
    expect(photoCount(content)).toBe(3);
  });

  it('keeps the photo in what is sent to be saved', () => {
    expect(contentForApi(content).categories[0]?.items.map((item) => item.photo)).toEqual([
      file,
      file,
      undefined,
    ]);
    expect(contentForApi(content, 'CATALOGUE').categories[1]?.items[0]?.photo).toBe(file);
  });

  it('builds an address only from a menu id and a photo name', () => {
    expect(menuPhotoPath(menuId, file)).toBe(`/menu-photo/${menuId}/${file}`);
    expect(menuPhotoPath(undefined, file)).toBeNull();
    expect(menuPhotoPath(menuId, undefined)).toBeNull();
    expect(menuPhotoPath('..', file)).toBeNull();
    expect(menuPhotoPath(menuId, `../${file}`)).toBeNull();
  });

  it('names what the API refused about photos', () => {
    expect(issueKind('Upload this photo again')).toBe('photoAgain');
    expect(issueKind('At most 20 photos per menu')).toBe('photoLimit');
  });
});

describe('a menu’s accent colour (architecture 4.20, 3b)', () => {
  it('takes exactly # and six digits for the page’s CSS, in lowercase', () => {
    expect(menuAccent('#D9177E')).toBe('#d9177e');
    for (const bad of ['red', '#fff', '#d9177e;', ' #d9177e', 'url(x)', 'rgb(0,0,0)', '', null]) {
      expect(menuAccent(bad)).toBeNull();
    }
  });

  it('asks for 4.5:1 against white, without rounding (the API’s values)', () => {
    expect(accentProblem('#d9177e')).toBeNull();
    expect(accentProblem('#767676')).toBeNull();
    for (const light of ['#777777', '#ffffff']) {
      expect(accentProblem(light)).toMatchObject({ kind: 'contrast' });
    }
    expect(accentProblem('#fff')).toEqual({ kind: 'format' });
    expect(accentProblem('red')).toEqual({ kind: 'format' });
  });

  it('names what the API refused about the logo and the colour', () => {
    expect(issueKind('Upload this logo again')).toBe('logoAgain');
    expect(issueKind('Choose a darker colour: it must be readable on white')).toBe('darkerColour');
  });
});

describe('a menu’s opening hours (architecture 4.20, 3c)', () => {
  const closed = hoursToText(null);
  const problem = (mon: string) => readHours({ ...closed, mon }).problems.mon;

  it('reads two ranges and one past midnight, with all seven days', () => {
    const { hours, problems } = readHours({
      ...closed,
      mon: '13:00-16:00, 20:00-23:30',
      fri: '20:00-02:00',
    });
    expect(problems).toEqual({});
    expect(hours?.mon).toEqual([
      { start: '13:00', end: '16:00' },
      { start: '20:00', end: '23:30' },
    ]);
    expect(hours?.fri).toEqual([{ start: '20:00', end: '02:00' }]);
    expect(hours?.sun).toEqual([]);
    expect(Object.keys(hours ?? {})).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
  });

  it('refuses equal times, a third range and an overlap, a range past midnight to its end', () => {
    expect(problem('13:00-13:00')).toBe('format');
    expect(problem('mediodía')).toBe('format');
    expect(problem('09:00-10:00, 11:00-12:00, 13:00-14:00')).toBe('tooMany');
    expect(problem('13:00-17:00, 16:00-20:00')).toBe('overlap');
    expect(problem('20:00-02:00, 23:00-23:30')).toBe('overlap');
    // Touching ranges and the same day's early hours don't overlap.
    expect(problem('13:00-16:00, 16:00-20:00')).toBeUndefined();
    expect(problem('20:00-02:00, 01:00-03:00')).toBeUndefined();
    expect(readHours({ ...closed, mon: '13:00' }).hours).toBeNull();
  });

  it('is null with seven closed days, and written the same whatever order it came in', () => {
    expect(readHours(closed)).toEqual({ hours: null, problems: {} });
    const hours = readHours({ ...closed, sat: '10:00-14:00' }).hours!;
    const { sat, ...rest } = hours;
    expect(JSON.stringify(canonicalHours({ sat, ...rest }))).toBe(JSON.stringify(hours));
  });

  it('groups consecutive days with the same hours', () => {
    const day = '13:00-16:00';
    const hours = readHours({
      mon: day,
      tue: day,
      wed: '',
      thu: day,
      fri: day,
      sat: '',
      sun: '',
    }).hours!;
    expect(groupHours(hours).map(({ from, to }) => `${from}-${to}`)).toEqual([
      'mon-tue',
      'wed-wed',
      'thu-fri',
      'sat-sun',
    ]);
  });

  it('gives whatever the API refuses inside a day to that day’s field', () => {
    expect(
      mapIssuePaths([
        { path: 'openingHours.mon.0.end', message: 'a' },
        { path: 'openingHours.tue', message: 'b' },
        { path: 'openingHours', message: 'c' },
      ]),
    ).toEqual({ 'openingHours.mon': 'a', 'openingHours.tue': 'b', openingHours: 'c' });
  });
});
