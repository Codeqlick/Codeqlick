import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { Menu } from '../../generated/prisma/client.js';
import { ManagedSitesService } from '../managed-sites/managed-sites.service.js';
import { linkLive, siteAddress } from './menu-link.js';
import { MENU_TERMS_VERSION } from './menu-limits.js';
import { LinkedMenuEnglishError } from './menus.repository.js';
import { MenusService } from './menus.service.js';

const NOW = new Date('2026-11-29T10:00:00Z');
const MINUTE = 60_000;
const owner: AuthUser = { id: 'u1', email: 'o@x.test', name: 'Owner', role: 'CLIENT' };
const member: AuthUser = {
  id: 'u2',
  email: 'm@x.test',
  name: 'Member',
  role: 'CLIENT',
  accountId: 'u1',
};
const stranger: AuthUser = { id: 'u3', email: 's@x.test', name: 'Other', role: 'CLIENT' };
const admin: AuthUser = { id: 'a1', email: 'a@x.test', name: 'Admin', role: 'ADMIN' };

const content = {
  categories: [{ key: 'cat00001', name: 'A', items: [{ key: 'it000001', name: 'Croquetas' }] }],
};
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
    termsVersion: MENU_TERMS_VERSION,
    termsAcceptedAt: NOW,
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
  menuLinkedAt: new Date(NOW.getTime() - MINUTE),
  menuBuiltAt: NOW,
  menuDirtyAt: null,
  english: true,
  project: { name: 'Bar Pepe', clientId: 'u1' },
};

