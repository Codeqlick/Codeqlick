import { describe, expect, it, vi } from 'vitest';
import type { Menu } from '../../generated/prisma/client.js';
import { formatMenuPrice } from '../menus/menu-content.js';
import { ManagedSitesService } from './managed-sites.service.js';
import { buildMenu } from './menu-site-content.js';

const NOW = new Date('2026-11-29T10:00:00Z');

function menu(over: Partial<Menu> = {}): Menu {
  return {
    id: 'm1',
    ownerId: 'u1',
    slug: 'bar-pepe',
    kind: 'MENU',
    businessName: 'Bar Pepe',
    language: 'ES',
    currency: 'EUR',
    title: 'Carta',
    intro: '',
    address: 'Calle Sierpes 1',
    openingNote: 'Cerrado los lunes',
    note: '',
    revision: 1,
    enabled: true,
    indexable: true,
    suspendedAt: null,
    suspendedReason: null,
    slugChangedAt: [],
    createdAt: NOW,
    updatedAt: NOW,
    content: {
      en: { title: 'Menu' },
      categories: [
        {
          key: 'cat00001',
          name: 'Entrantes',
          en: { name: 'Starters' },
          items: [
            { key: 'it000001', name: 'Oculto', hidden: true, en: { name: 'Hidden twin' } },
            {
              key: 'it000002',
              name: 'Croquetas',
              price: '9',
              allergens: ['milk'],
              en: { name: 'Croquettes' },
            },
            { key: 'it000003', name: 'Flan', price: 'desde 4', soldOut: true, en: {} },
          ],
        },
        { key: 'cat00002', name: 'Vacía', items: [{ key: 'it000004', name: 'X', hidden: true }] },
        {
          key: 'cat00003',
          name: 'Postres',
          en: { name: 'Desserts' },
          items: [{ key: 'it000005', name: 'Tarta', price: '5,5', en: { name: 'Cake' } }],
        },
      ],
    },
    ...over,
  } as Menu;
}

const plain = (text: string | undefined) => text?.replace(/[  ]/g, ' ');

describe('formatMenuPrice (the website formatMenuPrice vectors)', () => {
  it('formats a plain number for the language with the currency', () => {
    expect(plain(formatMenuPrice('12,50', 'EUR', 'ES'))).toBe('12,50 €');
    expect(formatMenuPrice('12.5', 'EUR', 'EN')).toBe('€12.50');
    expect(plain(formatMenuPrice('12', 'EUR', 'ES'))).toBe('12 €');
    expect(formatMenuPrice('9', 'GBP', 'EN')).toBe('£9');
    expect(formatMenuPrice('desde 9', 'EUR', 'ES')).toBe('desde 9');
    expect(formatMenuPrice('12 €', 'EUR', 'ES')).toBe('12 €');
    expect(formatMenuPrice(undefined, 'EUR', 'EN')).toBe('');
  });
});

