import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ host: 'status.codeqlick.com' }));

vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: state.host }) }));
vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('@/lib/api/posts', () => ({
  listPosts: async () => ({ items: [] }),
  PUBLIC_REVALIDATE: 300,
}));
vi.mock('@/lib/api/portfolio', () => ({ listPortfolio: async () => ({ items: [] }) }));
vi.mock('@/lib/api/calculator', () => ({ getCalculator: async () => null }));
vi.mock('@/lib/api/bookings', () => ({ getBookingSlots: async () => null }));
vi.mock('@/lib/api/menus', () => ({ listMenuSitemap: async () => [] }));

const { default: robots } = await import('./robots');
const { default: sitemap } = await import('./sitemap');

describe('robots.txt and sitemap.xml of the status host (decision 151)', () => {
  beforeEach(() => {
    state.host = 'status.codeqlick.com';
  });

  it('allows everything and lists the two language addresses', async () => {
    expect(await robots()).toEqual({
      rules: [{ userAgent: '*', allow: '/' }],
      sitemap: 'https://status.codeqlick.com/sitemap.xml',
    });
    const entries = await sitemap();
    expect(entries.map((entry) => entry.url)).toEqual([
      'https://status.codeqlick.com/en',
      'https://status.codeqlick.com/es',
    ]);
    expect(entries[0]?.alternates?.languages).toEqual({
      en: 'https://status.codeqlick.com/en',
      es: 'https://status.codeqlick.com/es',
    });
  });

  it('is not listed in the website’s sitemap, and the website keeps its own robots', async () => {
    state.host = 'codeqlick.com';
    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls.some((url) => url.includes('status.'))).toBe(false);
    expect((await robots()).sitemap).toBe('https://codeqlick.com/sitemap.xml');
  });
});