describe('who edits a linked menu (architecture 4.20, part 2b)', () => {
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let activity: { record: ReturnType<typeof vi.fn> };
  let service: MenusService;

  beforeEach(() => {
    repo = {
      findById: vi.fn().mockResolvedValue(menu()),
      linkedSite: vi.fn().mockResolvedValue(linked),
      subscriptionStatus: vi.fn().mockResolvedValue(null),
      activeRedirects: vi.fn().mockResolvedValue([]),
      findBySlug: vi.fn().mockResolvedValue(null),
      findRedirect: vi.fn().mockResolvedValue(null),
      roleOf: vi.fn().mockResolvedValue('CLIENT'),
      update: vi
        .fn()
        .mockImplementation(async (_id, revision, data) =>
          menu({ ...data, revision: revision + 1 } as Partial<Menu>),
        ),
      delete: vi.fn().mockResolvedValue(null),
    };
    activity = { record: vi.fn().mockResolvedValue(undefined) };
    service = new MenusService(
      repo as never,
      {} as never,
      { webappUrl: () => 'https://menu.codeqlick.com', sitesPreviewDomain: 'sites.test' } as never,
      activity as never,
      { removeMenu: vi.fn().mockResolvedValue(undefined) } as never,
    );
  });

  it('lets the owner, the people of the owner account and admins read a linked menu', async () => {
    for (const user of [owner, member, admin]) {
      expect((await service.get(user, 'm1', NOW)).id).toBe('m1');
    }
  });

  it('answers 404 to another account, and to everyone but the owner when it is not linked', async () => {
    await expect(service.get(stranger, 'm1', NOW)).rejects.toBeInstanceOf(NotFoundException);
    repo.linkedSite!.mockResolvedValue(null);
    for (const user of [member, admin, stranger]) {
      await expect(service.get(user, 'm1', NOW)).rejects.toBeInstanceOf(NotFoundException);
    }
    expect((await service.get(owner, 'm1', NOW)).site).toBeNull();
  });

  it('also needs the website project to be the owner for the account people (not for admins)', async () => {
    repo.linkedSite!.mockResolvedValue({ ...linked, project: { name: 'X', clientId: 'u9' } });
    await expect(service.get(member, 'm1', NOW)).rejects.toBeInstanceOf(NotFoundException);
    expect((await service.get(admin, 'm1', NOW)).id).toBe('m1');
  });

  it('keeps delete for the owner: a member or an admin gets 404', async () => {
    for (const user of [member, admin]) {
      await expect(service.remove(user, 'm1', NOW)).rejects.toBeInstanceOf(NotFoundException);
    }
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it('logs an admin save, and only an admin save, as menu.team_edit', async () => {
    await service.update(owner, 'm1', { revision: 3, title: 'A' }, NOW);
    await service.update(member, 'm1', { revision: 3, title: 'B' }, NOW);
    expect(activity.record).not.toHaveBeenCalled();
    await service.update(admin, 'm1', { revision: 3, title: 'C' }, NOW);
    expect(activity.record).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        action: 'menu.team_edit',
        targetId: 'm1',
      }),
    );
    await service.putContent(admin, 'm1', { revision: 3, content }, NOW);
    await service.setItemFlags(admin, 'm1', 'it000001', { soldOut: true }, NOW);
    expect(activity.record).toHaveBeenCalledTimes(3);
  });

  it('applies the owner rules, not the caller: the limits, and the admin slug rule', async () => {
    const tooMany = Array.from({ length: 21 }, (_v, i) => ({ name: `C${i}`, items: [] }));
    await expect(
      service.putContent(admin, 'm1', { revision: 3, content: { categories: tooMany } }, NOW),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    // `codeqlick` in a slug is the admin rule: it follows the owner, a client, even for an admin.
    const refused = await service
      .update(admin, 'm1', { revision: 3, slug: 'codeqlick-bar' }, NOW)
      .catch((e) => e);
    expect(refused).toBeInstanceOf(UnprocessableEntityException);
    expect(repo.roleOf).toHaveBeenCalledWith('u1');
    // An admin's own menu may take it.
    repo.findById!.mockResolvedValue(menu({ ownerId: 'a1' }));
    await service.update(admin, 'm1', { revision: 3, slug: 'codeqlick-bar' }, NOW);
    expect(repo.update).toHaveBeenCalled();
  });

  it('checks slug taken against the owner, not the caller', async () => {
    repo.findRedirect!.mockResolvedValue({
      slug: 'free-one',
      expiresAt: new Date(NOW.getTime() + MINUTE),
      menu: { id: 'm9', ownerId: 'u1' },
    });
    // The redirect is the owner's own: the slug is free for them, whoever edits.
    await service.update(member, 'm1', { revision: 3, slug: 'free-one' }, NOW);
    expect(repo.update).toHaveBeenCalled();
  });

  it('makes the website due in a minute for a save and at once for a pause', async () => {
    await service.update(owner, 'm1', { revision: 3, title: 'B' }, NOW);
    expect(repo.update!.mock.calls[0]![5]).toEqual({ at: new Date(NOW.getTime() + MINUTE) });
    await service.update(owner, 'm1', { revision: 3, enabled: false }, NOW);
    expect(repo.update!.mock.calls[1]![5]).toEqual({ at: NOW });
    await service.update(owner, 'm1', { revision: 3, enabled: true }, NOW);
    // Resuming a paused menu is immediate too; saving an unchanged flag is an ordinary save.
    repo.findById!.mockResolvedValue(menu({ enabled: false }));
    await service.update(owner, 'm1', { revision: 3, enabled: true }, NOW);
    expect(repo.update!.mock.calls[3]![5]).toEqual({ at: NOW });
    await service.setItemFlags(owner, 'm1', 'it000001', { hidden: true }, NOW);
    expect(repo.update!.mock.calls[4]![5]).toEqual({ at: new Date(NOW.getTime() + MINUTE) });
  });

  it('refuses language EN with 422 when the guarded update finds the menu linked', async () => {
    repo.update!.mockRejectedValue(new LinkedMenuEnglishError());
    const error = await service
      .update(owner, 'm1', { revision: 3, language: 'EN' }, NOW)
      .catch((e) => e);
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(error.getResponse().errors[0].path).toBe('language');
  });

  it('logs the unlink when a linked menu is deleted', async () => {
    repo.delete!.mockResolvedValue({ projectId: 'p1', projectName: 'Bar Pepe' });
    await service.remove(owner, 'm1', NOW);
    expect(repo.delete).toHaveBeenCalledWith('m1', NOW);
    expect(activity.record).toHaveBeenCalledWith(owner, {
      action: 'project.site_menu_unlinked',
      targetId: 'p1',
      targetLabel: 'Bar Pepe',
      details: { menuId: 'm1', slug: 'bar-pepe', reason: 'menu_deleted' },
    });
  });

  it('shows the website in the view and the public page only while the link is live', async () => {
    const view = await service.get(owner, 'm1', NOW);
    expect(view.site).toEqual({
      projectId: 'p1',
      name: 'Bar Pepe',
      url: 'https://bar.example',
      status: 'LIVE',
      menuEnabled: true,
      live: true,
    });
    repo.findBySlug!.mockResolvedValue(menu());
    const found = await service.publicLookup('bar-pepe', 'es', NOW);
    expect(found).toMatchObject({
      found: 'menu',
      menu: { site: { origin: 'https://bar.example', english: true } },
    });
    repo.linkedSite!.mockResolvedValue({ ...linked, domainState: 'ELSEWHERE' });
    expect(await service.publicLookup('bar-pepe', 'es', NOW)).toMatchObject({
      menu: { site: null },
    });
  });
});

