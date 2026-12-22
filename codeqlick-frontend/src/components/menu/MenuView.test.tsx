import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MenuItem, MenuLabels } from '@/lib/menu';
import { MenuView, type MenuViewData } from './MenuView';

const menuId = '11111111-2222-4333-8444-555555555555';
const file = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';
const src = `/menu-photo/${menuId}/${file}`;

const labels = {
  jump: 'Jump',
  soldOut: 'Sold out',
  contains: 'Contains:',
  allergenNote: 'Ask us',
  madeWith: 'Made with Codeqlick',
  allergens: {},
  hours: 'Horario',
  closed: 'Cerrado',
  days: {
    mon: 'Lunes',
    tue: 'Martes',
    wed: 'Miércoles',
    thu: 'Jueves',
    fri: 'Viernes',
    sat: 'Sábado',
    sun: 'Domingo',
  },
} as unknown as MenuLabels;

const menu = (items: MenuItem[], extra: Partial<MenuViewData> = {}): MenuViewData => ({
  id: menuId,
  kind: 'MENU',
  businessName: 'Bar Alba',
  language: 'ES',
  currency: 'EUR',
  title: 'Carta',
  intro: '',
  address: '',
  openingNote: '',
  note: '',
  showBadge: false,
  content: { categories: [{ name: 'Entrantes', items }] },
  ...extra,
});

const render = (data: MenuViewData, preview = false) =>
  renderToStaticMarkup(
    <MenuView
      menu={data}
      labels={labels}
      uiLocale="es"
      badgeHref="https://menu.example"
      preview={preview}
    />,
  );

describe('an item’s photo on the menu page (architecture 4.20, 3a)', () => {
  it('is a plain lazy image with its size, inside a link to the photo, named after the item', () => {
    const html = render(menu([{ name: 'Croquetas', photo: file }]));
    const link = /<a href="([^"]+)"[^>]*><img ([^>]*)\/><\/a>/.exec(html);
    expect(link?.[1]).toBe(src);
    const img = link?.[2] ?? '';
    expect(img).toContain(`src="${src}"`);
    expect(img).toContain('alt="Croquetas"');
    expect(img).toContain('width="88"');
    expect(img).toContain('height="88"');
    expect(img).toContain('loading="lazy"');
    expect(img).toContain('decoding="async"');
    expect(html).not.toContain('target="_blank"');
  });

  it('opens in a new tab in the editor’s preview, so the unsaved changes stay', () => {
    expect(render(menu([{ name: 'Croquetas', photo: file }]), true)).toContain('target="_blank"');
  });

  it('leaves an item without a photo as it was, and shows none without the menu’s id', () => {
    expect(render(menu([{ name: 'Pan' }]))).not.toMatch(/<img|data-photo/);
    expect(render(menu([{ name: 'Pan', photo: file }], { id: undefined }))).not.toContain('<img');
    expect(render(menu([{ name: 'Pan', photo: '../x.webp' }]))).not.toContain('<img');
  });

  it('shows none for a hidden item, and marks a sold-out one so it is dimmed', () => {
    expect(render(menu([{ name: 'Pan', photo: file, hidden: true }]))).not.toContain('<img');
    const html = render(menu([{ name: 'Pan', photo: file, soldOut: true }]));
    expect(html).toMatch(/<li [^>]*data-sold-out=""[^>]*data-photo=""/);
  });
});

describe('a menu’s logo and accent colour (architecture 4.20, 3b)', () => {
  it('puts the logo above the business name: decorative, sized, not lazy, not a link', () => {
    const html = render(menu([{ name: 'Pan' }], { logo: file }));
    const header = /<header[^>]*>(.*?)<\/header>/.exec(html)?.[1] ?? '';
    const img = /^<img ([^>]*)\/><h1/.exec(header)?.[1] ?? '';
    expect(img).toContain(`src="${src}"`);
    expect(img).toContain('alt=""');
    expect(img).toContain('width="240"');
    expect(img).toContain('height="96"');
    expect(img).toContain('decoding="async"');
    expect(img).not.toContain('loading=');
    expect(header).not.toContain('<a ');
  });

  it('sets the colour as a custom property only when it is a #rrggbb', () => {
    const html = render(menu([{ name: 'Pan' }], { accentColor: '#0A6B4F' }));
    expect(html).toContain('data-accent=""');
    expect(html).toContain('style="--menu-accent:#0a6b4f"');
    for (const accentColor of [null, 'red', '#fff', '#0a6b4f;color:red', 'url(x)']) {
      expect(render(menu([{ name: 'Pan' }], { accentColor }))).not.toMatch(/style=|data-accent/);
    }
  });

  it('looks as before without them, and shows no logo that is not a file of the menu', () => {
    expect(render(menu([{ name: 'Pan' }], { logo: null, accentColor: null }))).toBe(
      render(menu([{ name: 'Pan' }])),
    );
    expect(render(menu([{ name: 'Pan' }], { logo: '../x.webp' }))).not.toContain('<img');
  });
});

describe('a menu’s opening hours (architecture 4.20, 3c)', () => {
  const week = [
    { start: '13:00', end: '16:00' },
    { start: '20:00', end: '23:30' },
  ];
  const openingHours = {
    mon: week,
    tue: week,
    wed: week,
    thu: week,
    fri: week,
    sat: [{ start: '20:00', end: '02:00' }],
    sun: [],
  };

  it('lists them after the address and before the note, grouping days', () => {
    const html = render(
      menu([{ name: 'Pan' }], {
        address: 'Calle Mayor 1',
        openingNote: 'Festivos no',
        openingHours,
      }),
    );
    const header = /<header[^>]*>(.*?)<\/header>/.exec(html)?.[1] ?? '';
    const rows = [...header.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(
      ([, days, hours]) => `${days} ${hours}`,
    );
    expect(rows).toEqual([
      'Lunes-Viernes 13:00-16:00, 20:00-23:30',
      'Sábado 20:00-02:00',
      'Domingo Cerrado',
    ]);
    const at = (text: string) => header.indexOf(text);
    expect(at('Calle Mayor 1')).toBeLessThan(at('Horario'));
    expect(at('</dl>')).toBeLessThan(at('Festivos no'));
  });

  it('shows the list alone, and nothing for a menu without hours', () => {
    expect(render(menu([{ name: 'Pan' }], { openingHours }))).toContain('<dl>');
    for (const none of [null, undefined]) {
      const html = render(menu([{ name: 'Pan' }], { openingHours: none }));
      expect(html).not.toMatch(/<dl>|Horario/);
    }
  });
});
