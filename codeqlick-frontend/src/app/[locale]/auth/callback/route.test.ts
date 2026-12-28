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

describe('single sign-on’s callback and the console’s move to codeqlick.com', () => {
  beforeEach(() => {
    state.exchange.mockReset().mockResolvedValue({
      accessToken: 'at',
      refreshToken: 'rt',
      user: { id: 'u', role: 'CLIENT' },
    });
  });

  it('ends a flow that started on the old host on the main host, without making a session', async () => {
    const response = await callback('cloud.codeqlick.com', '/es/cloud/console/acme');
    expect(response.headers.get('location')).toBe('https://codeqlick.com/es/console/acme');
    // No code is exchanged and no session is set: an unused code expires and grants nothing.
    expect(state.exchange).not.toHaveBeenCalled();
    const cookies = response.headers.get('set-cookie') ?? '';
    expect(cookies).not.toContain('cq_at=');
    expect(cookies).not.toContain('cq_rt=');
    // The flow's own cookie is cleared.
    expect(cookies).toMatch(new RegExp(`${ssoCookieName(STATE)}=;`));
  });

  it('still checks the state, and the way back, on the old host', async () => {
    const wrong = await GET(
      new NextRequest(`http://cloud.codeqlick.com/es/auth/callback?code=${CODE}&state=${STATE}`, {
        headers: { host: 'cloud.codeqlick.com', 'x-forwarded-proto': 'https' },
      }),
      { params: Promise.resolve({ locale: 'es' }) },
    );
    expect(wrong.headers.get('location')).toMatch(/\/es\/auth\/failed/);
    // A way back that is not a path of the site is dropped: the home page.
    const evil = await callback('cloud.codeqlick.com', 'https://evil.example/x');
    expect(evil.headers.get('location')).toBe('https://codeqlick.com/es');
    expect(state.exchange).not.toHaveBeenCalled();
  });

  it('lands on the website’s home when nothing says where the flow started', async () => {
    const response = await callback('cloud.codeqlick.com', '');
    expect(response.headers.get('location')).toBe('https://codeqlick.com/es');
  });

  it('keeps the main host’s own flows on their own host', async () => {
    const response = await callback('codeqlick.com', '/es/console/acme');
    expect(response.headers.get('location')).toBe('/es/console/acme');
    const portal = await callback('codeqlick.com', '/es/portal');
    expect(portal.headers.get('location')).toBe('/es/portal');
  });
});
