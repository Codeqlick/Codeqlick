import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'token' }) }),
  headers: async () => new Headers({ 'x-real-ip': '203.0.113.7', 'user-agent': 'Browser' }),
}));

import { apiFetch } from './client';

afterEach(() => vi.unstubAllGlobals());

async function sentHeaders(options: Parameters<typeof apiFetch>[1]): Promise<Headers> {
  const fetchMock = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', fetchMock);
  await apiFetch('/anything', options);
  const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return init.headers as Headers;
}

describe('who the API’s rate limits count', () => {
  it.each([
    ['a signed-in call', { auth: 'required' as const }],
    ['a call with a token of its own', { token: 'fresh' }],
    ['a public call that asks for it', { forwardClientIp: true }],
  ])('is the visitor for %s', async (_, options) => {
    const headers = await sentHeaders(options);
    expect(headers.get('X-Forwarded-For')).toBe('203.0.113.7');
    expect(headers.get('User-Agent')).toBe('Browser');
  });

  it('stays the web server for a cached public read, which has no visitor', async () => {
    const headers = await sentHeaders({ revalidate: 300 });
    expect(headers.get('X-Forwarded-For')).toBeNull();
  });
});
