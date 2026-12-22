import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AccountService } from './account.service.js';

const caller: AuthUser = { id: 'u1', email: 'o@x.test', name: 'Owner', role: 'CLIENT' };
const LOGO = '11111111-1111-4111-8111-111111111111.webp';

describe('account export: menus (architecture 4.20)', () => {
  it("lists each menu's colour and the address of its logo, null without one", async () => {
    const menu = (id: string, logo: string | null, accentColor: string | null) => ({
      id,
      slug: id,
      logo,
      accentColor,
      content: { categories: [] },
    });
    const repository = {
      export: vi
        .fn()
        .mockResolvedValue({ menus: [menu('m1', LOGO, '#000000'), menu('m2', null, null)] }),
    };
    const service = new AccountService(
      repository as never,
      {} as never,
      { siteUrl: 'https://codeqlick.com' } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const internals = service as unknown as { activeUser: (id: string) => Promise<unknown> };
    vi.spyOn(internals, 'activeUser').mockResolvedValue({ id: 'u1', role: 'CLIENT' });

    const { menus } = await service.export(caller);

    expect(menus).toEqual([
      {
        slug: 'm1',
        accentColor: '#000000',
        content: { categories: [] },
        logoUrl: `https://codeqlick.com/menu-photo/m1/${LOGO}`,
        photoUrls: [],
      },
      {
        slug: 'm2',
        accentColor: null,
        content: { categories: [] },
        logoUrl: null,
        photoUrls: [],
      },
    ]);
  });
});
