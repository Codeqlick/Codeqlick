import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Prisma, Role } from '../src/generated/prisma/client.js';
import { MenuSiteBuildService } from '../src/modules/managed-sites/menu-site-build.service.js';
import { SiteBuilderClient } from '../src/modules/managed-sites/site-builder.client.js';
import { MENU_TERMS_VERSION } from '../src/modules/menus/menu-limits.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// Architecture 4.20, part 2b: the link between a website and a menu, who may edit a linked menu,
// the debounced build job and the canonical test.
const tag = randomUUID().slice(0, 8);
const MINUTE = 60_000;

const siteContent = {
  business: { name: 'Bar Pepe', description: 'Tapas en Triana.', schemaType: 'Restaurant' },
  theme: {
    primary: '#A84A33',
    primaryText: '#FFFFFF',
    background: '#FBF7F4',
    surface: '#F4ECE6',
    text: '#2A1F1C',
    muted: '#6B5A54',
    headingFont: 'playfair',
    bodyFont: 'inter',
    corners: 'round',
  },
  contact: { phone: '954 00 00 00' },
  hours: [{ days: 'Martes a viernes', hours: '9:30-20:00' }],
  hero: {
    title: 'Tapas de siempre',
    text: 'Cocina casera.',
    image: { file: 'hero.jpg', alt: 'La barra' },
    primary: { label: 'Reservar', href: '#contacto' },
  },
  contactSection: { title: 'Visítanos' },
  legal: { owner: 'Pepe', taxId: '0', address: 'Sevilla', email: 'pepe@example.com' },
  english: true,
};

const menuContent = {
  en: { title: 'Menu', note: 'Ask us about allergens' },
  categories: [
    {
      key: 'cat00001',
      name: 'Entrantes',
      en: { name: 'Starters' },
      items: [
        {
          key: 'it000001',
          name: 'Croquetas',
          price: '9',
          allergens: ['gluten', 'milk'],
          en: { name: 'Croquettes' },
        },
        { key: 'it000002', name: 'Secreto', hidden: true, en: { name: 'Secret' } },
        { key: 'it000003', name: 'Flan', price: 'desde 4', soldOut: true },
      ],
    },
    { key: 'cat00002', name: 'Vacía', items: [{ key: 'it000004', name: 'Oculto', hidden: true }] },
  ],
};

