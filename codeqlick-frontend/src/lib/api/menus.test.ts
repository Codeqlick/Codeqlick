import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'token' }) }),
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.7' }),
}));

import { fetchMenuQr, fetchMenuQrPng } from './menus';

afterEach(() => vi.unstubAllGlobals());

describe('the menu’s QR from the API', () => {
  it.each([
    ['svg', fetchMenuQr],
    ['png', fetchMenuQrPng],
  ])('sends the visitor’s IP with the %s, so owners don’t share a limit', async (_, load) => {
    const fetchMock = vi.fn(async () => new Response('qr'));
    vi.stubGlobal('fetch', fetchMock);
    await load('menu-id');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toMatchObject({
      'X-Forwarded-For': '203.0.113.7',
      Authorization: 'Bearer token',
    });
  });
});
