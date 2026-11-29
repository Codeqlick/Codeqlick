import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import type { SiteMenu } from '@/lib/api/types';
import { getMenuStateAction, setMenuLinkAction } from './actions';

const api = vi.hoisted(() => ({
  link: vi.fn(),
  site: vi.fn(),
  revalidated: [] as string[],
}));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => api.revalidated.push(path),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock('@/lib/api/portal-site', () => ({
  setMySiteMenuLink: api.link,
  getMySite: api.site,
}));

const menu = { enabled: true, link: null, available: [] } as unknown as SiteMenu;

beforeEach(() => {
  api.link.mockReset();
  api.site.mockReset();
  api.revalidated.length = 0;
});

describe('setMenuLinkAction', () => {
  it('answers the site menu and refreshes the portal and the Menu app', async () => {
    api.link.mockResolvedValue({ menu });
    expect(await setMenuLinkAction('es', 'p1', 'm1')).toEqual({ ok: true, menu });
    expect(api.link).toHaveBeenCalledWith('p1', 'm1');
    expect(api.revalidated).toEqual(expect.arrayContaining(['/es/portal', '/en/menu', '/es/menu']));
  });

  it.each([
    [409, 'MENU_EXTRA_OFF', 'extraOff'],
    [409, 'MENU_LINKED', 'taken'],
    [422, undefined, 'english'],
    [404, undefined, 'notFound'],
    [429, undefined, 'failed'],
    [400, undefined, 'failed'],
    [409, 'OTHER', 'failed'],
    [500, undefined, 'unsure'],
    [503, undefined, 'unsure'],
  ])('maps %i %s to %s', async (status, code, reason) => {
    api.link.mockRejectedValue(new ApiError(status, { title: 'x', code }));
    expect(await setMenuLinkAction('es', 'p1', null)).toEqual({ ok: false, reason });
    expect(api.revalidated).toEqual([]);
  });

  it('takes a timeout or a dropped connection as unsure, never as a throw', async () => {
    api.link.mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
    expect(await setMenuLinkAction('es', 'p1', 'm1')).toEqual({ ok: false, reason: 'unsure' });
    api.link.mockRejectedValue(new TypeError('fetch failed'));
    expect(await setMenuLinkAction('es', 'p1', 'm1')).toEqual({ ok: false, reason: 'unsure' });
  });

  it('sends an expired session to the login page', async () => {
    api.link.mockRejectedValue(new ApiError(401, { title: 'Unauthorized' }));
    await expect(setMenuLinkAction('es', 'p1', 'm1')).rejects.toThrow('redirect:/es/login');
  });
});

describe('getMenuStateAction', () => {
  it('reads the menu block of the site, forwarding the visitor address', async () => {
    api.site.mockResolvedValue({ menu });
    expect(await getMenuStateAction('es', 'p1')).toBe(menu);
    expect(api.site).toHaveBeenCalledWith('p1', { forwardClientIp: true });
  });

  it('answers null when it cannot be read (a failure, a 404, a timeout)', async () => {
    api.site.mockRejectedValueOnce(new ApiError(503, { title: 'x' }));
    expect(await getMenuStateAction('es', 'p1')).toBeNull();
    api.site.mockRejectedValueOnce(new ApiError(404, { title: 'x' }));
    expect(await getMenuStateAction('es', 'p1')).toBeNull();
    api.site.mockRejectedValueOnce(new Error('timeout'));
    expect(await getMenuStateAction('es', 'p1')).toBeNull();
  });

  it('sends an expired session to the login page', async () => {
    api.site.mockRejectedValue(new ApiError(401, { title: 'x' }));
    await expect(getMenuStateAction('en', 'p1')).rejects.toThrow('redirect:/en/login');
  });
});
