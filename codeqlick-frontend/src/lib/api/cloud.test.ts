import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}));

import { getPublicCloudPlan } from './cloud';

afterEach(() => vi.unstubAllGlobals());

describe('Cloud’s plans for the landing', () => {
  const answer = (load: () => Promise<Response>) => vi.stubGlobal('fetch', vi.fn(load));

  it('are there only while PRO is on sale', async () => {
    answer(async () => Response.json({ available: true, price: null, limits: {} }));
    expect(await getPublicCloudPlan()).toMatchObject({ available: true });
    answer(async () => Response.json({ available: false, price: null, limits: {} }));
    expect(await getPublicCloudPlan()).toBeNull();
  });

  it('are left out when the API fails or is too slow', async () => {
    answer(async () => new Response('{}', { status: 503 }));
    expect(await getPublicCloudPlan()).toBeNull();
    answer(() => Promise.reject(new DOMException('slow', 'TimeoutError')));
    expect(await getPublicCloudPlan()).toBeNull();
  });
});
