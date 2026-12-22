import { describe, expect, it } from 'vitest';
import type { Menu } from '../../generated/prisma/client.js';
import { buildMenu } from '../managed-sites/menu-site-content.js';
import {
  parseContent,
  publicContent,
  resolveTwin,
  translationsOf,
  withItemFlags,
  withoutAllergens,
  withoutTwins,
  type MenuContent,
} from './menu-content.js';
import { menuLimits } from './menu-limits.js';
import { publicMenuQuerySchema } from './menus.schemas.js';

const limits = menuLimits({ id: 'u' });
const parse = (input: unknown, language: 'EN' | 'ES' = 'ES') =>
  parseContent(input, { kind: 'MENU', limits, language });

const NEW = ['fr', 'de'] as const;
const NO_TWIN = /"(en|fr|de)":/;

/** A content with every text in its three twins, a hidden item and an item with none. */
const content: MenuContent = {
  en: { title: 'Menu', note: 'Ask us' },
  fr: { title: 'Carte', intro: 'Bienvenue', openingNote: 'Fermé le lundi' },
  de: { title: 'Speisekarte' },
  categories: [
    {
      key: 'cat00001',
      name: 'Entrantes',
      en: { name: 'Starters' },
      fr: { name: 'Entrées' },
      de: { name: 'Vorspeisen' },
      items: [
        {
          key: 'it000001',
          name: 'Croquetas',
          description: 'De jamón',
          price: 'desde 9',
          en: { name: 'Croquettes', price: 'from 9' },
          fr: { name: 'Croquettes maison', description: 'Au jambon', price: 'dès 9' },
          de: { name: 'Kroketten' },
        },
        {
          key: 'it000002',
          name: 'Secreto',
          hidden: true,
          en: { name: 'Secret' },
          fr: { name: 'Secret caché' },
          de: { name: 'Geheim' },
        },
        { key: 'it000003', name: 'Flan', price: '4' },
      ],
    },
  ],
};

