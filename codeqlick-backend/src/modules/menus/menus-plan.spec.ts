import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { Menu } from '../../generated/prisma/client.js';
import { MenuPhotoStorage } from './menu-photo.storage.js';
import { MENU_TERMS_VERSION } from './menu-limits.js';
import { MenusAdminService } from './menus-admin.service.js';
import { MenusService } from './menus.service.js';

const NOW = new Date('2026-12-22T10:00:00Z');
const owner: AuthUser = { id: 'u1', email: 'o@x.test', name: 'Owner', role: 'CLIENT' };
const MENU = randomUUID();
const names = (count: number) => Array.from({ length: count }, () => `${randomUUID()}.webp`);

const contentWith = (photos: string[]) => ({
  categories: [
    {
      key: 'cat00001',
      name: 'Platos',
      items: photos.map((photo, i) => ({
        key: `it${String(i).padStart(6, '0')}`,
        name: `Plato ${i}`,
        photo,
      })),
    },
  ],
});

describe("the owner's plan in the menu service (architecture 4.20, 3e)", () => {
  let dir: string;
  let storage: MenuPhotoStorage;
  let stored: Menu;
  let status: string | null;
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let service: MenusService;

  const menu = (over: Partial<Menu> = {}): Menu =>
    ({
      id: MENU,
      ownerId: 'u1',
      slug: 'bar-pepe',
      kind: 'MENU',
      businessName: 'Bar Pepe',
      language: 'ES',
      currency: 'EUR',
      title: 'Carta',
      intro: '',
      address: '',
      openingNote: '',
      note: '',
      logo: null,
      accentColor: null,
      content: contentWith([]),
      revision: 1,
      enabled: true,
      indexable: true,
      suspendedAt: null,
      suspendedReason: null,
      slugChangedAt: [],
      termsVersion: MENU_TERMS_VERSION,
      termsAcceptedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
      ...over,
    }) as Menu;

  const write = async (files: string[]) => {
    await mkdir(join(dir, 'menus', MENU), { recursive: true });
    await Promise.all(files.map((file) => writeFile(join(dir, 'menus', MENU, file), 'x')));
  };
  /** A menu with these photos, stored and on disk. */
  const having = async (count: number) => {
    const photos = names(count);
    await write(photos);
    stored = menu({ content: contentWith(photos) as never });
    return photos;
  };
  const save = (photos: string[]) =>
    service.putContent(
      owner,
      MENU,
      { revision: stored.revision, content: contentWith(photos) },
      NOW,
    );
  const refusedAt = async (promise: Promise<unknown>, limit: number) => {
    const error = await promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect((error as UnprocessableEntityException).getResponse()).toMatchObject({
      errors: [{ path: 'content', message: `At most ${limit} photos per menu` }],
    });
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cq-menu-plan-'));
    storage = new MenuPhotoStorage({ uploadsDir: dir } as never);
    stored = menu();
    status = null;
    repo = {
      subscriptionStatus: vi.fn(async () => status),
      listByOwner: vi.fn().mockResolvedValue([]),
      findById: vi.fn(async () => stored),
      findBySlug: vi.fn().mockResolvedValue(null),
      findRedirect: vi.fn().mockResolvedValue(null),
      activeRedirects: vi.fn().mockResolvedValue([]),
      linkedSite: vi.fn().mockResolvedValue(null),
      createWithinLimit: vi.fn().mockResolvedValue(null),
      update: vi.fn(async (_id, revision, data) => {
        stored = menu({ ...stored, ...data, revision: revision + 1 } as Partial<Menu>);
        return stored;
      }),
    };
    service = new MenusService(
      repo as never,
      {} as never,
      { webappUrl: () => 'https://menu.codeqlick.com' } as never,
      { record: vi.fn() } as never,
      storage,
    );
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('answers the list with the plan and its limits', async () => {
    expect(await service.list(owner)).toMatchObject({
      plan: 'FREE',
      limits: { menus: 1, photos: 20, showBadge: true },
    });
    status = 'active';
    expect(await service.list(owner)).toMatchObject({
      plan: 'PAID',
      limits: { menus: 5, photos: 60, showBadge: false },
    });
  });

  // A downgraded account (canceled) gets no new menu beyond one.
  it.each([
    [null, 1, 'At most 1 menu per account'],
    ['canceled', 1, 'At most 1 menu per account'],
    ['past_due', 5, 'At most 5 menus per account'],
  ])('creates with status %s within %i menus', async (current, max, message) => {
    status = current;
    const input = {
      slug: 'bar-nuevo',
      kind: 'MENU',
      businessName: 'Bar Nuevo',
      language: 'ES',
      acceptTerms: true,
      termsVersion: MENU_TERMS_VERSION,
    };
    const error = await service.create(owner, input as never, NOW).catch((e: unknown) => e);
    expect(repo.createWithinLimit).toHaveBeenCalledWith('u1', max, expect.anything(), NOW);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'MENU_LIMIT',
      message,
    });
  });

  it("shows the badge of the owner's plan in the view and on the public page", async () => {
    repo.findBySlug!.mockImplementation(async () => stored);
    const publicBadge = async () => {
      const found = await service.publicLookup('bar-pepe');
      return found.found === 'menu' && found.menu.showBadge;
    };
    expect(await service.get(owner, MENU)).toMatchObject({ showBadge: true, photoLimit: 20 });
    expect(await publicBadge()).toBe(true);
    status = 'trialing';
    expect(await service.get(owner, MENU)).toMatchObject({ showBadge: false, photoLimit: 60 });
    expect(await publicBadge()).toBe(false);
    expect(repo.subscriptionStatus).toHaveBeenCalledWith('u1');
  });

  describe('photos', () => {
    it('refuses the 21st photo when free, and takes it when paid', async () => {
      const photos = await having(20);
      const extra = names(1);
      await write(extra);
      await refusedAt(save([...photos, ...extra]), 20);
      status = 'active';
      await expect(save([...photos, ...extra])).resolves.toMatchObject({ photoLimit: 60 });
    });

    it('lets a downgraded menu with 45 photos keep them, never add one', async () => {
      const photos = await having(45);
      const extra = names(1);
      await write(extra);
      await refusedAt(save([...photos, ...extra]), 20);
      // The same 45 are accepted.
      await expect(save(photos)).resolves.toMatchObject({ photoLimit: 20, showBadge: true });
      // One replaced: the count does not grow.
      await expect(save([...photos.slice(1), ...extra])).resolves.toBeDefined();
    });

    it('accepts 44 of the stored 45, and then refuses going back to 45', async () => {
      const photos = await having(45);
      await expect(save(photos.slice(1))).resolves.toBeDefined();
      const another = names(1);
      await write(another);
      await refusedAt(save([...photos.slice(1), ...another]), 20);
    });

    it("sizes a downgraded menu's folder by the photos it has, so they can be replaced", async () => {
      await having(45);
      // (45 + 1) * 2 = 92 files; 91 are there now.
      await write(names(46));
      const png = await sharp({ create: { width: 9, height: 9, channels: 3, background: '#000' } })
        .png()
        .toBuffer();
      await expect(service.uploadPhoto(owner, MENU, png)).resolves.toBeDefined();
      const error = await service.uploadPhoto(owner, MENU, png).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'MENU_PHOTO_LIMIT',
      });
    });
  });

  it("lists each owner's plan in Admin", async () => {
    const row = (id: string, menuSubscription: { status: string | null } | null) => ({
      ...menu({ id }),
      owner: { id: 'u1', name: 'Owner', email: 'o@x.test', menuSubscription },
      _count: { reports: 0 },
    });
    const admin = new MenusAdminService(
      {
        adminMenus: vi
          .fn()
          .mockResolvedValue([[row('a', { status: 'active' }), row('b', null)], 2]),
      } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const { items } = await admin.list({ page: 1, pageSize: 20 } as never);
    expect(items.map((item) => [item.owner.plan, item.owner.subscriptionStatus])).toEqual([
      ['PAID', 'active'],
      ['FREE', null],
    ]);
  });
});
