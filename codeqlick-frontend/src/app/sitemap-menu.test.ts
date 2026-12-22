import { describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'menu.codeqlick.com' }),
}));
vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('@/lib/api/menus', () => ({
  listMenuSitemap: async () => [
    {
      slug: 'bar-alba',
      language: 'ES',
      updatedAt: '2026-12-22T00:00:00.000Z',
      hasEnglish: false,
      translations: ['FR', 'DE'],
    },
  ],
}));

const { default: sitemap } = await import('./sitemap');

describe('the menu host’s sitemap (architecture 4.20, 3d)', () => {
  it('has one entry per menu, in its own language, with every address as an alternate', async () => {
    const entries = (await sitemap()).filter((entry) => entry.url.includes('bar-alba'));
    expect(entries).toHaveLength(1);
    const url = entries[0]!.url;
    expect(url).toMatch(/\/es\/bar-alba$/);
    const english = url.replace('/es/', '/en/');
    expect(entries[0]!.alternates?.languages).toEqual({
      es: url,
      fr: `${english}?lang=fr`,
      de: `${english}?lang=de`,
    });
  });
});
