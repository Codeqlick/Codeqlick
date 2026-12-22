import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { Menu } from '../../generated/prisma/client.js';
import { MENU_TERMS_VERSION } from './menu-limits.js';
import { MenusService } from './menus.service.js';

const NOW = new Date('2026-11-29T10:00:00Z');
const owner: AuthUser = { id: 'u1', email: 'o@x.test', name: 'Owner', role: 'CLIENT' };
const member: AuthUser = { ...owner, id: 'u2', accountId: 'u1' };
const admin: AuthUser = { id: 'a1', email: 'a@x.test', name: 'Admin', role: 'ADMIN' };
const content = {
  categories: [{ key: 'cat00001', name: 'A', items: [{ key: 'it000001', name: 'Croquetas' }] }],
};
const OLD = '2026-01-01';
const accept = { acceptTerms: true, termsVersion: MENU_TERMS_VERSION };

const menu = (over: Partial<Menu> = {}): Menu =>
  ({
    id: 'm1',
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
    content,
    revision: 3,
    enabled: true,
    indexable: true,
    suspendedAt: null,
    suspendedReason: null,
    slugChangedAt: [],
    termsVersion: null,
    termsAcceptedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  }) as Menu;

const linked = {
  id: 's1',
  projectId: 'p1',
  slug: 'pepe',
  domain: 'bar.example',
  domainState: 'LIVE' as const,
  status: 'LIVE' as const,
  menuEnabled: true,
  menuLinkedAt: NOW,
  menuBuiltAt: NOW,
  menuDirtyAt: null,
  english: false,
  project: { name: 'Bar Pepe', clientId: 'u1' },
};

const createInput = (over: Record<string, unknown> = {}) =>
  ({
    slug: 'bar-nuevo',
    kind: 'MENU',
    businessName: 'Bar Nuevo',
    language: 'ES',
    ...accept,
    ...over,
  }) as never;

