import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const api = vi.hoisted(() => ({ menu: vi.fn() }));
vi.mock('@/lib/api/menus', () => ({ getPublicMenu: api.menu }));

/** Where the short link sends a Spanish browser. */
async function go(query = '') {
  const response = await GET(
    new NextRequest(`https://menu.example/bar-alba${query}`, {
      headers: { 'accept-language': 'es-ES' },
    }),
    { params: Promise.resolve({ slug: 'bar-alba' }) },
  );
  return [response.status, response.headers.get('location')];
}

beforeEach(() => {
  api.menu.mockReset();
  api.menu.mockResolvedValue({ status: 'found', menu: { language: 'ES' } });
});

describe('the short link of a menu (architecture 4.20)', () => {
  it('goes to the menu’s own language', async () => {
    expect(await go()).toEqual([302, '/es/bar-alba']);
    expect(await go('?lang=en')).toEqual([302, '/es/bar-alba']);
  });

  it('keeps `?lang=fr|de`, whose pages sit under /en/', async () => {
    expect(await go('?lang=fr')).toEqual([302, '/en/bar-alba?lang=fr']);
    expect(await go('?lang=de')).toEqual([302, '/en/bar-alba?lang=de']);
  });

  it('keeps it through a renamed link and when the API is down', async () => {
    api.menu.mockResolvedValue({ status: 'moved', slug: 'bar-nuevo' });
    expect(await go('?lang=de')).toEqual([308, '/bar-nuevo?lang=de']);
    api.menu.mockRejectedValue(new Error('down'));
    expect(await go('?lang=fr')).toEqual([302, '/en/bar-alba?lang=fr']);
    expect(await go()).toEqual([302, '/es/bar-alba']);
  });
});