describe('A website shows a menu of the Menu app (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jobs: MenuSiteBuildService;
  const builds: Array<{ slug: string; content: Record<string, any> }> = [];
  let buildImpl: () => Promise<
    { ok: true; release: string; ms: number } | { ok: false; error: string }
  >;
  const ids: Record<string, string> = {};
  const auth: Record<string, { Authorization: string }> = {};
  let ip = 0;

  const server = () => app.getHttpServer();
  const from = () => ({ 'X-Forwarded-For': `10.9.${tag.charCodeAt(0)}.${++ip}` });
  const sign = async (id: string, email: string, role: Role, acc?: string) => ({
    Authorization: `Bearer ${await app.get(JwtService).signAsync({ sub: id, email, name: email, role, ...(acc ? { acc } : {}) })}`,
  });
  const link = (project: string, menuId: string | null, who = 'owner') =>
    request(server())
      .put(`/v1/portal/projects/${project}/site/menu-link`)
      .set(auth[who]!)
      .set(from())
      .send({ menuId });
  const site = (project = ids.project!) =>
    prisma.managedSite.findUniqueOrThrow({ where: { projectId: project } });
  const menuPath = (id = ids.menu!) => `/v1/menus/${id}`;
  const read = (who: string, id = ids.menu!) =>
    request(server()).get(menuPath(id)).set(auth[who]!).set(from());
  const flags = (who: string, key: string, body: object) =>
    request(server()).patch(`${menuPath()}/items/${key}`).set(auth[who]!).set(from()).send(body);
  /** A tick at a moment of the job's own clock (every lease is taken from it). */
  const tickAt = async (date: Date) => {
    // Only the sites of the test in hand are due (the other two are left alone).
    await prisma.managedSite.updateMany({
      where: { projectId: { in: [ids.second!, ids.foreign!] } },
      data: { menuDirtyAt: null },
    });
    jobs.clock = () => date;
    return jobs.tick(date);
  };
  const portalMenu = async () =>
    (
      await request(server())
        .get(`/v1/portal/projects/${ids.project}/site`)
        .set(auth.owner!)
        .expect(200)
    ).body.menu;
  const activity = (action: string, targetId: string) =>
    prisma.activityLog.findMany({ where: { action, targetId }, orderBy: { createdAt: 'asc' } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    jobs = app.get(MenuSiteBuildService);
    buildImpl = () => Promise.resolve({ ok: true, release: 'r', ms: 1 });
    vi.spyOn(app.get(SiteBuilderClient), 'build').mockImplementation((input) => {
      builds.push(input as never);
      return buildImpl();
    });

    const make = (role: Role, name: string, extra: object = {}) =>
      prisma.user.create({
        data: {
          email: `e2e-ml-${name}-${tag}@codeqlick.test`,
          name,
          role,
          passwordHash: 'x',
          ...extra,
        },
      });
    const admin = await make(Role.ADMIN, 'admin');
    const owner = await make(Role.CLIENT, 'owner');
    const member = await make(Role.CLIENT, 'member', { memberOfId: owner.id });
    const other = await make(Role.CLIENT, 'other');
    Object.assign(ids, { admin: admin.id, owner: owner.id, member: member.id, other: other.id });
    auth.admin = await sign(admin.id, admin.email, Role.ADMIN);
    auth.owner = await sign(owner.id, owner.email, Role.CLIENT);
    auth.member = await sign(member.id, member.email, Role.CLIENT, owner.id);
    auth.other = await sign(other.id, other.email, Role.CLIENT);

    const project = await prisma.clientProject.create({
      data: { clientId: owner.id, name: 'Bar Pepe' },
    });
    const second = await prisma.clientProject.create({
      data: { clientId: owner.id, name: 'Bar Pepe 2' },
    });
    const foreign = await prisma.clientProject.create({
      data: { clientId: other.id, name: 'Otra' },
    });
    ids.project = project.id;
    ids.second = second.id;
    ids.foreign = foreign.id;
    const mk = (projectId: string, slug: string, extra: object = {}) =>
      prisma.managedSite.create({
        data: {
          projectId,
          slug,
          preset: 'peluqueria',
          content: siteContent,
          menuEnabled: true,
          ...extra,
        },
      });
    await mk(project.id, `pepe-${tag}`);
    await mk(second.id, `pepe2-${tag}`);
    await mk(foreign.id, `otra-${tag}`, { menuEnabled: false });

    const menu = await prisma.menu.create({
      data: {
        ownerId: owner.id,
        slug: `pepe-${tag}`,
        kind: 'MENU',
        termsVersion: MENU_TERMS_VERSION,
        termsAcceptedAt: new Date(),
        businessName: 'Bar Pepe',
        language: 'ES',
        title: 'Carta',
        intro: 'Todo casero',
        content: menuContent,
      },
    });
    ids.menu = menu.id;
    const english = await prisma.menu.create({
      data: {
        ownerId: owner.id,
        slug: `pepe-en-${tag}`,
        kind: 'MENU',
        termsVersion: MENU_TERMS_VERSION,
        termsAcceptedAt: new Date(),
        businessName: 'Bar Pepe',
        language: 'EN',
        title: 'Menu',
        content: {
          categories: [
            { key: 'cat00009', name: 'Starters', items: [{ key: 'it000009', name: 'Fries' }] },
          ],
        },
      },
    });
    ids.english = english.id;
    const others = await prisma.menu.create({
      data: {
        ownerId: other.id,
        slug: `otro-${tag}`,
        kind: 'MENU',
        termsVersion: MENU_TERMS_VERSION,
        termsAcceptedAt: new Date(),
        businessName: 'Otro',
        language: 'ES',
        title: 'Carta',
        content: {
          categories: [{ key: 'cat00008', name: 'A', items: [{ key: 'it000008', name: 'B' }] }],
        },
      },
    });
    ids.otherMenu = others.id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.clientProject.deleteMany({
        where: { clientId: { in: [ids.owner!, ids.other!] } },
      });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@codeqlick.test` } } });
    }
    await app?.close();
  });

  describe('linking', () => {
    it('refuses while the extra is off, without revealing menus of other accounts', async () => {
      // The foreign site has the extra off and is another client's: the project is not mine (404).
      await link(ids.foreign!, ids.menu!).expect(404);
      await prisma.managedSite.update({
        where: { projectId: ids.second! },
        data: { menuEnabled: false },
      });
      const off = await link(ids.second!, ids.menu!).expect(409);
      expect(off.body.code).toBe('MENU_EXTRA_OFF');
      await prisma.managedSite.update({
        where: { projectId: ids.second! },
        data: { menuEnabled: true },
      });
    });

    it('answers 404 for another account menu and 422 for a menu in English', async () => {
      await link(ids.project!, ids.otherMenu!).expect(404);
      await link(ids.project!, randomUUID()).expect(404);
      const english = await link(ids.project!, ids.english!).expect(422);
      expect(english.body.errors[0].path).toBe('menuId');
      expect((await site()).menuId).toBeNull();
    });

    it('links the menu without building in the request, then the job builds it, and logs it', async () => {
      builds.length = 0;
      const before = Date.now();
      const res = await link(ids.project!, ids.menu!).expect(200);
      expect(res.body.menu).toMatchObject({
        enabled: true,
        // Not built yet: nothing claims it is shown, and it says it is updating.
        published: false,
        legacy: false,
        updating: true,
        failed: false,
        visible: true,
        link: { id: ids.menu, slug: `pepe-${tag}`, businessName: 'Bar Pepe', hasEnglish: true },
      });
      expect(res.body.menu.available.map((m: { id: string }) => m.id)).not.toContain(ids.menu);
      expect(res.body.menu.available.map((m: { id: string }) => m.id)).not.toContain(ids.english);
      const row = await site();
      expect(row.menuId).toBe(ids.menu);
      expect(row.menuLinkedAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect(row.menuMigratedAt).not.toBeNull();
      expect(row.menuDirtyAt).not.toBeNull();
      expect(row.menuBuiltAt).toBeNull();
      expect(builds).toHaveLength(0);
      // The job builds it within a tick: the lease is released and the menu was in it.
      expect(await tickAt(new Date(Date.now() + 1_000))).toBe(1);
      const built = await site();
      expect(built.menuDirtyAt).toBeNull();
      expect(built.menuBuiltAt!.getTime()).toBeGreaterThanOrEqual(row.menuLinkedAt!.getTime());

      expect(builds).toHaveLength(1);
      const sent = builds[0]!.content;
      // Hidden items and the category left empty by hiding never reach the builder.
      expect(sent.menu).toEqual({
        title: 'Carta',
        intro: 'Todo casero',
        // Written only in English: the Spanish key is empty so /en/carta shows it.
        note: '',
        kind: 'MENU',
        managed: true,
        categories: [
          {
            name: 'Entrantes',
            items: [
              {
                name: 'Croquetas',
                price: expect.stringMatching(/^9\s€$/),
                allergens: ['gluten', 'milk'],
              },
              { name: 'Flan', price: 'desde 4', soldOut: true },
            ],
          },
        ],
      });
      expect(JSON.stringify(sent)).not.toContain('Secreto');
      expect(JSON.stringify(sent)).not.toContain('Oculto');
      // English by position after the filter (the hidden item had a twin), only with `english`.
      expect(sent.en.menu).toMatchObject({
        title: 'Menu',
        note: 'Ask us about allergens',
        categories: [
          {
            name: 'Starters',
            items: [{ name: 'Croquettes', price: expect.stringContaining('€9') }, {}],
          },
        ],
      });
      // The business name, address and opening note belong to the website.
      expect(JSON.stringify(sent.menu)).not.toContain('Bar Pepe');

      const logged = await activity('project.site_menu_linked', ids.project!);
      expect(logged).toHaveLength(1);
      expect(logged[0]!.details).toMatchObject({ menuId: ids.menu, slug: `pepe-${tag}` });
    });

    it('is unique: another website cannot show the same menu', async () => {
      const taken = await link(ids.second!, ids.menu!).expect(409);
      expect(taken.body.code).toBe('MENU_LINKED');
      expect((await site(ids.second!)).menuId).toBeNull();
      // And the linked menu is not offered to it.
      const view = await request(server())
        .get(`/v1/portal/projects/${ids.second}/site`)
        .set(auth.owner!)
        .expect(200);
      expect(view.body.menu.available.map((m: { id: string }) => m.id)).not.toContain(ids.menu);
    });

    it('keeps the link while the extra is off, leaving the menu out of the build', async () => {
      builds.length = 0;
      await request(server())
        .put(`/v1/admin/projects/${ids.project}/site/menu`)
        .set(auth.admin!)
        .send({ enabled: false })
        .expect(200);
      expect(builds.at(-1)!.content.menu).toBeUndefined();
      expect((await site()).menuId).toBe(ids.menu);
      expect((await site()).menuBuiltAt).toBeNull();
      await request(server())
        .put(`/v1/admin/projects/${ids.project}/site/menu`)
        .set(auth.admin!)
        .send({ enabled: true })
        .expect(200);
      expect(builds.at(-1)!.content.menu.title).toBe('Carta');
      expect((await site()).menuBuiltAt).not.toBeNull();
    });

    it('lets the admin copy link and unlink too, with the same checks', async () => {
      await request(server())
        .put(`/v1/admin/projects/${ids.project}/site/menu-link`)
        .set(auth.admin!)
        .send({ menuId: ids.otherMenu })
        .expect(404);
      const unlinked = await request(server())
        .put(`/v1/admin/projects/${ids.project}/site/menu-link`)
        .set(auth.admin!)
        .send({ menuId: null })
        .expect(200);
      expect(unlinked.body.menu.link).toBeNull();
      expect((await site()).menuId).toBeNull();
      const logged = await activity('project.site_menu_unlinked', ids.project!);
      expect(logged.at(-1)!.details).toMatchObject({ reason: 'manual', menuId: ids.menu });
      // Never read again: the site is migrated, so its own `menu` key cannot come back.
      expect((await site()).menuMigratedAt).not.toBeNull();
      const relinked = await request(server())
        .put(`/v1/admin/projects/${ids.project}/site/menu-link`)
        .set(auth.admin!)
        .send({ menuId: ids.menu })
        .expect(200);
      expect(relinked.body.menu.link.id).toBe(ids.menu);
    });
  });

  describe('editing a linked menu', () => {
    it('is open to the account people and the team, and nobody else', async () => {
      await read('owner').expect(200);
      const viewed = await read('member').expect(200);
      expect(viewed.body.site).toMatchObject({
        projectId: ids.project,
        name: 'Bar Pepe',
        menuEnabled: true,
        live: false,
      });
      await read('admin').expect(200);
      await read('other').expect(404);
      await request(server()).get(`${menuPath()}/qr.svg`).set(auth.member!).set(from()).expect(200);
      await request(server()).get(`${menuPath()}/qr.svg`).set(auth.other!).set(from()).expect(404);
      // Create, delete and the list stay the owner's.
      const list = await request(server())
        .get('/v1/menus')
        .set(auth.member!)
        .set(from())
        .expect(200);
      expect(list.body.items).toEqual([]);
      await request(server()).delete(menuPath()).set(auth.member!).set(from()).expect(404);
      await request(server()).delete(menuPath()).set(auth.admin!).set(from()).expect(404);
      const mine = await request(server())
        .get('/v1/menus')
        .set(auth.owner!)
        .set(from())
        .expect(200);
      const row = mine.body.items.find((item: { id: string }) => item.id === ids.menu);
      expect(row.site).toEqual({ projectId: ids.project, name: 'Bar Pepe' });
    });

    it('logs the admin save as menu.team_edit, not the owner or a member', async () => {
      const revision = (await read('owner')).body.revision as number;
      await request(server())
        .patch(menuPath())
        .set(auth.owner!)
        .set(from())
        .send({ revision, intro: 'Todo casero y de temporada' })
        .expect(200);
      await request(server())
        .patch(menuPath())
        .set(auth.member!)
        .set(from())
        .send({ revision: revision + 1, note: 'Cerramos los lunes' })
        .expect(200);
      expect(await activity('menu.team_edit', ids.menu!)).toHaveLength(0);
      const saved = await request(server())
        .patch(menuPath())
        .set(auth.admin!)
        .set(from())
        .send({ revision: revision + 2, businessName: 'Bar Pepe Triana' })
        .expect(200);
      expect(saved.body.businessName).toBe('Bar Pepe Triana');
      const logged = await activity('menu.team_edit', ids.menu!);
      expect(logged).toHaveLength(1);
      expect(logged[0]!.actorId).toBe(ids.admin);
      await flags('admin', 'it000003', { soldOut: false }).expect(200);
      expect(await activity('menu.team_edit', ids.menu!)).toHaveLength(2);
      await flags('other', 'it000003', { soldOut: true }).expect(404);
    });

    it('applies the owner limits and rules, not the caller', async () => {
      // A member saving too many categories hits the owner's limit (20), as the owner would.
      const revision = (await read('owner')).body.revision as number;
      const categories = Array.from({ length: 21 }, (_v, i) => ({
        name: `C${i}`,
        items: [{ name: 'x' }],
      }));
      const refused = await request(server())
        .put(`${menuPath()}/content`)
        .set(auth.member!)
        .set(from())
        .send({ revision, content: { categories } })
        .expect(422);
      expect(refused.body.errors[0].path).toMatch(/^content\.categories/);
    });

    it('refuses a menu in English while it is linked (422 on language)', async () => {
      const revision = (await read('owner')).body.revision as number;
      // It has twins: the app's own rule comes first...
      const res = await request(server())
        .patch(menuPath())
        .set(auth.owner!)
        .set(from())
        .send({ revision, language: 'EN' })
        .expect(422);
      expect(res.body.errors[0].path).toBe('language');
      // ...and a menu without twins is refused for being linked.
      const plain = await prisma.menu.create({
        data: {
          ownerId: ids.owner!,
          slug: `plain-${tag}`,
          kind: 'MENU',
          termsVersion: MENU_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          businessName: 'Plain',
          language: 'ES',
          title: 'Carta',
          content: {
            categories: [{ key: 'cat00007', name: 'A', items: [{ key: 'it000007', name: 'B' }] }],
          },
        },
      });
      await link(ids.second!, plain.id).expect(200);
      const linked = await request(server())
        .patch(`/v1/menus/${plain.id}`)
        .set(auth.owner!)
        .set(from())
        .send({ revision: 1, language: 'EN' })
        .expect(422);
      expect(linked.body.errors[0]).toMatchObject({ path: 'language' });
      expect((await prisma.menu.findUniqueOrThrow({ where: { id: plain.id } })).language).toBe(
        'ES',
      );
      // Unlinked, the same change works.
      await link(ids.second!, null).expect(200);
      await request(server())
        .patch(`/v1/menus/${plain.id}`)
        .set(auth.owner!)
        .set(from())
        .send({ revision: 1, language: 'EN' })
        .expect(200);
    });
  });

  describe('the build job', () => {
    const due = async () => (await site()).menuDirtyAt;
    const clear = () =>
      prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { menuDirtyAt: null },
      });

    it('makes 60 saves one build', async () => {
      await clear();
      builds.length = 0;
      const t0 = Date.now();
      for (let i = 0; i < 60; i += 1) {
        await flags('owner', 'it000003', { soldOut: i % 2 === 0 }).expect(200);
      }
      const first = await due();
      // The first save set it 60 s ahead and the next ones left it (it was already sooner).
      expect(first!.getTime()).toBeGreaterThanOrEqual(t0 + MINUTE);
      expect(first!.getTime()).toBeLessThan(Date.now() + MINUTE + 1);
      // Not due yet: nothing is built.
      expect(await tickAt(new Date())).toBe(0);
      expect(builds).toHaveLength(0);
      // Due: one build carries every save, and the due time is cleared.
      expect(await tickAt(new Date(Date.now() + MINUTE + 5_000))).toBe(1);
      expect(builds).toHaveLength(1);
      expect(await due()).toBeNull();
      expect(await tickAt(new Date(Date.now() + 10 * MINUTE))).toBe(0);
    });

    it('keeps a save made during the build, which schedules the next one', async () => {
      await clear();
      await flags('owner', 'it000003', { soldOut: true }).expect(200);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      buildImpl = async () => {
        await gate;
        return { ok: true, release: 'r', ms: 1 };
      };
      const running = tickAt(new Date(Date.now() + MINUTE + 5_000));
      // The lease is 15 minutes ahead while it builds.
      await vi.waitFor(async () => {
        expect((await due())!.getTime()).toBeGreaterThan(Date.now() + 10 * MINUTE);
      });
      await flags('owner', 'it000003', { soldOut: false }).expect(200);
      const own = await due();
      // The save brought the due time forward to its own (a minute ahead).
      expect(own!.getTime()).toBeLessThan(Date.now() + 2 * MINUTE);
      release();
      expect(await running).toBe(1);
      buildImpl = () => Promise.resolve({ ok: true, release: 'r', ms: 1 });
      // The build did not clear it: it no longer held the lease's value.
      expect((await due())!.getTime()).toBe(own!.getTime());
    });

    it('keeps the due time when a build fails and retries after 15 minutes', async () => {
      await clear();
      await flags('owner', 'it000003', { soldOut: true }).expect(200);
      buildImpl = () => Promise.resolve({ ok: false, error: 'builder down' });
      const now = new Date(Date.now() + MINUTE + 5_000);
      expect(await tickAt(now)).toBe(1);
      const lease = await due();
      expect(lease!.getTime()).toBe(now.getTime() + 15 * MINUTE);
      expect((await site()).lastBuildError).toContain('builder down');
      // Not due again before the lease ends.
      expect(await tickAt(new Date(now.getTime() + 10 * MINUTE))).toBe(0);
      // After it ends, a build that works clears it.
      buildImpl = () => Promise.resolve({ ok: true, release: 'r', ms: 1 });
      expect(await tickAt(new Date(now.getTime() + 16 * MINUTE))).toBe(1);
      expect(await due()).toBeNull();
    });

    it('builds pausing, resuming and suspending at once, leaving the page out', async () => {
      await clear();
      builds.length = 0;
      const revision = (await read('owner')).body.revision as number;
      const t0 = Date.now();
      await request(server())
        .patch(menuPath())
        .set(auth.owner!)
        .set(from())
        .send({ revision, enabled: false })
        .expect(200);
      expect((await due())!.getTime()).toBeLessThan(t0 + 5_000);
      expect(await tickAt(new Date(Date.now() + 1_000))).toBe(1);
      expect(builds.at(-1)!.content.menu).toBeUndefined();
      expect((await site()).menuBuiltAt).toBeNull();
      expect((await site()).menuId).toBe(ids.menu);
      // Rebuilt without the page: not published, and nothing to show.
      expect(await portalMenu()).toMatchObject({
        published: false,
        visible: false,
        updating: false,
      });

      await request(server())
        .patch(menuPath())
        .set(auth.owner!)
        .set(from())
        .send({ revision: revision + 1, enabled: true })
        .expect(200);
      expect(await tickAt(new Date(Date.now() + 1_000))).toBe(1);
      expect(builds.at(-1)!.content.menu.title).toBe('Carta');
      expect(await portalMenu()).toMatchObject({ published: true, visible: true });

      await request(server())
        .post(`/v1/admin/menus/${ids.menu}/suspend`)
        .set(auth.admin!)
        .send({ reason: 'Spam in the menu' })
        .expect(204);
      expect(await tickAt(new Date(Date.now() + 1_000))).toBe(1);
      expect(builds.at(-1)!.content.menu).toBeUndefined();
      expect(await portalMenu()).toMatchObject({ published: false, visible: false });
      await request(server())
        .delete(`/v1/admin/menus/${ids.menu}/suspension`)
        .set(auth.admin!)
        .expect(204);
      expect(await tickAt(new Date(Date.now() + 1_000))).toBe(1);
      expect(builds.at(-1)!.content.menu.title).toBe('Carta');
    });

    it('leaves the menu out when every item is hidden, and brings it back', async () => {
      await clear();
      const row = await prisma.menu.findUniqueOrThrow({ where: { id: ids.menu! } });
      const content = row.content as typeof menuContent;
      const hidden = {
        ...content,
        categories: content.categories.map((category) => ({
          ...category,
          items: category.items.map((item) => ({ ...item, hidden: true })),
        })),
      };
      await prisma.menu.update({ where: { id: ids.menu! }, data: { content: hidden } });
      // The quick change of one item re-saves the content: all of them stay hidden.
      await flags('owner', 'it000001', { hidden: true }).expect(200);
      builds.length = 0;
      expect(await tickAt(new Date(Date.now() + MINUTE + 5_000))).toBe(1);
      expect(builds.at(-1)!.content.menu).toBeUndefined();
      // An empty menu (every item hidden) is not published after the rebuild.
      expect(await portalMenu()).toMatchObject({ published: false, visible: false });
      await flags('owner', 'it000001', { hidden: false }).expect(200);
      expect(await tickAt(new Date(Date.now() + MINUTE + 5_000))).toBe(1);
      expect(builds.at(-1)!.content.menu.categories).toHaveLength(1);
      await prisma.menu.update({ where: { id: ids.menu! }, data: { content: menuContent } });
    });

    it('never publishes the draft and ignores the site content menu once linked', async () => {
      const draft = {
        ...siteContent,
        hero: { ...siteContent.hero, title: 'Borrador sin publicar' },
      };
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: {
          draftContent: draft,
          draftKey: `key-${tag}-0123456789abcdef`,
          content: {
            ...siteContent,
            menu: { title: 'Viejo', categories: [{ name: 'X', items: [{ name: 'Y' }] }] },
          },
        },
      });
      await flags('owner', 'it000003', { soldOut: false }).expect(200);
      builds.length = 0;
      expect(await tickAt(new Date(Date.now() + MINUTE + 5_000))).toBe(1);
      const sent = builds.at(-1)!.content;
      expect(sent.hero.title).toBe('Tapas de siempre');
      expect(sent.menu.title).toBe('Carta');
      expect(JSON.stringify(sent)).not.toContain('Viejo');
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { content: siteContent, draftContent: Prisma.DbNull, draftKey: null },
      });
    });
  });

  describe('a lease that is already over', () => {
    const idle = () =>
      prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { menuDirtyAt: null },
      });

    /** Runs `action` while a build is in progress whose lease has already run out. */
    const duringExpiredLease = async (action: () => Promise<unknown>) => {
      await idle();
      await flags('owner', 'it000003', { soldOut: true }).expect(200);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      buildImpl = async () => {
        await gate;
        return { ok: true, release: 'r', ms: 1 };
      };
      const running = tickAt(new Date(Date.now() + MINUTE + 5_000));
      await vi.waitFor(async () => {
        expect(((await site()).menuDirtyAt ?? new Date(0)).getTime()).toBeGreaterThan(
          Date.now() + 10 * MINUTE,
        );
      });
      // The build is slow: its lease is over (the clock moved on) while it is still running.
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { menuDirtyAt: new Date(Date.now() - MINUTE) },
      });
      await action();
      release();
      expect(await running).toBe(1);
      buildImpl = () => Promise.resolve({ ok: true, release: 'r', ms: 1 });
    };

    it('does not settle away a save made during the build', async () => {
      await duringExpiredLease(() => flags('owner', 'it000003', { soldOut: false }).expect(200));
      // Still due: the build that just finished did not carry that save.
      expect((await site()).menuDirtyAt).not.toBeNull();
      builds.length = 0;
      expect(await tickAt(new Date(Date.now() + MINUTE))).toBe(1);
      expect((await site()).menuDirtyAt).toBeNull();
    });

    it('does not leave a suspended menu published', async () => {
      await duringExpiredLease(() =>
        request(server())
          .post(`/v1/admin/menus/${ids.menu}/suspend`)
          .set(auth.admin!)
          .send({ reason: 'Spam during a build' })
          .expect(204),
      );
      expect((await site()).menuDirtyAt).not.toBeNull();
      builds.length = 0;
      expect(await tickAt(new Date(Date.now() + MINUTE))).toBe(1);
      expect(builds.at(-1)!.content.menu).toBeUndefined();
      await request(server())
        .delete(`/v1/admin/menus/${ids.menu}/suspension`)
        .set(auth.admin!)
        .expect(204);
      expect(await tickAt(new Date(Date.now() + MINUTE))).toBe(1);
      expect(builds.at(-1)!.content.menu.title).toBe('Carta');
    });
  });

  describe('the two pages and one canonical', () => {
    const page = (slug: string, lang = 'es') =>
      request(server()).get(`/v1/menus/p/${slug}?lang=${lang}`).set(from());
    const sitemap = async () =>
      (
        (await request(server()).get('/v1/menus/sitemap').set(from()).expect(200)).body
          .items as Array<{ slug: string }>
      ).map((item) => item.slug);

    it('points to the website only while the link is live', async () => {
      const slug = `pepe-${tag}`;
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { domain: `pepe-${tag}.example.test`, domainState: 'ELSEWHERE' },
      });
      // Not live: the domain does not answer yet.
      expect((await page(slug).expect(200)).body.site).toBeNull();
      expect(await sitemap()).toContain(slug);

      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { domainState: 'LIVE' },
      });
      const row = await site();
      expect(row.menuBuiltAt!.getTime()).toBeGreaterThanOrEqual(row.menuLinkedAt!.getTime());
      const live = await page(slug).expect(200);
      expect(live.body.site).toEqual({ origin: `https://pepe-${tag}.example.test`, english: true });
      expect(await sitemap()).not.toContain(slug);
      const view = await read('owner').expect(200);
      expect(view.body.site.live).toBe(true);

      // A site that never built the menu since the link is not live.
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { menuBuiltAt: new Date(row.menuLinkedAt!.getTime() - 1) },
      });
      expect((await page(slug).expect(200)).body.site).toBeNull();
      expect(await sitemap()).toContain(slug);
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { menuBuiltAt: row.menuBuiltAt },
      });

      // The extra off, or the website's English off, change the answer.
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { menuEnabled: false },
      });
      expect((await page(slug).expect(200)).body.site).toBeNull();
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { menuEnabled: true, content: { ...siteContent, english: false } },
      });
      expect((await page(slug).expect(200)).body.site.english).toBe(false);
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { content: siteContent },
      });

      // Paused: the page is gone and so is the link.
      await prisma.menu.update({ where: { id: ids.menu! }, data: { enabled: false } });
      await page(slug).expect(404);
      await prisma.menu.update({ where: { id: ids.menu! }, data: { enabled: true } });
      expect((await page(slug).expect(200)).body.site).not.toBeNull();
    });
  });

  describe('who loses access, and what races cannot do', () => {
    const newMenu = (slug: string, ownerId = ids.owner!) =>
      prisma.menu.create({
        data: {
          ownerId,
          slug: `${slug}-${tag}`,
          kind: 'MENU',
          termsVersion: MENU_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          businessName: slug,
          language: 'ES',
          title: 'Carta',
          content: {
            categories: [{ key: 'cat00005', name: 'A', items: [{ key: 'it000005', name: 'B' }] }],
          },
        },
      });
    const unlinkAll = () =>
      prisma.managedSite.updateMany({
        where: { projectId: { in: [ids.project!, ids.second!, ids.foreign!] } },
        data: { menuId: null, menuLinkedAt: null, menuBuiltAt: null },
      });
    const transfer = (to: string) =>
      request(server())
        .patch(`/v1/admin/projects/${ids.project}`)
        .set(auth.admin!)
        .send({ clientId: to });

    it('ends for the account people and the team when the menu is unlinked or transferred', async () => {
      const menu = await newMenu('access');
      await link(ids.project!, menu.id).expect(200);
      await read('member', menu.id).expect(200);
      await read('admin', menu.id).expect(200);

      await link(ids.project!, null).expect(200);
      await read('member', menu.id).expect(404);
      await read('admin', menu.id).expect(404);
      await read('owner', menu.id).expect(200);

      await link(ids.project!, menu.id).expect(200);
      await transfer(ids.other!).expect(200);
      await read('member', menu.id).expect(404);
      await read('admin', menu.id).expect(404);
      await transfer(ids.owner!).expect(200);
      await read('member', menu.id).expect(404);
      expect((await site()).menuId).toBeNull();
    });

    it('gives the account people nothing through a link of another account project', async () => {
      const menu = await newMenu('stale');
      // A link that should not exist (made by hand): the website belongs to another client.
      await prisma.managedSite.update({
        where: { projectId: ids.foreign! },
        data: { menuId: menu.id },
      });
      await read('member', menu.id).expect(404);
      const admin = await read('admin', menu.id).expect(200);
      expect(admin.body.site.projectId).toBe(ids.foreign);
      await unlinkAll();
    });

    it('applies the owner slug rules when an admin or a member edits', async () => {
      const menu = await newMenu('rules');
      await link(ids.project!, menu.id).expect(200);
      const revision = (await read('owner', menu.id)).body.revision as number;
      for (const who of ['admin', 'member']) {
        const refused = await request(server())
          .patch(`/v1/menus/${menu.id}`)
          .set(auth[who]!)
          .set(from())
          .send({ revision, slug: `codeqlick-vip-${tag}` })
          .expect(422);
        expect(refused.body.errors[0]).toMatchObject({ path: 'slug' });
        const check = await request(server())
          .get(`/v1/menus/slug-check?slug=codeqlick-vip-${tag}&menuId=${menu.id}`)
          .set(auth[who]!)
          .set(from())
          .expect(200);
        expect(check.body).toEqual({ available: false, reason: 'reserved' });
      }
      await unlinkAll();
    });

    it('lets only one website show a menu when two ask at the same time', async () => {
      for (let round = 0; round < 4; round += 1) {
        const menu = await newMenu(`same${round}`);
        const answers = await Promise.all([
          link(ids.project!, menu.id),
          link(ids.second!, menu.id),
        ]);
        expect(answers.map((res) => res.status).toSorted()).toEqual([200, 409]);
        expect(await prisma.managedSite.count({ where: { menuId: menu.id } })).toBe(1);
        await unlinkAll();
      }
    });

    it('never leaves an English menu linked when language and link race', async () => {
      for (let round = 0; round < 6; round += 1) {
        const menu = await newMenu(`race${round}`);
        const [linked, changed] = await Promise.all([
          link(ids.project!, menu.id),
          request(server())
            .patch(`/v1/menus/${menu.id}`)
            .set(auth.owner!)
            .set(from())
            .send({ revision: menu.revision, language: 'EN' }),
        ]);
        // Either order is fine, but one of them lost, and the result is consistent.
        const row = await prisma.menu.findUniqueOrThrow({ where: { id: menu.id } });
        const shown = await prisma.managedSite.count({ where: { menuId: menu.id } });
        expect(row.language === 'EN' && shown > 0).toBe(false);
        expect(linked.status === 200 || changed.status === 200).toBe(true);
        expect([200, 404, 409, 422]).toContain(linked.status);
        expect([200, 422]).toContain(changed.status);
        await unlinkAll();
      }
    });

    it('never links a menu to a project that moved to another client', async () => {
      for (let round = 0; round < 6; round += 1) {
        const menu = await newMenu(`move${round}`);
        const [linked, moved] = await Promise.all([
          link(ids.project!, menu.id),
          transfer(ids.other!),
        ]);
        expect(moved.status).toBe(200);
        expect([200, 404]).toContain(linked.status);
        const row = await site();
        // The project is the other client's now: the owner's menu cannot be on it.
        expect(row.menuId).toBeNull();
        expect(
          (await prisma.clientProject.findUniqueOrThrow({ where: { id: ids.project! } })).clientId,
        ).toBe(ids.other);
        await transfer(ids.owner!).expect(200);
        await unlinkAll();
      }
    });

    it('lets a deletion and a link race without a deadlock or a dangling link', async () => {
      for (let round = 0; round < 4; round += 1) {
        const menu = await newMenu(`del${round}`);
        const [linked, deleted] = await Promise.all([
          link(ids.project!, menu.id),
          request(server()).delete(`/v1/menus/${menu.id}`).set(auth.owner!).set(from()),
        ]);
        expect(deleted.status).toBe(204);
        expect([200, 404]).toContain(linked.status);
        expect((await site()).menuId).toBeNull();
        await unlinkAll();
      }
    });

    it('puts the menu back for the next tests', async () => {
      const back = await link(ids.project!, ids.menu!).expect(200);
      expect(back.body.menu.link.id).toBe(ids.menu);
    });
  });

  describe('the job does not depend on the status column', () => {
    /** A website of the owner with the menu extra on and a build due (not linked: not needed). */
    const dueSite = async (name: string, status: 'BUILDING' | 'LIVE', dueMinutesAgo: number) => {
      const project = await prisma.clientProject.create({
        data: { clientId: ids.owner!, name: `Job ${name}` },
      });
      const created = await prisma.managedSite.create({
        data: {
          projectId: project.id,
          slug: `job-${name}-${tag}`,
          preset: 'peluqueria',
          content: siteContent,
          menuEnabled: true,
          status,
          menuDirtyAt: new Date(Date.now() - dueMinutesAgo * MINUTE),
        },
      });
      return { projectId: project.id, id: created.id, slug: created.slug };
    };
    const get = (projectId: string) =>
      prisma.managedSite.findUniqueOrThrow({ where: { projectId } });

    it('builds a site left BUILDING by a crash, with a fresh or an old updatedAt', async () => {
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { menuDirtyAt: null },
      });
      const fresh = await dueSite('fresh', 'BUILDING', 5);
      // Something else (the domain check, a draft autosave) touched the row in between.
      await prisma.managedSite.update({
        where: { id: fresh.id },
        data: { domainCheckedAt: new Date() },
      });
      const old = await dueSite('old', 'BUILDING', 4);
      await prisma.$executeRaw`UPDATE managed_sites SET updated_at = now() - interval '2 hours' WHERE id = ${old.id}::uuid`;
      builds.length = 0;
      expect(await tickAt(new Date(Date.now() + 1_000))).toBe(2);
      for (const row of [fresh, old]) {
        const done = await get(row.projectId);
        expect(done.menuDirtyAt).toBeNull();
        expect(done.status).toBe('LIVE');
      }
      expect(builds.map((b) => b.slug).toSorted()).toEqual([fresh.slug, old.slug].toSorted());
    });

    it('lets three stuck sites and a healthy one all get built, in two ticks', async () => {
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { menuDirtyAt: null },
      });
      const stuck = [
        await dueSite('stuck1', 'BUILDING', 9),
        await dueSite('stuck2', 'BUILDING', 8),
        await dueSite('stuck3', 'BUILDING', 7),
      ];
      const healthy = await dueSite('healthy', 'LIVE', 6);
      builds.length = 0;
      expect(await tickAt(new Date(Date.now() + 1_000))).toBe(3);
      expect(await tickAt(new Date(Date.now() + 1_000))).toBe(1);
      for (const row of [...stuck, healthy]) {
        expect((await get(row.projectId)).menuDirtyAt).toBeNull();
      }
      expect(builds.some((b) => b.slug === healthy.slug)).toBe(true);
    });
  });

  describe('races with a save and with a claim', () => {
    const menuFor = (name: string) =>
      prisma.menu.create({
        data: {
          ownerId: ids.owner!,
          slug: `${name}-${tag}`,
          kind: 'MENU',
          termsVersion: MENU_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          businessName: name,
          language: 'ES',
          title: 'Carta',
          content: {
            categories: [{ key: 'cat00004', name: 'A', items: [{ key: 'it000004', name: 'B' }] }],
          },
        },
      });
    const save = (menuId: string, soldOut: boolean) =>
      request(server())
        .patch(`/v1/menus/${menuId}/items/it000004`)
        .set(auth.owner!)
        .set({ 'X-Forwarded-For': `10.6.${tag.charCodeAt(0)}.${++ip}` })
        .send({ soldOut });

    it('ends consistent when a transfer, a save and a claim come at once', async () => {
      for (let round = 0; round < 4; round += 1) {
        const menu = await menuFor(`tr${round}`);
        await link(ids.project!, menu.id).expect(200);
        const [moved, saved] = await Promise.all([
          request(server())
            .patch(`/v1/admin/projects/${ids.project}`)
            .set(auth.admin!)
            .send({ clientId: ids.other }),
          save(menu.id, round % 2 === 0),
          tickAt(new Date(Date.now() + 1_000)),
        ]);
        expect(moved.status).toBe(200);
        expect([200, 404]).toContain(saved.status);
        const row = await site();
        expect(row.menuId).toBeNull();
        await request(server())
          .patch(`/v1/admin/projects/${ids.project}`)
          .set(auth.admin!)
          .send({ clientId: ids.owner })
          .expect(200);
        // Nothing is left half done: a later tick settles whatever is due.
        await tickAt(new Date(Date.now() + 2_000));
        expect((await site()).menuDirtyAt).toBeNull();
      }
    });

    it('ends consistent when the menu is deleted while a save and a claim run', async () => {
      for (let round = 0; round < 4; round += 1) {
        const menu = await menuFor(`dl${round}`);
        await link(ids.project!, menu.id).expect(200);
        const [deleted, saved] = await Promise.all([
          request(server())
            .delete(`/v1/menus/${menu.id}`)
            .set(auth.owner!)
            .set({ 'X-Forwarded-For': `10.5.${tag.charCodeAt(0)}.${++ip}` }),
          save(menu.id, true),
          tickAt(new Date(Date.now() + 1_000)),
        ]);
        expect(deleted.status).toBe(204);
        expect([200, 404]).toContain(saved.status);
        expect((await site()).menuId).toBeNull();
        await tickAt(new Date(Date.now() + 2_000));
        const row = await site();
        expect(row.menuDirtyAt).toBeNull();
        expect(row.menuBuiltAt).toBeNull();
      }
    });

    it('lets the site be taken down while a save and a claim run', async () => {
      const builder = app.get(SiteBuilderClient);
      vi.spyOn(builder, 'remove').mockResolvedValue(undefined as never);
      vi.spyOn(builder, 'removeDraft').mockResolvedValue(undefined as never);
      for (let round = 0; round < 4; round += 1) {
        const menu = await menuFor(`rm${round}`);
        const project = await prisma.clientProject.create({
          data: { clientId: ids.owner!, name: `Quitar ${round}` },
        });
        await prisma.managedSite.create({
          data: {
            projectId: project.id,
            slug: `quitar${round}-${tag}`,
            preset: 'peluqueria',
            content: siteContent,
            menuEnabled: true,
            menuId: menu.id,
            menuLinkedAt: new Date(),
            menuDirtyAt: new Date(),
          },
        });
        const [removed, saved] = await Promise.all([
          request(server()).delete(`/v1/admin/projects/${project.id}/site`).set(auth.admin!),
          save(menu.id, true),
          tickAt(new Date(Date.now() + 1_000)),
        ]);
        expect(removed.status).toBe(204);
        expect(saved.status).toBe(200);
        expect(await prisma.managedSite.count({ where: { projectId: project.id } })).toBe(0);
        // The menu stays, unlinked, with its owner.
        const kept = await prisma.menu.findUniqueOrThrow({ where: { id: menu.id } });
        expect(kept.ownerId).toBe(ids.owner);
        expect(await prisma.managedSite.count({ where: { menuId: menu.id } })).toBe(0);
      }
    });

    it('puts the menu back for the next tests', async () => {
      const back = await link(ids.project!, ids.menu!).expect(200);
      expect(back.body.menu.link.id).toBe(ids.menu);
      await tickAt(new Date(Date.now() + 1_000));
    });
  });

  describe('transfer, deletion and unlinking', () => {
    it('unlinks on a transfer of the project to another client', async () => {
      await prisma.managedSite.update({
        where: { projectId: ids.project! },
        data: { menuDirtyAt: null },
      });
      await request(server())
        .patch(`/v1/admin/projects/${ids.project}`)
        .set(auth.admin!)
        .send({ clientId: ids.other })
        .expect(200);
      const row = await site();
      expect(row.menuId).toBeNull();
      expect(row.menuLinkedAt).toBeNull();
      expect(row.menuDirtyAt).not.toBeNull();
      expect(row.menuDirtyAt!.getTime()).toBeLessThan(Date.now() + 5_000);
      // The menu stays with its owner.
      expect((await prisma.menu.findUniqueOrThrow({ where: { id: ids.menu! } })).ownerId).toBe(
        ids.owner,
      );
      const logged = await activity('project.site_menu_unlinked', ids.project!);
      expect(logged.at(-1)!.details).toMatchObject({ reason: 'transfer', menuId: ids.menu });
      // The job rebuilds the website without /carta.
      builds.length = 0;
      expect(await tickAt(new Date(Date.now() + 1_000))).toBe(1);
      expect(builds.at(-1)!.content.menu).toBeUndefined();
      // The old owner cannot link it to the project any more (it is not theirs).
      await link(ids.project!, ids.menu!).expect(404);
      // Put it back for the next test.
      await request(server())
        .patch(`/v1/admin/projects/${ids.project}`)
        .set(auth.admin!)
        .send({ clientId: ids.owner })
        .expect(200);
    });

    it('unlinks when the menu is deleted, and the job rebuilds the site', async () => {
      await link(ids.project!, ids.menu!).expect(200);
      await request(server()).delete(menuPath()).set(auth.owner!).set(from()).expect(204);
      const row = await site();
      expect(row.menuId).toBeNull();
      expect(row.menuDirtyAt).not.toBeNull();
      const logged = await activity('project.site_menu_unlinked', ids.project!);
      expect(logged.at(-1)!.details).toMatchObject({ reason: 'menu_deleted' });
      builds.length = 0;
      expect(await tickAt(new Date(Date.now() + 1_000))).toBe(1);
      expect(builds.at(-1)!.content.menu).toBeUndefined();
      // Migrated sites never read their old `menu` again.
      expect((await site()).menuMigratedAt).not.toBeNull();
    });

    it('exports each menu with its linked website', async () => {
      const shown = await prisma.menu.create({
        data: {
          ownerId: ids.owner!,
          slug: `shown-${tag}`,
          kind: 'MENU',
          termsVersion: MENU_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          businessName: 'Shown',
          language: 'ES',
          title: 'Carta',
          content: {
            categories: [{ key: 'cat00006', name: 'A', items: [{ key: 'it000006', name: 'B' }] }],
          },
        },
      });
      await link(ids.second!, shown.id).expect(200);
      const exported = await request(server())
        .get('/v1/auth/me/export')
        .set(auth.owner!)
        .set(from())
        .expect(200);
      const menus = exported.body.menus as Array<{ slug: string; linkedSite: unknown }>;
      expect(menus.find((menu) => menu.slug === `shown-${tag}`)!.linkedSite).toEqual({
        projectId: ids.second,
      });
      expect(menus.find((menu) => menu.slug === `plain-${tag}`)!.linkedSite).toBeNull();
    });
  });
});
