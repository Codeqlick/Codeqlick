import { describe, expect, it } from 'vitest';
import {
  hasEnglish,
  parseContent,
  publicContent,
  resolveEnglish,
  withItemFlags,
  withoutAllergens,
  withoutEnglish,
  type MenuContent,
} from './menu-content.js';
import { menuLimits } from './menu-limits.js';

const limits = menuLimits({ id: 'u' });
const parse = (input: unknown, kind: 'MENU' | 'CATALOGUE' = 'MENU', language: 'EN' | 'ES' = 'ES') =>
  parseContent(input, { kind, limits, language });

describe('English twins (architecture 4.20, part 2a)', () => {
  const twins = {
    en: { title: 'Menu', intro: ' ', note: 'Ask us' },
    categories: [
      {
        key: 'cat00001',
        name: 'Entrantes',
        en: { name: 'Starters' },
        items: [
          {
            key: 'it000001',
            name: 'Croquetas',
            description: 'De jamón',
            price: 'desde 9',
            en: { name: 'Croquettes', description: '', price: 'from 9' },
          },
          { key: 'it000002', name: 'Secreto', hidden: true, en: { name: 'Secret' } },
          { key: 'it000003', name: 'Flan', en: {} },
        ],
      },
    ],
  };

  it('accepts twins and leaves out blank ones and empty en objects', () => {
    const result = parse(twins);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content.en).toEqual({ title: 'Menu', note: 'Ask us' });
    expect(result.content.categories[0]?.en).toEqual({ name: 'Starters' });
    const stored = result.content.categories[0]?.items ?? [];
    expect(stored[0]?.en).toEqual({ name: 'Croquettes', price: 'from 9' });
    expect(stored[2]).toEqual({ key: 'it000003', name: 'Flan' });
    expect(parse({ en: {}, categories: [{ name: 'A', en: { name: '  ' }, items: [] }] })).toEqual({
      ok: true,
      content: { categories: [{ key: expect.any(String), name: 'A', items: [] }] },
    });
  });

  it('refuses unknown keys in an en, with the path', () => {
    const result = parse({
      categories: [{ name: 'A', items: [{ name: 'x', en: { name: 'x', allergens: [] } }] }],
    });
    expect(result).toMatchObject({
      ok: false,
      errors: [{ path: 'content.categories.0.items.0.en' }],
    });
    expect(parse({ en: { price: '1' }, categories: [{ name: 'A', items: [] }] }).ok).toBe(false);
    expect(parse({ categories: [{ name: 'A', en: { x: 'y' }, items: [] }] }).ok).toBe(false);
  });

  it('gives every twin the limit and the plain-text rules of its original', () => {
    const ok = (en: Record<string, string>, where: 'top' | 'category' | 'item') => {
      const input =
        where === 'top'
          ? { en, categories: [{ name: 'A', items: [] }] }
          : where === 'category'
            ? { categories: [{ name: 'A', en, items: [] }] }
            : { categories: [{ name: 'A', items: [{ name: 'x', en }] }] };
      return parse(input).ok;
    };
    expect(ok({ title: 'a'.repeat(80) }, 'top')).toBe(true);
    expect(ok({ title: 'a'.repeat(81) }, 'top')).toBe(false);
    expect(ok({ intro: 'a'.repeat(300) }, 'top')).toBe(true);
    expect(ok({ intro: 'a'.repeat(301) }, 'top')).toBe(false);
    expect(ok({ openingNote: 'a'.repeat(301) }, 'top')).toBe(false);
    expect(ok({ note: 'a'.repeat(301) }, 'top')).toBe(false);
    expect(ok({ name: 'a'.repeat(61) }, 'category')).toBe(false);
    expect(ok({ name: 'a'.repeat(81) }, 'item')).toBe(false);
    expect(ok({ description: 'a'.repeat(201) }, 'item')).toBe(false);
    expect(ok({ price: 'a'.repeat(21) }, 'item')).toBe(false);
    expect(ok({ name: 'see www.x.com' }, 'item')).toBe(false);
    expect(ok({ name: 'line\nbreak' }, 'category')).toBe(false);
    expect(ok({ note: 'https://x.com' }, 'top')).toBe(false);
  });

  it('counts the twins in the 200 KB cap', () => {
    const full = {
      categories: Array.from({ length: 20 }, (_, c) => ({
        name: 'c',
        items: Array.from({ length: 60 }, (_unused, i) => ({
          name: 'n',
          key: `${c.toString().padStart(2, '0')}${i.toString().padStart(2, '0')}abcd`,
          en: { name: 'n'.repeat(80), description: 'd'.repeat(200), price: 'p'.repeat(20) },
        })),
      })),
    };
    expect(parse(full)).toEqual({
      ok: false,
      errors: [{ path: 'content', message: 'The content is over 200 KB' }],
    });
  });

  it('refuses an en anywhere in a menu in English, even an empty one', () => {
    const result = parse(
      {
        en: {},
        categories: [{ name: 'A', en: {}, items: [{ name: 'x', en: { name: 'y' } }] }],
      },
      'MENU',
      'EN',
    );
    expect(result).toEqual({
      ok: false,
      errors: [
        { path: 'content.en', message: expect.any(String) },
        { path: 'content.categories.0.en', message: expect.any(String) },
        { path: 'content.categories.0.items.0.en', message: expect.any(String) },
      ],
    });
    expect(parse({ categories: [{ name: 'A', items: [{ name: 'x' }] }] }, 'MENU', 'EN').ok).toBe(
      true,
    );
  });

  it('keeps the twins when an item changes or a menu becomes a catalogue', () => {
    const stored = twins as unknown as MenuContent;
    const flagged = withItemFlags(stored, 'it000001', { soldOut: true });
    expect(flagged?.en).toEqual(twins.en);
    expect(flagged?.categories[0]?.en).toEqual({ name: 'Starters' });
    expect(flagged?.categories[0]?.items[0]).toMatchObject({
      soldOut: true,
      en: { name: 'Croquettes' },
    });
    const catalogue = withoutAllergens(stored);
    expect(catalogue.en).toEqual(twins.en);
    expect(catalogue.categories[0]?.items[1]?.en).toEqual({ name: 'Secret' });
  });

  it('drops hidden items with their twins, and counts only the visible ones', () => {
    const visible = publicContent(twins as unknown as MenuContent, 'MENU');
    expect(visible.categories[0]?.items.map((item) => item.key)).toEqual(['it000001', 'it000003']);
    expect(JSON.stringify(visible)).not.toContain('Secret');
    expect(hasEnglish(visible)).toBe(true);

    const onlyHidden: MenuContent = {
      categories: [
        {
          key: 'cat00001',
          name: 'A',
          items: [
            { key: 'it000001', name: 'x', hidden: true, en: { name: 'x' } },
            { key: 'it000002', name: 'y' },
          ],
        },
      ],
    };
    expect(hasEnglish(publicContent(onlyHidden, 'MENU'))).toBe(false);
    // The twin of a category whose items are all hidden does not count either.
    const emptied: MenuContent = {
      categories: [
        {
          key: 'cat00001',
          name: 'A',
          en: { name: 'a' },
          items: [{ key: 'it000001', name: 'x', hidden: true }],
        },
        { key: 'cat00002', name: 'B', items: [{ key: 'it000002', name: 'y' }] },
      ],
    };
    expect(hasEnglish(publicContent(emptied, 'MENU'))).toBe(false);
    expect(hasEnglish(publicContent({ en: { note: 'x' }, categories: [] }, 'MENU'))).toBe(true);
  });

  it('resolves twin over original, falls back text by text, and leaves no en behind', () => {
    const visible = publicContent(twins as unknown as MenuContent, 'MENU');
    const resolved = resolveEnglish(visible);
    expect(resolved.categories[0]?.name).toBe('Starters');
    expect(resolved.categories[0]?.items).toEqual([
      { key: 'it000001', name: 'Croquettes', description: 'De jamón', price: 'from 9' },
      { key: 'it000003', name: 'Flan' },
    ]);
    expect(JSON.stringify(resolved)).not.toContain('"en"');
    expect(JSON.stringify(withoutEnglish(visible))).not.toContain('"en"');
    expect(withoutEnglish(visible).categories[0]?.items[0]?.name).toBe('Croquetas');
  });

  it('drops the twin price of a number-only price, on save and in the public rules', () => {
    const saved = parse({
      categories: [
        {
          name: 'A',
          items: [
            { name: 'x', price: '12,50', en: { name: 'x', price: '12.50' } },
            { name: 'y', price: '12,50', en: { price: '12.50' } },
            { name: 'z', price: 'desde 9', en: { price: 'from 9' } },
          ],
        },
      ],
    });
    expect(saved.ok && saved.content.categories[0]?.items.map((item) => item.en)).toEqual([
      { name: 'x' },
      undefined,
      { price: 'from 9' },
    ]);
    // Content stored before the rule: ignored by the English page and by hasEnglish.
    const stored: MenuContent = {
      categories: [
        {
          key: 'cat00001',
          name: 'A',
          items: [{ key: 'it000001', name: 'x', price: '9', en: { price: '9.00' } }],
        },
      ],
    };
    expect(resolveEnglish(publicContent(stored, 'MENU')).categories[0]?.items[0]?.price).toBe('9');
    expect(hasEnglish(publicContent(stored, 'MENU'))).toBe(false);
  });

  it('leaves the content of a menu without twins byte for byte as it was', () => {
    const plain: MenuContent = {
      categories: [
        { key: 'cat00001', name: 'A', items: [{ key: 'it000001', name: 'x', price: '3' }] },
      ],
    };
    expect(JSON.stringify(publicContent(plain, 'MENU'))).toBe(JSON.stringify(plain));
    expect(JSON.stringify(withoutEnglish(publicContent(plain, 'MENU')))).toBe(
      JSON.stringify(plain),
    );
  });
});
