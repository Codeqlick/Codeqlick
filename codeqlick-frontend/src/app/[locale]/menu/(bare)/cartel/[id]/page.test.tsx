import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuView } from '@/lib/menu';
import MenuPosterPage from './page';

const menuId = '11111111-2222-4333-8444-555555555555';
const file = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';
const api = vi.hoisted(() => ({
  get: vi.fn(),
  // The viewer's own limits, which the poster must not read.
  list: vi.fn(async () => ({ limits: { showBadge: true } })),
}));
vi.mock('next/navigation', () => ({ notFound: () => undefined }));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/lib/api/menus', () => ({
  getMenu: api.get,
  fetchMenuQr: async () => '<svg></svg>',
  listMenus: api.list,
}));
vi.mock('@/lib/webapp-seo', () => ({ webappOrigin: () => 'https://menu.example' }));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));
vi.mock('@/components/app/PrintButton', () => ({ PrintButton: () => null }));

const menu = (extra: Partial<MenuView>) =>
  ({
    id: menuId,
    slug: 'bar-alba',
    kind: 'MENU',
    businessName: 'Bar Alba',
    language: 'ES',
    logo: null,
    accentColor: null,
    showBadge: true,
    ...extra,
  }) as MenuView;

const render = async (extra: Partial<MenuView> = {}) => {
  api.get.mockResolvedValue(menu(extra));
  return renderToStaticMarkup(
    await MenuPosterPage({
      params: Promise.resolve({ locale: 'es', id: menuId }),
      searchParams: Promise.resolve({}),
    }),
  );
};

beforeEach(() => api.get.mockReset());

describe('the poster’s logo and accent colour (architecture 4.20, 3b)', () => {
  it('has the logo above the heading and the accent for it', async () => {
    const html = await render({ logo: file, accentColor: '#0a6b4f' });
    expect(html).toMatch(
      /<article[^>]*data-logo=""[^>]*data-accent=""[^>]*style="--menu-accent:#0a6b4f"[^>]*><img [^>]*\/><p[^>]*>scanMenu/,
    );
    expect(html).toContain(`src="/menu-photo/${menuId}/${file}"`);
    expect(html).toContain('alt=""');
  });

  it('stays as it was without them', async () => {
    const html = await render();
    expect(html).not.toMatch(/<img|data-logo|data-accent|style=/);
  });
});

describe('the poster’s badge (architecture 4.20, 3e)', () => {
  it('follows the menu owner’s plan, not the viewer’s limits', async () => {
    expect(await render({ showBadge: true })).toContain('madeWith');
    expect(await render({ showBadge: false })).not.toContain('madeWith');
    expect(api.list).not.toHaveBeenCalled();
  });
});
