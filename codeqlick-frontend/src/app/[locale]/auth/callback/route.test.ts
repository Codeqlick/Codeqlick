import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeSsoCookie, ssoCookieName } from '@/lib/sso';

const state = vi.hoisted(() => ({ exchange: vi.fn() }));
vi.mock('@/lib/api/auth', () => ({ exchangeSsoCode: state.exchange }));

const { GET } = await import('./route');

const STATE = 's'.repeat(43);
const CODE = 'c'.repeat(43);

function callback(host: string, returnTo: string, forwarded = 'https') {
  const cookie = encodeSsoCookie({ state: STATE, verifier: 'v'.repeat(43), returnTo });
  return GET(
    new NextRequest(`http://${host}/es/auth/callback?code=${CODE}&state=${STATE}`, {
      headers: {
        host,
        'x-forwarded-proto': forwarded,
        cookie: `${ssoCookieName(STATE)}=${cookie}`,
      },
    }),
    { params: Promise.resolve({ locale: 'es' }) },
  );
}

describe('single sign-on’s callback on the main host', () => {
  beforeEach(() => {
    state.exchange.mockReset().mockResolvedValue({
      accessToken: 'at',
      refreshToken: 'rt',
      user: { id: 'u', role: 'CLIENT' },
    });
  });

  // The old host's special case is gone (owner's decision of 2026-12-29): the proxy answers 410
  // there before any callback runs (`proxy-switch.test.ts`), so the callback has nothing for it.
  it('does not follow a way back that names the console’s route folder', async () => {
    const response = await callback('codeqlick.com', '/es/cloud/console/acme');
    expect(response.headers.get('location')).toBe('/es/portal');
  });

  it('keeps the main host’s own flows on their own host', async () => {
    const response = await callback('codeqlick.com', '/es/console/acme');
    expect(response.headers.get('location')).toBe('/es/console/acme');
    const portal = await callback('codeqlick.com', '/es/portal');
    expect(portal.headers.get('location')).toBe('/es/portal');
  });
});
