import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { Menu } from '../../generated/prisma/client.js';
import { MENU_TERMS_VERSION } from './menu-limits.js';
import { MenuPhotoStorage } from './menu-photo.storage.js';
import { MenusMaintenanceService } from './menus-maintenance.service.js';
import { MenusService } from './menus.service.js';

const NOW = new Date('2026-12-22T10:00:00Z');
const owner: AuthUser = { id: 'u1', email: 'o@x.test', name: 'Owner', role: 'CLIENT' };
const stranger: AuthUser = { id: 'u9', email: 's@x.test', name: 'Other', role: 'CLIENT' };
const MENU = randomUUID();
const OTHER = randomUUID();
const photo = () => `${randomUUID()}.webp`;

const contentWith = (...photos: Array<string | undefined>) => ({
  categories: [
    {
      key: 'cat00001',
      name: 'Platos',
      items: photos.map((file, i) => ({
        key: `it${String(i).padStart(6, '0')}`,
        name: `Plato ${i}`,
        ...(file === undefined ? {} : { photo: file }),
      })),
    },
  ],
});

describe('Menu photos in the service (architecture 4.20, 3a)', () => {
  let dir: string;
  let storage: MenuPhotoStorage;
  let stored: Menu;
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let service: MenusService;
  let png: Buffer;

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
      content: contentWith(),
      revision: 3,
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

  const put = async (menuId: string, name = photo(), ageHours = 0): Promise<string> => {
    await mkdir(join(dir, 'menus', menuId), { recursive: true });
    const path = join(dir, 'menus', menuId, name);
    await writeFile(path, 'x');
    const at = new Date(NOW.getTime() - ageHours * 3_600_000);
    await utimes(path, at, at);
    return name;
  };
  const files = async (menuId = MENU) => (await storage.list(menuId)).map((f) => f.name).toSorted();
  const save = (content: unknown, revision = 3) =>
    service.putContent(owner, MENU, { revision, content }, NOW);
  const issues = async (promise: Promise<unknown>) => {
    const error = await promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    return (error as UnprocessableEntityException).getResponse() as {
      errors: Array<{ path: string; message: string }>;
    };
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cq-menu-service-'));
    storage = new MenuPhotoStorage({ uploadsDir: dir } as never);
    png = await sharp({ create: { width: 9, height: 9, channels: 3, background: '#d9177e' } })
      .png()
      .toBuffer();
    stored = menu();
    repo = {
      findById: vi.fn().mockImplementation(async () => stored),
      findSuspension: vi.fn().mockImplementation(async (id) => (id === MENU ? stored : null)),
      findContent: vi.fn().mockImplementation(async (id) => (id === MENU ? stored : null)),
      findBySlug: vi.fn().mockResolvedValue(null),
      findRedirect: vi.fn().mockResolvedValue(null),
      activeRedirects: vi.fn().mockResolvedValue([]),
      linkedSite: vi.fn().mockResolvedValue(null),
      createWithinLimit: vi.fn(),
      delete: vi.fn().mockResolvedValue(null),
      purgeReportsBefore: vi.fn().mockResolvedValue(0),
      purgeExpiredRedirects: vi.fn().mockResolvedValue(0),
      // Revision-guarded, like the real one.
      update: vi.fn().mockImplementation(async (_id, revision, data) => {
        if (revision !== stored.revision) return null;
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

  describe('uploading', () => {
    it("stores the processed photo in the menu's folder and changes nothing else", async () => {
      const { photo: name } = await service.uploadPhoto(owner, MENU, png);
      expect(await files()).toEqual([name]);
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('is 404 for another account, and nothing is written', async () => {
      await expect(service.uploadPhoto(stranger, MENU, png)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(await files()).toEqual([]);
    });

    it('refuses the 41st file of a folder', async () => {
      for (let i = 0; i < 40; i += 1) await put(MENU);
      const error = await service.uploadPhoto(owner, MENU, png).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'MENU_PHOTO_LIMIT',
      });
      expect(await files()).toHaveLength(40);
    });
  });

  describe('what a save accepts', () => {
    it("refuses another menu's file, a missing one and a path", async () => {
      const theirs = await put(OTHER);
      for (const name of [theirs, photo(), `../${OTHER}/${theirs}`, `${OTHER}/${theirs}`]) {
        const body = await issues(save(contentWith(name)));
        expect(body.errors).toEqual([
          { path: 'content.categories.0.items.0.photo', message: 'Upload this photo again' },
        ]);
      }
      expect(repo.update).not.toHaveBeenCalled();
      expect(await files(OTHER)).toEqual([theirs]);
    });

    it('takes 20 photos and refuses 21, hidden items included', async () => {
      const names: string[] = [];
      for (let i = 0; i < 21; i += 1) names.push(await put(MENU));
      const content = contentWith(...names);
      Object.assign(content.categories[0]!.items[20]!, { hidden: true });
      const body = await issues(save(content));
      expect(body.errors).toEqual([{ path: 'content', message: 'At most 20 photos per menu' }]);
      const view = await save(contentWith(...names.slice(0, 20)));
      expect(view.photoLimit).toBe(20);
      expect(view.content.categories[0]!.items[0]!.photo).toBe(names[0]);
    });

    it("answers PATCH with the same checks, together with the settings' errors", async () => {
      const body = await issues(
        service.update(owner, MENU, {
          revision: 3,
          title: 'www.x.es',
          content: contentWith(photo()),
        }),
      );
      expect(body.errors.map((e) => e.path).toSorted()).toEqual([
        'content.categories.0.items.0.photo',
        'title',
      ]);
    });

    it('refuses any photo on a new menu', async () => {
      const body = await issues(
        service.create(
          owner,
          {
            slug: 'bar-nuevo',
            kind: 'MENU',
            businessName: 'Bar',
            language: 'ES',
            acceptTerms: true,
            termsVersion: MENU_TERMS_VERSION,
            content: contentWith(await put(OTHER)),
          },
          NOW,
        ),
      );
      expect(body.errors).toEqual([
        { path: 'content.categories.0.items.0.photo', message: 'Upload this photo again' },
      ]);
      expect(repo.createWithinLimit).not.toHaveBeenCalled();
    });

    it('keeps photos on the quick change and when the menu becomes a catalogue', async () => {
      const name = await put(MENU);
      stored = menu({ content: contentWith(name) as never });
      await service.setItemFlags(owner, MENU, 'it000000', { soldOut: true });
      await service.update(owner, MENU, { revision: 4, kind: 'CATALOGUE' });
      expect(JSON.stringify(stored.content)).toContain(name);
      expect(await files()).toEqual([name]);
    });
  });

  describe('removing and replacing', () => {
    it('deletes what the saved content no longer refers to', async () => {
      const [kept, replaced, removed, unsaved] = [
        await put(MENU),
        await put(MENU),
        await put(MENU),
        await put(MENU),
      ];
      stored = menu({ content: contentWith(kept, replaced, removed) as never });
      const next = await put(MENU);
      await save(contentWith(kept, next, undefined));
      // An upload never saved is left to the daily job.
      expect(await files()).toEqual([kept, next, unsaved].toSorted());
    });

    it('does the same on PATCH with content', async () => {
      const name = await put(MENU);
      stored = menu({ content: contentWith(name) as never });
      await service.update(owner, MENU, { revision: 3, content: contentWith(undefined) });
      expect(await files()).toEqual([]);
    });

    it('deletes nothing after a stale or failed save', async () => {
      const name = await put(MENU);
      stored = menu({ content: contentWith(name) as never });
      await expect(save(contentWith(undefined), 2)).rejects.toBeInstanceOf(ConflictException);
      // Someone saves between the read and the write.
      repo.update!.mockResolvedValueOnce(null);
      await expect(save(contentWith(undefined))).rejects.toBeInstanceOf(ConflictException);
      await issues(save(contentWith(photo())));
      expect(await files()).toEqual([name]);
    });

    it('removes the folder with the menu, and only for its owner', async () => {
      await put(MENU);
      const theirs = await put(OTHER);
      await expect(service.remove(stranger, MENU)).rejects.toBeInstanceOf(NotFoundException);
      expect(await files()).toHaveLength(1);
      await service.remove(owner, MENU);
      expect(await readdir(join(dir, 'menus'))).toEqual([OTHER]);
      expect(await files(OTHER)).toEqual([theirs]);
    });
  });

  describe('serving', () => {
    const read = async (menuId: string, file: string) => {
      const found = await service.photo(menuId, file);
      found.stream.destroy();
      return found.size;
    };

    it('serves a paused menu, and 404s a suspended or unknown one and another menu’s file', async () => {
      const name = await put(MENU);
      stored = menu({ enabled: false });
      expect(await read(MENU, name)).toBe(1);
      const theirs = await put(OTHER);
      for (const [menuId, file] of [
        [MENU, theirs],
        [MENU, photo()],
        [OTHER, theirs],
        [MENU, `../${OTHER}/${theirs}`],
        ['..', name],
      ] as const) {
        await expect(read(menuId, file)).rejects.toBeInstanceOf(NotFoundException);
      }
      stored = menu({ suspendedAt: NOW });
      await expect(read(MENU, name)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('the daily job', () => {
    it('removes gone menus’ folders and unused files older than a day', async () => {
      const used = await put(MENU, photo(), 100);
      const old = await put(MENU, photo(), 25);
      const fresh = await put(MENU, photo(), 23);
      await put(OTHER);
      stored = menu({ content: contentWith(used) as never });
      const job = new MenusMaintenanceService(repo as never, {} as never, storage);
      expect(await job.run(NOW)).toEqual({ reports: 0, redirects: 0, photos: 2 });
      expect(await files()).toEqual([used, fresh].toSorted());
      expect(await files()).not.toContain(old);
      expect(await readdir(join(dir, 'menus'))).toEqual([MENU]);
    });

    it('deletes nothing when the menu cannot be read', async () => {
      const name = await put(MENU, photo(), 100);
      repo.findContent!.mockRejectedValue(new Error('database down'));
      const job = new MenusMaintenanceService(repo as never, {} as never, storage);
      expect(await job.run(NOW)).toEqual({ reports: 0, redirects: 0, photos: 0 });
      expect(await files()).toEqual([name]);
    });
  });
});