describe('French and German twins (architecture 4.20, 3d)', () => {
  it('stores fr and de with their texts, leaving out blank ones and empty objects', () => {
    const result = parse(content);
    expect(result).toEqual({ ok: true, content: expect.anything() });
    if (!result.ok) return;
    expect(result.content).toEqual(content);
    expect(
      parse({
        fr: {},
        de: { note: ' ' },
        categories: [{ name: 'A', fr: { name: ' ' }, items: [] }],
      }),
    ).toEqual({
      ok: true,
      content: { categories: [{ key: expect.any(String), name: 'A', items: [] }] },
    });
  });

  it.each(NEW)('gives %s the keys, limits and plain-text rules of en', (code) => {
    const ok = (twin: Record<string, unknown>, where: 'top' | 'category' | 'item') => {
      const input =
        where === 'top'
          ? { [code]: twin, categories: [{ name: 'A', items: [] }] }
          : where === 'category'
            ? { categories: [{ name: 'A', [code]: twin, items: [] }] }
            : { categories: [{ name: 'A', items: [{ name: 'x', [code]: twin }] }] };
      return parse(input).ok;
    };
    for (const [field, max, where] of [
      ['title', 80, 'top'],
      ['intro', 300, 'top'],
      ['openingNote', 300, 'top'],
      ['note', 300, 'top'],
      ['name', 60, 'category'],
      ['name', 80, 'item'],
      ['description', 200, 'item'],
      ['price', 20, 'item'],
    ] as const) {
      expect(ok({ [field]: 'a'.repeat(max) }, where)).toBe(true);
      expect(ok({ [field]: 'a'.repeat(max + 1) }, where)).toBe(false);
    }
    expect(ok({ price: '1' }, 'top')).toBe(false);
    expect(ok({ description: 'x' }, 'category')).toBe(false);
    expect(ok({ allergens: [] }, 'item')).toBe(false);
    expect(ok({ name: 'see www.x.com' }, 'item')).toBe(false);
    expect(ok({ name: 'line\nbreak' }, 'category')).toBe(false);
    expect(ok({ note: 'https://x.com' }, 'top')).toBe(false);
  });

  it('refuses another language', () => {
    expect(parse({ it: {}, categories: [{ name: 'A', items: [] }] }).ok).toBe(false);
  });

  it.each(NEW)('does not store the %s price of a number-only price', (code) => {
    const result = parse({
      categories: [
        {
          name: 'A',
          items: [
            { name: 'x', price: '12,50', [code]: { name: 'x', price: '12.50' } },
            { name: 'y', price: '12,50', [code]: { price: '12.50' } },
          ],
        },
      ],
    });
    expect(result.ok && result.content.categories[0]?.items.map((item) => item[code])).toEqual([
      { name: 'x' },
      undefined,
    ]);
  });

  it.each(NEW)('counts %s in the 200 KB cap, together with the rest', (code) => {
    const full = (twin: boolean) => ({
      categories: Array.from({ length: 20 }, (_, c) => ({
        name: 'c',
        items: Array.from({ length: 60 }, (_unused, i) => ({
          name: 'n',
          key: `${c.toString().padStart(2, '0')}${i.toString().padStart(2, '0')}abcd`,
          ...(twin
            ? { [code]: { name: 'n'.repeat(80), description: 'd'.repeat(200), price: 'p' } }
            : {}),
        })),
      })),
    });
    expect(parse(full(false)).ok).toBe(true);
    expect(parse(full(true))).toEqual({
      ok: false,
      errors: [{ path: 'content', message: 'The content is over 200 KB' }],
    });
  });

  it('accepts fr and de on a menu in English and still refuses en', () => {
    const { en: _en, ...rest } = content;
    const frenchAndGerman = {
      ...rest,
      categories: rest.categories.map(({ en: _category, items, ...category }) => ({
        ...category,
        items: items.map(({ en: _item, ...item }) => item),
      })),
    };
    expect(parse(frenchAndGerman, 'EN').ok).toBe(true);
    expect(parse(content, 'EN')).toMatchObject({
      ok: false,
      errors: [
        { path: 'content.en' },
        { path: 'content.categories.0.en' },
        { path: 'content.categories.0.items.0.en' },
        { path: 'content.categories.0.items.1.en' },
      ],
    });
  });

  it('keeps fr and de with the quick change and when becoming a catalogue', () => {
    const flagged = withItemFlags(content, 'it000001', { soldOut: true });
    expect(flagged?.fr).toEqual(content.fr);
    expect(flagged?.categories[0]?.de).toEqual({ name: 'Vorspeisen' });
    expect(flagged?.categories[0]?.items[0]).toMatchObject({
      soldOut: true,
      fr: { name: 'Croquettes maison' },
      de: { name: 'Kroketten' },
    });
    const catalogue = withoutAllergens(content);
    expect(catalogue.de).toEqual(content.de);
    expect(catalogue.categories[0]?.items[1]?.fr).toEqual({ name: 'Secret caché' });
  });

  it('resolves each language, twin over original, text by text, and leaves no twin behind', () => {
    const visible = publicContent(content, 'MENU');
    expect(visible.fr).toEqual(content.fr);
    expect(visible.categories[0]?.de).toEqual({ name: 'Vorspeisen' });

    const french = resolveTwin(visible, 'fr');
    expect(french.categories[0]?.name).toBe('Entrées');
    expect(french.categories[0]?.items).toEqual([
      {
        key: 'it000001',
        name: 'Croquettes maison',
        description: 'Au jambon',
        price: 'dès 9',
      },
      { key: 'it000003', name: 'Flan', price: '4' },
    ]);
    const german = resolveTwin(visible, 'de');
    expect(german.categories[0]?.name).toBe('Vorspeisen');
    expect(german.categories[0]?.items[0]).toEqual({
      key: 'it000001',
      name: 'Kroketten',
      description: 'De jamón',
      price: 'desde 9',
    });
    for (const answer of [french, german, resolveTwin(visible, 'en'), withoutTwins(visible)]) {
      expect(JSON.stringify(answer)).not.toMatch(NO_TWIN);
    }
    expect(withoutTwins(visible).categories[0]?.name).toBe('Entrantes');
  });

  it('lists the translations in order, never the menu’s own language', () => {
    const visible = publicContent(content, 'MENU');
    expect(translationsOf(visible, 'ES')).toEqual(['EN', 'FR', 'DE']);
    expect(translationsOf(visible, 'EN')).toEqual(['FR', 'DE']);
    expect(translationsOf({ categories: [] }, 'ES')).toEqual([]);
  });

  it.each(NEW)('does not count %s on a hidden item or an emptied category', (code) => {
    const hidden: MenuContent = {
      categories: [
        {
          key: 'cat00001',
          name: 'A',
          [code]: { name: 'a' },
          items: [{ key: 'it000001', name: 'x', hidden: true, [code]: { name: 'x' } }],
        },
        { key: 'cat00002', name: 'B', items: [{ key: 'it000002', name: 'y' }] },
      ],
    };
    expect(translationsOf(publicContent(hidden, 'MENU'), 'ES')).toEqual([]);
    const top = publicContent({ [code]: { note: 'x' }, categories: [] }, 'MENU');
    expect(translationsOf(top, 'ES')).toEqual([code.toUpperCase()]);
  });

  it('sends neither French nor German to the linked website', () => {
    const menu = {
      id: 'm1',
      kind: 'MENU',
      language: 'ES',
      currency: 'EUR',
      title: 'Carta',
      intro: '',
      note: '',
      enabled: true,
      suspendedAt: null,
      content,
    } as unknown as Menu;
    const frenchAndGerman =
      /Carte|Bienvenue|Fermé|Speisekarte|Entrées|Vorspeisen|maison|jambon|dès|Kroketten/;
    for (const withEnglish of [true, false]) {
      const built = buildMenu(menu, withEnglish);
      expect(built).not.toBeNull();
      expect(JSON.stringify(built)).not.toMatch(frenchAndGerman);
      expect(JSON.stringify(built)).not.toMatch(/"(fr|de)":/);
    }
    // With only French and German written there is no English version to build.
    const { en: _en, ...rest } = content;
    const noEnglish = {
      ...rest,
      categories: rest.categories.map(({ en: _category, items, ...category }) => ({
        ...category,
        items: items.map(({ en: _item, ...item }) => item),
      })),
    };
    expect(buildMenu({ ...menu, content: noEnglish } as unknown as Menu, true)).not.toHaveProperty(
      'en',
    );
  });

  it('takes lang=en, es, fr or de and nothing else', () => {
    for (const lang of ['en', 'es', 'fr', 'de', undefined]) {
      expect(publicMenuQuerySchema.safeParse({ lang }).success).toBe(true);
    }
    for (const lang of ['it', 'FR', '', ['fr', 'de']]) {
      expect(publicMenuQuerySchema.safeParse({ lang }).success).toBe(false);
    }
  });
});
