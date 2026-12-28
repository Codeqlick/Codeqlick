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

  it('finishes a flow that started on the old host, and lands on the main host', async () => {
    const response = await callback('cloud.codeqlick.com', '/es/cloud/console/acme');
    expect(state.exchange).toHaveBeenCalledWith(expect.objectContaining({ client: 'cloud' }));
    expect(response.headers.get('location')).toBe('https://codeqlick.com/es/console/acme');
    // The session is set here (the flow ends), and the flow's own cookie is cleared.
    const cookies = response.headers.get('set-cookie') ?? '';
    expect(cookies).toContain('cq_at=at');
    expect(cookies).toMatch(new RegExp(`${ssoCookieName(STATE)}=;`));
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