describe('linkLive and siteAddress (the canonical test)', () => {
  it('is live only with the menu shown, the extra on, a build after the link and the domain live', () => {
    expect(linkLive(menu(), linked)).toBe(true);
    expect(linkLive(menu({ enabled: false }), linked)).toBe(false);
    expect(linkLive(menu({ suspendedAt: NOW }), linked)).toBe(false);
    expect(linkLive(menu({ content: { categories: [] } }), linked)).toBe(false);
    const allHidden = {
      categories: [{ key: 'c', name: 'A', items: [{ key: 'i', name: 'B', hidden: true }] }],
    };
    expect(linkLive(menu({ content: allHidden }), linked)).toBe(false);
    expect(linkLive(menu(), { ...linked, menuEnabled: false })).toBe(false);
    expect(linkLive(menu(), { ...linked, menuBuiltAt: null })).toBe(false);
    expect(linkLive(menu(), { ...linked, menuLinkedAt: null })).toBe(false);
    expect(
      linkLive(menu(), { ...linked, menuBuiltAt: new Date(linked.menuLinkedAt.getTime() - 1) }),
    ).toBe(false);
    expect(linkLive(menu(), { ...linked, domainState: 'ELSEWHERE' })).toBe(false);
    expect(linkLive(menu(), { ...linked, domain: null, domainState: null })).toBe(false);
  });

  it('is not live after switching from menu A to menu B until a build after the switch', () => {
    const built = new Date(NOW.getTime() - MINUTE);
    // Built with A, then linked to B (the link time is later than that build).
    const switched = { ...linked, menuBuiltAt: built, menuLinkedAt: NOW };
    expect(linkLive(menu(), switched)).toBe(false);
    expect(linkLive(menu(), { ...switched, menuBuiltAt: new Date(NOW.getTime() + 1) })).toBe(true);
    expect(linkLive(menu(), { ...switched, menuBuiltAt: NOW })).toBe(true);
  });

  it('is not tied to the build status', () => {
    expect(linkLive(menu(), { ...linked, status: 'BUILDING' } as never)).toBe(true);
  });

  it('addresses the site by its domain once live, else its preview', () => {
    expect(siteAddress(linked, 'sites.test')).toBe('https://bar.example');
    expect(siteAddress({ ...linked, domainState: 'ELSEWHERE' }, 'sites.test')).toBe(
      'https://pepe.sites.test',
    );
  });
});