describe('buildMenu (architecture 4.20, what a build gets)', () => {
  it("carries neither the menu's logo nor its accent colour (3b)", () => {
    const logo = '11111111-1111-4111-8111-111111111111.webp';
    const built = buildMenu(menu({ logo, accentColor: '#000000' }), true);
    expect(JSON.stringify(built)).not.toContain(logo);
    expect(JSON.stringify(built)).not.toContain('#000000');
    expect(built).toEqual(buildMenu(menu(), true));
  });

  it('carries no opening hours: the website has its own (3c)', () => {
    const week = { mon: [{ start: '07:11', end: '08:22' }] };
    const openingHours = { ...week, tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
    const built = buildMenu(menu({ openingHours }), true);
    expect(JSON.stringify(built)).not.toContain('07:11');
    expect(built).toEqual(buildMenu(menu(), true));
  });

  it('sends only what shows: no hidden item, no emptied category, the template additive fields', () => {
    const built = buildMenu(menu(), false)!;
    expect(built.menu.kind).toBe('MENU');
    expect(built.menu.managed).toBe(true);
    expect(built.menu.categories.map((category) => category.name)).toEqual([
      'Entrantes',
      'Postres',
    ]);
    expect(built.menu.categories[0]!.items).toEqual([
      { name: 'Croquetas', price: expect.stringMatching(/^9\s€$/), allergens: ['milk'] },
      { name: 'Flan', price: 'desde 4', soldOut: true },
    ]);
    expect(plain(built.menu.categories[1]!.items[0]!.price)).toBe('5,50 €');
    expect(JSON.stringify(built)).not.toContain('Oculto');
    expect(built.en).toBeUndefined();
  });

  it('does not send the business name, address or opening note', () => {
    const text = JSON.stringify(buildMenu(menu(), true));
    for (const own of ['Bar Pepe', 'Sierpes', 'Cerrado los lunes']) expect(text).not.toContain(own);
  });

  it('has no allergens in a catalogue', () => {
    const built = buildMenu(menu({ kind: 'CATALOGUE' }), false)!;
    expect(built.menu.kind).toBe('CATALOGUE');
    expect(JSON.stringify(built)).not.toContain('allergens');
  });

  it('builds the English version by position after the filter, falling back text by text', () => {
    const built = buildMenu(menu(), true)!;
    expect(built.en).toEqual({
      title: 'Menu',
      categories: [
        {
          name: 'Starters',
          items: [{ name: 'Croquettes', price: '€9' }, {}],
        },
        { name: 'Desserts', items: [{ name: 'Cake', price: '€5.50' }] },
      ],
    });
    // Positions line up with the Spanish list: two categories, 2 and 1 items.
    expect(built.en!.categories.map((c) => c.items.length)).toEqual([2, 1]);
  });

  it('sends the Spanish key empty for an optional text written only in English', () => {
    const content = {
      en: { intro: 'Welcome', note: 'Ask us' },
      categories: [
        {
          key: 'c1',
          name: 'A',
          items: [
            { key: 'i1', name: 'B', en: { description: 'Fresh', price: 'from 5' } },
            { key: 'i2', name: 'C', description: 'Casero', price: '3' },
          ],
        },
      ],
    };
    const built = buildMenu(menu({ content }), true)!;
    expect(built.menu.intro).toBe('');
    expect(built.menu.note).toBe('');
    expect(built.menu.categories[0]!.items[0]).toEqual({ name: 'B', description: '', price: '' });
    expect(built.en!.categories[0]!.items[0]).toEqual({ description: 'Fresh', price: 'from 5' });
    // Without the English version nothing changes.
    expect(buildMenu(menu({ content }), false)!.menu.intro).toBeUndefined();
  });

  it('leaves the English version out when no visible text has a twin', () => {
    const content = { categories: [{ key: 'c1', name: 'A', items: [{ key: 'i1', name: 'B' }] }] };
    expect(buildMenu(menu({ content }), true)!.en).toBeUndefined();
    const hiddenTwin = {
      categories: [
        {
          key: 'c1',
          name: 'A',
          items: [
            { key: 'i1', name: 'B' },
            { key: 'i2', name: 'C', hidden: true, en: { name: 'Hidden' } },
          ],
        },
      ],
    };
    expect(buildMenu(menu({ content: hiddenTwin }), true)!.en).toBeUndefined();
  });

  it('leaves the menu out when paused, suspended or without a visible item', () => {
    expect(buildMenu(menu({ enabled: false }), false)).toBeNull();
    expect(buildMenu(menu({ suspendedAt: NOW }), false)).toBeNull();
    const hidden = {
      categories: [{ key: 'c1', name: 'A', items: [{ key: 'i1', name: 'B', hidden: true }] }],
    };
    expect(buildMenu(menu({ content: hidden }), false)).toBeNull();
    expect(buildMenu(menu({ content: { categories: [] } }), false)).toBeNull();
  });
});

describe('ManagedSitesService.composeContent (architecture 4.20, what a build gets)', () => {
  const oldMenu = { title: 'Viejo', categories: [{ name: 'X', items: [{ name: 'Y' }] }] };
  const content = {
    business: { name: 'Bar' },
    menu: oldMenu,
    english: true,
    en: { menu: { title: 'Old' }, hero: { title: 'Hi' } },
  };
  const site = (over: Record<string, unknown> = {}) =>
    ({
      menuEnabled: true,
      menuId: 'm1',
      menuMigratedAt: NOW,
      ...over,
    }) as never;
  const service = (row: Menu | null) =>
    new ManagedSitesService(
      { findMenu: vi.fn().mockResolvedValue(row) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { beforeSiteDeletion: vi.fn(), afterSiteDeletion: vi.fn() } as never,
    );

  it('takes the menu only from the linked menu, ignoring the content menu and its English', async () => {
    const out = await service(menu()).composeContent(site(), content);
    expect(out.menuIncluded).toBe(true);
    expect(out.content.menu).toMatchObject({ managed: true, title: 'Carta' });
    expect(JSON.stringify(out.content)).not.toContain('Viejo');
    // The site's other English texts stay; its own en.menu is replaced by the twins'.
    expect(out.content.en).toMatchObject({ hero: { title: 'Hi' }, menu: { title: 'Menu' } });
    expect(JSON.stringify(out.content.en)).not.toContain('Old');
  });

  it('never brings the old menu back once migrated, unlinked, paused or with the extra off', async () => {
    for (const [row, over] of [
      [null, { menuId: null }],
      [menu({ enabled: false }), {}],
      [menu({ suspendedAt: NOW }), {}],
      [menu(), { menuEnabled: false }],
    ] as const) {
      const out = await service(row).composeContent(site(over), content);
      expect(out.menuIncluded).toBe(false);
      expect(out.content.menu).toBeUndefined();
      expect(JSON.stringify(out.content)).not.toContain('Viejo');
    }
  });

  it('sends the English version only while the site has it on', async () => {
    const out = await service(menu()).composeContent(site(), { ...content, english: false });
    expect(out.content).not.toHaveProperty('en');
    expect(out.content).not.toHaveProperty('english');
    expect(out.content.menu).toBeDefined();
  });

  it('keeps the old behaviour for a site that was never migrated or linked', async () => {
    const legacy = site({ menuId: null, menuMigratedAt: null });
    const on = await service(null).composeContent(legacy, content);
    expect(on.content.menu).toEqual(oldMenu);
    expect(on.content.en).toEqual(content.en);
    const off = await service(null).composeContent(
      site({ menuId: null, menuMigratedAt: null, menuEnabled: false }),
      content,
    );
    expect(off.content.menu).toBeUndefined();
  });

  it("sends an item's photo as a file of this menu's folder, never a hidden item's (3a)", () => {
    const shown = '11111111-1111-4111-8111-111111111111.webp';
    const secret = '22222222-2222-4222-8222-222222222222.webp';
    const content = {
      categories: [
        {
          key: 'cat00001',
          name: 'Platos',
          items: [
            { key: 'it000001', name: 'Paella', photo: shown, en: { name: 'Rice' } },
            { key: 'it000002', name: 'Secreto', hidden: true, photo: secret },
            { key: 'it000003', name: 'Raro', photo: '../otro.webp' },
          ],
        },
      ],
    };
    const row = menu({ content });
    const built = buildMenu(row, true)!;
    expect(built.menu.categories[0]!.items).toEqual([
      { name: 'Paella', photo: { file: `menu-photos/${row.id}/${shown}`, alt: 'Paella' } },
      { name: 'Raro' },
    ]);
    expect(JSON.stringify(built)).not.toContain(secret);
    // A photo is not translated: the English texts carry none.
    expect(JSON.stringify(built.en)).not.toContain('webp');
  });
});