describe('terms of Menu (architecture 4.20, decision 149)', () => {
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let service: MenusService;

  const code = (error: unknown) =>
    (error as { getResponse(): { code?: string } }).getResponse().code;
  const updated = () => repo.update.mock.calls[0]?.[2] as Record<string, unknown>;

  beforeEach(() => {
    repo = {
      findById: vi.fn().mockResolvedValue(menu()),
      findBySlug: vi.fn().mockResolvedValue(null),
      findRedirect: vi.fn().mockResolvedValue(null),
      activeRedirects: vi.fn().mockResolvedValue([]),
      createWithinLimit: vi.fn().mockImplementation(async (_o, _m, data) => menu({ ...data })),
      update: vi
        .fn()
        .mockImplementation(async (_id, revision, data) =>
          menu({ ...data, revision: revision + 1 } as Partial<Menu>),
        ),
      linkedSite: vi.fn().mockResolvedValue(null),
      subscriptionStatus: vi.fn().mockResolvedValue(null),
      listByOwner: vi.fn().mockResolvedValue([]),
      roleOf: vi.fn().mockResolvedValue('CLIENT'),
    };
    const config = { webappUrl: () => 'https://menu.codeqlick.com' };
    const activity = { record: vi.fn().mockResolvedValue(undefined) };
    service = new MenusService(
      repo as never,
      {} as never,
      config as never,
      activity as never,
      {} as never,
    );
  });

  describe('create', () => {
    it('stores the version and the date', async () => {
      const view = await service.create(owner, createInput(), NOW);
      expect(repo.createWithinLimit.mock.calls[0]?.[2]).toMatchObject({
        termsVersion: MENU_TERMS_VERSION,
        termsAcceptedAt: NOW,
      });
      expect(view).toMatchObject({ termsVersion: MENU_TERMS_VERSION, termsAccepted: true });
    });

    it('answers 422 without acceptance, with it false, or without the version', async () => {
      for (const [over, path] of [
        [{ acceptTerms: undefined }, 'acceptTerms'],
        [{ acceptTerms: false }, 'acceptTerms'],
        [{ termsVersion: undefined }, 'termsVersion'],
      ] as const) {
        const error = await service.create(owner, createInput(over), NOW).catch((e) => e);
        expect(error).toBeInstanceOf(UnprocessableEntityException);
        expect(error.getResponse().errors.map((e: { path: string }) => e.path)).toContain(path);
      }
      expect(repo.createWithinLimit).not.toHaveBeenCalled();
    });

    it('answers 409 MENU_TERMS_CHANGED for another version, before looking at slugs or limits', async () => {
      const error = await service
        .create(owner, createInput({ termsVersion: OLD }), NOW)
        .catch((e) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(code(error)).toBe('MENU_TERMS_CHANGED');
      expect(repo.findBySlug).not.toHaveBeenCalled();
      expect(repo.createWithinLimit).not.toHaveBeenCalled();
    });

    it('reports field errors before the version', async () => {
      const error = await service
        .create(owner, createInput({ termsVersion: OLD, intro: 'Mira www.bar.com' }), NOW)
        .catch((e) => e);
      expect(error).toBeInstanceOf(UnprocessableEntityException);
    });
  });

  describe("the owner's save", () => {
    it('answers 409 MENU_TERMS_REQUIRED for a migrated or old menu and writes nothing', async () => {
      for (const termsVersion of [null, OLD]) {
        repo.findById.mockResolvedValue(menu({ termsVersion }));
        const error = await service
          .update(owner, 'm1', { revision: 3, title: 'x' }, NOW)
          .catch((e) => e);
        expect(code(error)).toBe('MENU_TERMS_REQUIRED');
        const put = await service
          .putContent(owner, 'm1', { revision: 3, content }, NOW)
          .catch((e) => e);
        expect(code(put)).toBe('MENU_TERMS_REQUIRED');
      }
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('stores the acceptance in the same guarded update, for PATCH and PUT', async () => {
      const view = await service.update(owner, 'm1', { revision: 3, title: 'x', ...accept }, NOW);
      expect(repo.update.mock.calls[0]?.[1]).toBe(3);
      expect(updated()).toMatchObject({
        title: 'x',
        termsVersion: MENU_TERMS_VERSION,
        termsAcceptedAt: NOW,
      });
      expect(updated()).not.toHaveProperty('acceptTerms');
      expect(view.termsAccepted).toBe(true);
      repo.update.mockClear();
      await service.putContent(owner, 'm1', { revision: 3, content, ...accept }, NOW);
      expect(updated()).toMatchObject({ termsVersion: MENU_TERMS_VERSION, termsAcceptedAt: NOW });
    });

    it('answers 409 MENU_TERMS_CHANGED when the version sent is not the current one', async () => {
      const error = await service
        .update(owner, 'm1', { revision: 3, title: 'x', acceptTerms: true, termsVersion: OLD }, NOW)
        .catch((e) => e);
      expect(code(error)).toBe('MENU_TERMS_CHANGED');
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('answers 422 for acceptTerms without the version', async () => {
      const error = await service
        .update(owner, 'm1', { revision: 3, title: 'x', acceptTerms: true }, NOW)
        .catch((e) => e);
      expect(error).toBeInstanceOf(UnprocessableEntityException);
      expect(error.getResponse().errors[0].path).toBe('termsVersion');
    });

    it('does not ask when the menu has the current version, and keeps the stored date', async () => {
      const when = new Date('2026-11-28T00:00:00Z');
      repo.findById.mockResolvedValue(
        menu({ termsVersion: MENU_TERMS_VERSION, termsAcceptedAt: when }),
      );
      await service.update(owner, 'm1', { revision: 3, title: 'x' }, NOW);
      expect(updated()).not.toHaveProperty('termsVersion');
      repo.update.mockClear();
      await service.update(owner, 'm1', { revision: 3, title: 'x', ...accept }, NOW);
      expect(updated()).not.toHaveProperty('termsAcceptedAt');
    });

    it('lets a save that only pauses through, and asks for anything else with it', async () => {
      await service.update(owner, 'm1', { revision: 3, enabled: false }, NOW);
      expect(updated()).not.toHaveProperty('termsVersion');
      for (const body of [
        { enabled: true },
        { enabled: false, title: 'x' },
        { enabled: false, slug: 'otro-slug' },
        { enabled: false, content },
      ]) {
        const error = await service
          .update(owner, 'm1', { revision: 3, ...body }, NOW)
          .catch((e) => e);
        expect(code(error)).toBe('MENU_TERMS_REQUIRED');
      }
    });

    it('answers a stale revision and a 404 before the terms', async () => {
      const stale = await service
        .update(owner, 'm1', { revision: 2, title: 'x' }, NOW)
        .catch((e) => e);
      expect(code(stale)).toBe('STALE_REVISION');
      repo.findById.mockResolvedValue(menu({ ownerId: 'someone-else' }));
      await expect(
        service.update(owner, 'm1', { revision: 3, title: 'x' }, NOW),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.putContent(owner, 'm1', { revision: 3, content }, NOW),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('reports invalid content as 422 before asking for the terms', async () => {
      const error = await service
        .update(owner, 'm1', { revision: 3, content: { categories: [] } }, NOW)
        .catch((e) => e);
      expect(error).toBeInstanceOf(UnprocessableEntityException);
    });

    it('never asks for the quick changes', async () => {
      const result = await service.setItemFlags(owner, 'm1', 'it000001', { soldOut: true }, NOW);
      expect(result.revision).toBe(4);
      expect(updated()).not.toHaveProperty('termsVersion');
    });
  });

  describe('somebody else editing a linked menu', () => {
    beforeEach(() => repo.linkedSite.mockResolvedValue(linked));

    it('is never asked, and cannot accept for the owner', async () => {
      for (const who of [member, admin]) {
        repo.update.mockClear();
        await service.update(who, 'm1', { revision: 3, title: 'x' }, NOW);
        expect(updated()).not.toHaveProperty('termsVersion');
        repo.update.mockClear();
        await service.update(who, 'm1', { revision: 3, title: 'x', ...accept }, NOW);
        expect(updated()).not.toHaveProperty('termsVersion');
        expect(updated()).not.toHaveProperty('termsAcceptedAt');
        repo.update.mockClear();
        await service.putContent(who, 'm1', { revision: 3, content, ...accept }, NOW);
        expect(updated()).not.toHaveProperty('termsVersion');
        expect(updated()).not.toHaveProperty('termsAcceptedAt');
        repo.update.mockClear();
        await service.setItemFlags(who, 'm1', 'it000001', { hidden: true }, NOW);
        expect(updated()).not.toHaveProperty('termsVersion');
      }
    });

    it('shows termsAccepted of the menu to whoever looks', async () => {
      const view = await service.get(member, 'm1', NOW);
      expect(view).toMatchObject({ termsVersion: MENU_TERMS_VERSION, termsAccepted: false });
      repo.findById.mockResolvedValue(menu({ termsVersion: MENU_TERMS_VERSION }));
      expect((await service.get(admin, 'm1', NOW)).termsAccepted).toBe(true);
    });
  });

  it('lists the current version and marks an old one as not accepted', async () => {
    expect((await service.list(owner)).termsVersion).toBe(MENU_TERMS_VERSION);
    repo.findById.mockResolvedValue(menu({ termsVersion: OLD }));
    expect((await service.get(owner, 'm1', NOW)).termsAccepted).toBe(false);
  });
});
