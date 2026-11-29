import { describe, expect, it } from 'vitest';
import { issueNote, planMenuMigration, slugCandidates } from './menu-migration.js';

const business = { name: 'Bar Pepe' };
const menu = {
  title: 'Carta',
  intro: 'Todo casero',
  categories: [
    {
      name: 'Entrantes',
      items: [
        { name: 'Croquetas', price: '9', allergens: ['milk', 'gluten'] },
        { name: 'Ensalada', description: 'De la huerta' },
      ],
    },
  ],
  note: 'IVA incluido',
};
/** The issues of a plan that must have been refused. */
const refusedWith = (result: ReturnType<typeof planMenuMigration>) =>
  result.ok ? [] : result.issues;
const plan = (content: object, draftContent: unknown = null) =>
  planMenuMigration({ content: { business, ...content }, draftContent }, 'c1');

describe('planMenuMigration (architecture 4.20, migration)', () => {
  it('maps the menu and its English twins by position, ignoring those beyond the list', () => {
    const result = plan({
      menu,
      en: {
        menu: {
          title: 'Menu',
          note: 'VAT included',
          categories: [
            {
              name: 'Starters',
              items: [{ name: 'Croquettes' }, { description: 'Fresh' }, { name: 'Beyond' }],
            },
            { name: 'Beyond category' },
          ],
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.menu).toMatchObject({
      businessName: 'Bar Pepe',
      title: 'Carta',
      intro: 'Todo casero',
      note: 'IVA incluido',
    });
    expect(result.normalized).toEqual([]);
    const { content } = result.menu;
    expect(content.en).toEqual({ title: 'Menu', note: 'VAT included' });
    expect(content.categories).toHaveLength(1);
    expect(content.categories[0]!.en).toEqual({ name: 'Starters' });
    expect(content.categories[0]!.items.map((item) => item.en)).toEqual([
      { name: 'Croquettes' },
      { description: 'Fresh' },
    ]);
    // Allergens keep the regulation's order and every item and category gets a key.
    expect(content.categories[0]!.items[0]!.allergens).toEqual(['gluten', 'milk']);
    expect(content.categories[0]!.key).toMatch(/^[a-z0-9]{8}$/);
  });

  it('turns control characters into one space and says where, changing nothing else', () => {
    const result = plan({
      menu: {
        title: 'Carta',
        categories: [
          { name: 'Platos', items: [{ name: 'Arroz\r\ncon\tpollo', description: 'Rico' }] },
        ],
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.menu.content.categories[0]!.items[0]!.name).toBe('Arroz con pollo');
    expect(result.normalized).toEqual(['menu.categories.0.items.0.name']);
  });

  it('refuses, never truncating, what the app refuses, with the path in the site content', () => {
    const result = plan({
      menu: {
        title: 'Carta',
        intro: 'Visítanos en www.bar.example',
        categories: [
          {
            name: 'N'.repeat(70),
            items: [{ name: 'I'.repeat(90), description: 'D'.repeat(201), price: 'P'.repeat(21) }],
          },
        ],
      },
      en: {
        menu: {
          categories: [{ name: 'C'.repeat(61), items: [{ name: 'E'.repeat(81) }] }],
        },
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((issue) => issue.path).toSorted()).toEqual(
      [
        'menu.intro',
        'menu.categories.0.name',
        'menu.categories.0.items.0.name',
        'menu.categories.0.items.0.description',
        'menu.categories.0.items.0.price',
        'en.menu.categories.0.name',
        'en.menu.categories.0.items.0.name',
      ].toSorted(),
    );
  });

  it('refuses a menu over 200 KB', () => {
    const items = Array.from({ length: 60 }, (_v, i) => ({
      name: `Plato ${i}`,
      description: 'd'.repeat(200),
    }));
    const categories = Array.from({ length: 20 }, (_v, c) => ({ name: `Cat ${c}`, items }));
    const result = plan({ menu: { title: 'Carta', categories } });
    expect(refusedWith(result)).toEqual([
      { path: 'menu', message: expect.stringContaining('200 KB') },
    ]);
  });

  it('refuses a title that is only control characters', () => {
    const result = plan({ menu: { ...menu, title: '' } });
    expect(refusedWith(result).map((issue) => issue.path)).toContain('menu.title');
  });

  it('refuses a business name the app cannot hold', () => {
    const result = planMenuMigration(
      { content: { business: { name: 'B'.repeat(81) }, menu }, draftContent: null },
      'c1',
    );
    expect(result.ok).toBe(false);
  });

  it('refuses while an unpublished draft has another menu or English menu', () => {
    const different = plan({ menu }, { business, menu: { ...menu, title: 'Otra' } });
    expect(refusedWith(different)[0]).toMatchObject({
      path: 'draft',
      message: expect.stringContaining('publish or discard the draft'),
    });
    const english = plan({ menu }, { business, menu, en: { menu: { title: 'New' } } });
    expect(english.ok).toBe(false);
    // The same menu in the draft, with other edits, does not stop it.
    expect(plan({ menu }, { business, menu, hero: { title: 'Otro' } }).ok).toBe(true);
  });
});

describe('slugCandidates', () => {
  it('starts with the site slug, then -carta and -carta-2, cut to 40', () => {
    expect(slugCandidates('bar-pepe').slice(0, 3)).toEqual([
      'bar-pepe',
      'bar-pepe-carta',
      'bar-pepe-carta-2',
    ]);
    const long = 'a'.repeat(45);
    for (const slug of slugCandidates(long)) expect(slug.length).toBeLessThanOrEqual(40);
    expect(slugCandidates(long)[1]).toBe(`${'a'.repeat(34)}-carta`);
  });

  it('skips the invalid and reserved ones but allows `codeqlick`', () => {
    expect(slugCandidates('ab')[0]).toBe('ab-carta');
    expect(slugCandidates('editar')[0]).toBe('editar-carta');
    expect(slugCandidates('codeqlick-demo')[0]).toBe('codeqlick-demo');
  });
});

describe('issueNote', () => {
  it('lists `path: problem` lines up to 2000 characters', () => {
    expect(issueNote([{ path: 'menu.intro', message: 'Links are not allowed in a menu' }])).toBe(
      'menu.intro: Links are not allowed in a menu',
    );
    const many = Array.from({ length: 100 }, (_v, i) => ({
      path: `menu.p${i}`,
      message: 'x'.repeat(50),
    }));
    expect(issueNote(many).length).toBeLessThanOrEqual(2000);
  });
});