describe('ManagedSitesService.setMenuLink (architecture 4.20, part 2b)', () => {
  const site = (over: Record<string, unknown> = {}) => ({
    id: 's1',
    projectId: 'p1',
    menuEnabled: true,
    menuId: null,
    updatedAt: NOW,
    menuDirtySeq: 7,
    project: { id: 'p1', name: 'Bar Pepe', client: { id: 'u1', name: 'Pepe', email: 'p@x.test' } },
    ...over,
  });
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let activity: { record: ReturnType<typeof vi.fn> };
  let service: ManagedSitesService;

  beforeEach(() => {
    repo = {
      findByProject: vi.fn().mockResolvedValue(site()),
      findMenu: vi.fn().mockResolvedValue(menu()),
      siteOfMenu: vi.fn().mockResolvedValue(null),
      linkMenu: vi.fn().mockResolvedValue({ ok: true, site: site(), previous: null }),
      unlinkMenu: vi.fn().mockResolvedValue(site()),
      settleMenuBuild: vi.fn().mockResolvedValue(undefined),
    };
    activity = { record: vi.fn().mockResolvedValue(undefined) };
    service = new ManagedSitesService(
      repo as never,
      {} as never,
      {} as never,
      activity as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { beforeSiteDeletion: vi.fn(), afterSiteDeletion: vi.fn() } as never,
    );
    vi.spyOn(service, 'build').mockResolvedValue({ status: 'LIVE' } as never);
  });

  it('checks in order: extra off 409, not the client menu 404, English 422, taken 409', async () => {
    repo.findByProject!.mockResolvedValue(site({ menuEnabled: false }));
    const off = await service.setMenuLink(admin, 'p1', 'm1').catch((e) => e);
    expect(off).toBeInstanceOf(ConflictException);
    expect(off.getResponse()).toMatchObject({ code: 'MENU_EXTRA_OFF' });

    repo.findByProject!.mockResolvedValue(site());
    repo.findMenu!.mockResolvedValue(menu({ ownerId: 'u9' }));
    await expect(service.setMenuLink(admin, 'p1', 'm1')).rejects.toBeInstanceOf(NotFoundException);
    repo.findMenu!.mockResolvedValue(null);
    await expect(service.setMenuLink(admin, 'p1', 'm1')).rejects.toBeInstanceOf(NotFoundException);

    repo.findMenu!.mockResolvedValue(menu({ language: 'EN' }));
    await expect(service.setMenuLink(admin, 'p1', 'm1')).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );

    repo.findMenu!.mockResolvedValue(menu());
    repo.siteOfMenu!.mockResolvedValue({ id: 's2', projectId: 'p2' });
    const taken = await service.setMenuLink(admin, 'p1', 'm1').catch((e) => e);
    expect(taken.getResponse()).toMatchObject({ code: 'MENU_LINKED' });
    expect(repo.linkMenu).not.toHaveBeenCalled();
  });

  it('turns a lost race into the same answers', async () => {
    repo.linkMenu!.mockResolvedValue({ ok: false, reason: 'LINKED' });
    expect(
      (await service.setMenuLink(admin, 'p1', 'm1').catch((e) => e)).getResponse(),
    ).toMatchObject({ code: 'MENU_LINKED' });
    repo.linkMenu!.mockResolvedValue({ ok: false, reason: 'ENGLISH' });
    await expect(service.setMenuLink(admin, 'p1', 'm1')).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    repo.linkMenu!.mockRejectedValue({ code: 'P2002' });
    expect(
      (await service.setMenuLink(admin, 'p1', 'm1').catch((e) => e)).getResponse(),
    ).toMatchObject({ code: 'MENU_LINKED' });
  });

  it('links and logs it, and answers without building: the site is due and the job builds it', async () => {
    await service.setMenuLink(admin, 'p1', 'm1');
    expect(repo.linkMenu!.mock.calls[0]!.slice(0, 3)).toEqual(['s1', 'p1', 'm1']);
    // Due now (no lease): the fourth argument is the moment of the request.
    expect(
      Math.abs((repo.linkMenu!.mock.calls[0]![3] as Date).getTime() - Date.now()),
    ).toBeLessThan(5_000);
    expect(repo.linkMenu!.mock.calls[0]).toHaveLength(4);
    expect(service.build).not.toHaveBeenCalled();
    expect(repo.settleMenuBuild).not.toHaveBeenCalled();
    expect(activity.record).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        action: 'project.site_menu_linked',
        details: { menuId: 'm1', slug: 'bar-pepe' },
      }),
    );
  });

  it('logs the unlink of the menu a site is switched away from', async () => {
    repo.linkMenu!.mockResolvedValue({
      ok: true,
      site: site(),
      previous: { id: 'm0', slug: 'old' },
    });
    await service.setMenuLink(admin, 'p1', 'm1');
    expect(activity.record).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        action: 'project.site_menu_unlinked',
        details: { menuId: 'm0', slug: 'old', reason: 'manual' },
      }),
    );
  });

  it('unlinks with null (even with the extra off) and does nothing when not linked', async () => {
    await service.setMenuLink(admin, 'p1', null);
    expect(repo.unlinkMenu).not.toHaveBeenCalled();
    repo.findByProject!.mockResolvedValue(site({ menuId: 'm1', menuEnabled: false }));
    await service.setMenuLink(admin, 'p1', null);
    expect(repo.unlinkMenu).toHaveBeenCalledOnce();
    expect(activity.record).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        action: 'project.site_menu_unlinked',
        details: { menuId: 'm1', slug: 'bar-pepe', reason: 'manual' },
      }),
    );
    expect(service.build).not.toHaveBeenCalled();
  });
});
