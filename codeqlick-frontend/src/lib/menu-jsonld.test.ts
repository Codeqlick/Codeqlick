import { describe, expect, it } from 'vitest';
import type { MenuItem, PublicMenu } from './menu';
import { menuJsonLd } from './menu-jsonld';

const menuId = '11111111-2222-4333-8444-555555555555';
const photo = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';
const logo = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';
const address = { url: 'https://menu.example/es/bar-alba', origin: 'https://menu.example' };

const menu = (items: MenuItem[], extra: Partial<PublicMenu> = {}): PublicMenu => ({
  id: menuId,
  slug: 'bar-alba',
  kind: 'MENU',
  businessName: 'Bar Alba',
  language: 'ES',
  currency: 'EUR',
  title: 'Carta',
  intro: '',
  address: '',
  openingNote: 'Festivos cerrado',
  note: '',
  indexable: true,
  showBadge: true,
  hasEnglish: false,
  textsLanguage: 'ES',
  logo: null,
  accentColor: null,
  openingHours: null,
  site: null,
  content: { categories: [{ name: 'Entrantes', items }] },
  ...extra,
});

describe('the schema.org markup of a menu (architecture 4.20, 3c)', () => {
  it('describes a menu as a restaurant with its sections, items and offers', () => {
    const items: MenuItem[] = [
      { name: 'Croquetas', description: 'De jamón', price: '8,50', photo, allergens: ['gluten'] },
    ];
    expect(menuJsonLd(menu(items, { address: 'Calle Mayor 1', logo }), address)).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Restaurant',
      name: 'Bar Alba',
      url: address.url,
      address: 'Calle Mayor 1',
      logo: `https://menu.example/menu-photo/${menuId}/${logo}`,
      hasMenu: {
        '@type': 'Menu',
        name: 'Carta',
        inLanguage: 'es',
        hasMenuSection: [
          {
            '@type': 'MenuSection',
            name: 'Entrantes',
            hasMenuItem: [
              {
                '@type': 'MenuItem',
                name: 'Croquetas',
                description: 'De jamón',
                image: `https://menu.example/menu-photo/${menuId}/${photo}`,
                offers: { '@type': 'Offer', price: '8.50', priceCurrency: 'EUR' },
              },
            ],
          },
        ],
      },
    });
  });

  it('writes one entry of hours per range, leaving closed days and the note out', () => {
    const openingHours = {
      mon: [
        { start: '13:00', end: '16:00' },
        { start: '20:00', end: '02:00' },
      ],
      tue: [],
      wed: [],
      thu: [],
      fri: [],
      sat: [],
      sun: [{ start: '12:00', end: '17:00' }],
    };
    const data = menuJsonLd(menu([{ name: 'Pan' }], { openingHours }), address);
    const entry = (dayOfWeek: string, opens: string, closes: string) => ({
      '@type': 'OpeningHoursSpecification',
      dayOfWeek,
      opens,
      closes,
    });
    expect(data?.openingHoursSpecification).toEqual([
      entry('Monday', '13:00', '16:00'),
      entry('Monday', '20:00', '02:00'),
      entry('Sunday', '12:00', '17:00'),
    ]);
    expect(JSON.stringify(data)).not.toContain('Festivos');
  });

  it('leaves hidden items and text prices out, and says what is sold out', () => {
    const json = JSON.stringify(
      menuJsonLd(
        menu([
          { name: 'Secreto', price: '3', hidden: true },
          { name: 'Pescado', price: 'desde 9' },
          { name: 'Tarta', price: '5', soldOut: true },
        ]),
        address,
      ),
    );
    expect(json).not.toContain('Secreto');
    expect(json).not.toContain('desde 9');
    expect(json).toContain('{"@type":"MenuItem","name":"Pescado"}');
    expect(json).toContain(
      '"offers":{"@type":"Offer","price":"5","priceCurrency":"EUR","availability":"https://schema.org/OutOfStock"}',
    );
  });

  it('describes a catalogue as a store with its offers of products', () => {
    const data = menuJsonLd(
      menu([{ name: 'Jarrón', price: '12.5', soldOut: true }, { name: 'Plato' }], {
        kind: 'CATALOGUE',
      }),
      address,
    );
    expect(data).toMatchObject({ '@type': 'Store', name: 'Bar Alba' });
    expect(data).not.toHaveProperty('hasMenu');
    expect(data?.hasOfferCatalog).toEqual({
      '@type': 'OfferCatalog',
      name: 'Carta',
      itemListElement: [
        {
          '@type': 'OfferCatalog',
          name: 'Entrantes',
          itemListElement: [
            {
              '@type': 'Offer',
              price: '12.5',
              priceCurrency: 'EUR',
              availability: 'https://schema.org/OutOfStock',
              itemOffered: { '@type': 'Product', name: 'Jarrón' },
            },
            { '@type': 'Offer', itemOffered: { '@type': 'Product', name: 'Plato' } },
          ],
        },
      ],
    });
  });

  it('is nothing for a menu hidden from search engines or shown inside a website', () => {
    const items = [{ name: 'Pan' }];
    expect(menuJsonLd(menu(items, { indexable: false }), address)).toBeNull();
    const site = { origin: 'https://bar-alba.es', english: false };
    expect(menuJsonLd(menu(items, { site }), address)).toBeNull();
  });
});
