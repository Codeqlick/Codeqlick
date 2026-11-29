import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import { ManagedSitesRepository } from '../src/modules/managed-sites/managed-sites.repository.js';
import { MenuMigrationService } from '../src/modules/managed-sites/menu-migration.service.js';
import { SiteBuilderClient } from '../src/modules/managed-sites/site-builder.client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// Architecture 4.20, part 2b: the one-off move of a site's old `menu` into a Menu of its client.
const tag = randomUUID().slice(0, 8);

const base = {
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
};

const oldMenu = {
  title: 'Carta',
  intro: 'Todo casero',
  categories: [
    {
      name: 'Entrantes',
      items: [
        { name: 'Croquetas', price: '12', allergens: ['milk', 'gluten'] },
        { name: 'Ensalada', description: 'De la huerta', price: 'desde 6' },
      ],
    },
    { name: 'Postres', items: [{ name: 'Flan' }] },
  ],
  note: 'IVA incluido',
};

const oldEnglish = {
  menu: {
    title: 'Menu',
    categories: [
      {
        name: 'Starters',
        items: [{ name: 'Croquettes' }, { name: 'Salad', description: 'Fresh', price: 'from 6' }],
      },
      { name: 'Desserts', items: [{ name: 'Custard' }, { name: 'Beyond the list' }] },
    ],
    note: 'VAT included',
  },
};

describe('Moving the old website menu into the Menu app (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migration: MenuMigrationService;
  const builds: Array<{ slug: string; content: Record<string, any> }> = [];
  const sent: MailMessage[] = [];
  const ids: Record<string, string> = {};
  let admin: { Authorization: string };
  let n = 0;

  const server = () => app.getHttpServer();
  const migrate = (project: string) =>
    request(server())
      .post(`/v1/admin/projects/${project}/site/menu/migrate`)
      .set(admin)
      .set({ 'X-Forwarded-For': `10.8.${tag.charCodeAt(0)}.${++n}` });

  /** A client, its project and a site with the given content (the extra on by default). */
  const makeSite = async (name: string, content: object, extra: object = {}) => {
    const client = await prisma.user.create({
      data: {
        email: `e2e-mm-${name}-${tag}@codeqlick.test`,
        name,
        role: Role.CLIENT,
        passwordHash: 'x',
      },
    });
    const project = await prisma.clientProject.create({
      data: { clientId: client.id, name: `Proyecto ${name}` },
    });
    await prisma.managedSite.create({
      data: {
        projectId: project.id,
        slug: `${name}-${tag}`,
        preset: 'peluqueria',
        content,
        menuEnabled: true,
        ...extra,
      },
    });
    return { clientId: client.id, projectId: project.id, slug: `${name}-${tag}` };
  };
  const siteOf = (projectId: string) =>
    prisma.managedSite.findUniqueOrThrow({ where: { projectId } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    migration = app.get(MenuMigrationService);
    vi.spyOn(app.get(SiteBuilderClient), 'build').mockImplementation((input) => {
      builds.push(input as never);
      return Promise.resolve({ ok: true, release: 'r', ms: 1 });
    });
    vi.spyOn(app.get(MailService), 'send').mockImplementation((message: MailMessage) => {
      sent.push(message);
      return Promise.resolve();
    });
    const user = await prisma.user.create({
      data: {
        email: `e2e-mm-admin-${tag}@codeqlick.test`,
        name: 'Admin',
        role: Role.ADMIN,
        passwordHash: 'x',
      },
    });
    ids.admin = user.id;
    admin = {
      Authorization: `Bearer ${await app.get(JwtService).signAsync({ sub: user.id, email: user.email, name: user.name, role: Role.ADMIN })}`,
    };
  });

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.user.findMany({
        where: { email: { contains: `-${tag}@codeqlick.test` } },
        select: { id: true },
      });
      await prisma.clientProject.deleteMany({
        where: { clientId: { in: users.map((user) => user.id) } },
      });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@codeqlick.test` } } });
    }
    await app?.close();
  });

  it('moves the menu and its English texts, links it and builds from it, keeping the old JSON', async () => {
    const pepe = await makeSite('pepe', { ...base, menu: oldMenu, english: true, en: oldEnglish });
    // The account already has a menu: the migration goes above the free limit.
    await prisma.menu.create({
      data: {
        ownerId: pepe.clientId,
        slug: `already-${tag}`,
        kind: 'MENU',
        businessName: 'Already',
        language: 'ES',
        title: 'Carta',
        content: {
          categories: [{ key: 'cat00001', name: 'A', items: [{ key: 'it000001', name: 'B' }] }],
        },
      },
    });
    builds.length = 0;
    const res = await migrate(pepe.projectId).expect(200);
    expect(res.body).toMatchObject({ result: 'MIGRATED', issues: [] });
    const menu = await prisma.menu.findUniqueOrThrow({ where: { id: res.body.menuId } });
    expect(menu).toMatchObject({
      ownerId: pepe.clientId,
      slug: pepe.slug,
      kind: 'MENU',
      businessName: 'Bar Pepe',
      language: 'ES',
      currency: 'EUR',
      title: 'Carta',
      intro: 'Todo casero',
      note: 'IVA incluido',
      address: '',
      openingNote: '',
      enabled: true,
      indexable: true,
    });
    const content = menu.content as {
      en: Record<string, string>;
      categories: Array<{
        key: string;
        name: string;
        en?: { name: string };
        items: Array<Record<string, any>>;
      }>;
    };
    expect(content.en).toEqual({ title: 'Menu', note: 'VAT included' });
    expect(content.categories.map((category) => category.en?.name)).toEqual([
      'Starters',
      'Desserts',
    ]);
    expect(content.categories[0]!.items[0]).toMatchObject({
      name: 'Croquetas',
      price: '12',
      allergens: ['gluten', 'milk'],
      en: { name: 'Croquettes' },
    });
    expect(content.categories[0]!.items[1]!.en).toEqual({
      name: 'Salad',
      description: 'Fresh',
      price: 'from 6',
    });
    // The twin beyond the Spanish list is ignored; keys are generated and unique.
    expect(content.categories[1]!.items).toHaveLength(1);
    expect(content.categories[1]!.items[0]!.en).toEqual({ name: 'Custard' });
    const keys = content.categories.flatMap((c) => [c.key, ...c.items.map((i) => i.key as string)]);
    expect(new Set(keys).size).toBe(keys.length);

    const site = await siteOf(pepe.projectId);
    expect(site).toMatchObject({ menuId: menu.id });
    expect(site.menuMigratedAt).not.toBeNull();
    expect(site.menuLinkedAt).not.toBeNull();
    expect(site.menuBuiltAt).not.toBeNull();
    expect(site.menuDirtyAt).toBeNull();
    // The old JSON stays untouched (a rollback of the release restores the old behaviour).
    expect((site.content as { menu: unknown }).menu).toEqual(oldMenu);

    const sent1 = builds.at(-1)!.content;
    expect(sent1.menu).toMatchObject({ managed: true, kind: 'MENU', title: 'Carta' });
    expect(sent1.menu.categories[0].items[0].price).toMatch(/^12\s€$/);
    expect(sent1.en.menu.categories[0].name).toBe('Starters');
    expect(sent1.en.menu.note).toBe('VAT included');
    // The app's page and the website carry the same menu.
    const logged = await prisma.activityLog.findMany({
      where: { action: 'project.site_menu_migrated', targetId: pepe.projectId },
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ actorId: null, actorName: 'Menu migration' });
    expect(logged[0]!.details).toMatchObject({ menuId: menu.id, slug: pepe.slug });

    // Idempotent: nothing more is created, built or logged.
    builds.length = 0;
    const again = await migrate(pepe.projectId).expect(200);
    expect(again.body).toEqual({ result: 'SKIPPED', issues: [] });
    expect(await prisma.menu.count({ where: { ownerId: pepe.clientId } })).toBe(2);
    expect(builds).toHaveLength(0);

    // Unlinking never brings the old menu back.
    await request(server())
      .put(`/v1/admin/projects/${pepe.projectId}/site/menu-link`)
      .set(admin)
      .send({ menuId: null })
      .expect(200);
    expect(builds.at(-1)!.content.menu).toBeUndefined();
    expect((await migrate(pepe.projectId).expect(200)).body.result).toBe('SKIPPED');
  });

  it('takes another slug when the site slug is taken, with -carta and a counter', async () => {
    const one = await makeSite('slug1', { ...base, menu: oldMenu });
    const two = await makeSite('slug2', { ...base, menu: oldMenu });
    // A menu already has the first site's slug, and another the first alternative.
    const squatter = await prisma.user.findFirstOrThrow({ where: { id: two.clientId } });
    await prisma.menu.create({
      data: {
        ownerId: squatter.id,
        slug: one.slug,
        kind: 'MENU',
        businessName: 'X',
        language: 'ES',
        title: 'Carta',
        content: {
          categories: [{ key: 'cat00002', name: 'A', items: [{ key: 'it000002', name: 'B' }] }],
        },
      },
    });
    await prisma.menu.create({
      data: {
        ownerId: squatter.id,
        slug: `${one.slug}-carta`,
        kind: 'MENU',
        businessName: 'Y',
        language: 'ES',
        title: 'Carta',
        content: {
          categories: [{ key: 'cat00003', name: 'A', items: [{ key: 'it000003', name: 'B' }] }],
        },
      },
    });
    const res = await migrate(one.projectId).expect(200);
    const menu = await prisma.menu.findUniqueOrThrow({ where: { id: res.body.menuId } });
    expect(menu.slug).toBe(`${one.slug}-carta-2`);
  });

  it('turns control characters into spaces and says so, changing nothing else', async () => {
    const text = await makeSite('ctrl', {
      ...base,
      menu: {
        title: 'Carta',
        categories: [{ name: 'Platos', items: [{ name: 'Arroz\ncon\tpollo', price: '10' }] }],
      },
    });
    const res = await migrate(text.projectId).expect(200);
    expect(res.body.result).toBe('MIGRATED');
    const menu = await prisma.menu.findUniqueOrThrow({ where: { id: res.body.menuId } });
    const content = menu.content as { categories: Array<{ items: Array<{ name: string }> }> };
    expect(content.categories[0]!.items[0]!.name).toBe('Arroz con pollo');
    const site = await siteOf(text.projectId);
    expect(site.menuMigrationNote).toContain('menu.categories.0.items.0.name');
    const logged = await prisma.activityLog.findFirstOrThrow({
      where: { action: 'project.site_menu_migrated', targetId: text.projectId },
    });
    expect(logged.details).toMatchObject({ normalized: true });
  });

  it('migrates nothing when the app refuses the text, and keeps the old menu online', async () => {
    const long = await makeSite('long', {
      ...base,
      menu: {
        title: 'Carta',
        intro: 'Mira www.bar.example',
        categories: [
          {
            name: 'Platos',
            items: [
              { name: 'N'.repeat(100), description: 'D'.repeat(250) },
              { name: 'Sopa', price: 'P'.repeat(25) },
            ],
          },
        ],
      },
    });
    builds.length = 0;
    const res = await migrate(long.projectId).expect(200);
    expect(res.body.result).toBe('NEEDS_ATTENTION');
    const paths = (res.body.issues as Array<{ path: string }>).map((issue) => issue.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'menu.intro',
        'menu.categories.0.items.0.name',
        'menu.categories.0.items.0.description',
        'menu.categories.0.items.1.price',
      ]),
    );
    const site = await siteOf(long.projectId);
    expect(site.menuId).toBeNull();
    expect(site.menuMigratedAt).toBeNull();
    expect(site.menuMigrationNote).toContain('menu.intro:');
    expect(await prisma.menu.count({ where: { ownerId: long.clientId } })).toBe(0);
    // The site still builds its old menu, and the admin view says so.
    expect(builds).toHaveLength(0);
    const view = await request(server())
      .get(`/v1/admin/projects/${long.projectId}/site`)
      .set(admin)
      .expect(200);
    expect(view.body.menu).toMatchObject({
      legacy: true,
      published: true,
      link: null,
      migration: { migratedAt: null },
    });
    expect(view.body.menu.migration.note).toContain('menu.intro');
    await request(server())
      .post(`/v1/admin/projects/${long.projectId}/site/build`)
      .set(admin)
      .expect(200);
    expect(builds.at(-1)!.content.menu.title).toBe('Carta');
    expect(builds.at(-1)!.content.menu.managed).toBeUndefined();
    // Fixed by the team, it moves on the next try.
    await prisma.managedSite.update({
      where: { projectId: long.projectId },
      data: {
        content: {
          ...base,
          menu: { title: 'Carta', categories: [{ name: 'Platos', items: [{ name: 'Sopa' }] }] },
        },
      },
    });
    const fixed = await migrate(long.projectId).expect(200);
    expect(fixed.body.result).toBe('MIGRATED');
    expect((await siteOf(long.projectId)).menuMigrationNote).toBeNull();
  });

  it('migrates nothing while an unpublished draft has another menu', async () => {
    const draft = await makeSite(
      'draft',
      { ...base, menu: oldMenu },
      {
        draftContent: { ...base, menu: { ...oldMenu, title: 'Carta nueva' } },
        draftKey: `k-${tag}-0123456789abcdef`,
      },
    );
    const res = await migrate(draft.projectId).expect(200);
    expect(res.body.result).toBe('NEEDS_ATTENTION');
    expect(res.body.issues[0].message).toContain('publish or discard the draft');
    // The same draft menu does not stop it.
    await prisma.managedSite.update({
      where: { projectId: draft.projectId },
      data: {
        draftContent: { ...base, menu: oldMenu, hero: { ...base.hero, title: 'Otro título' } },
      },
    });
    expect((await migrate(draft.projectId).expect(200)).body.result).toBe('MIGRATED');
  });

  it('skips a site whose extra is off and a project without a managed site', async () => {
    const off = await makeSite('off', { ...base, menu: oldMenu }, { menuEnabled: false });
    expect((await migrate(off.projectId).expect(200)).body).toEqual({
      result: 'SKIPPED',
      issues: [],
    });
    expect(await prisma.menu.count({ where: { ownerId: off.clientId } })).toBe(0);
    expect((await siteOf(off.projectId)).menuMigratedAt).toBeNull();
    const noSite = await prisma.clientProject.create({
      data: { clientId: off.clientId, name: 'Sin web' },
    });
    await migrate(noSite.id).expect(404);
  });

  it('the job moves every site once, emails the team once about the ones that need attention', async () => {
    const good = await makeSite('jobok', { ...base, menu: oldMenu });
    const bad = await makeSite('jobbad', {
      ...base,
      menu: {
        title: 'Carta',
        intro: 'https://x.example',
        categories: [{ name: 'A', items: [{ name: 'B' }] }],
      },
    });
    // Only the sites of this test, whatever else the database holds.
    const repository = app.get(ManagedSitesRepository);
    const all = repository.unmigratedSites.bind(repository);
    vi.spyOn(repository, 'unmigratedSites').mockImplementation(async () =>
      (await all()).filter((site) => site.slug.endsWith(`-${tag}`)),
    );
    sent.length = 0;
    const first = await migration.run();
    // The good site and the unmigrated one left by the slug test.
    expect(first).toEqual({ migrated: 2, attention: 1 });
    expect((await siteOf(good.projectId)).menuId).not.toBeNull();
    expect((await siteOf(bad.projectId)).menuId).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain(`Proyecto jobbad`);
    expect(sent[0]!.text).toContain('menu.intro');
    expect(sent[0]!.html).toBeTruthy();
    const issues = await prisma.activityLog.count({
      where: { action: 'project.site_menu_migration_issues', targetId: bad.projectId },
    });
    expect(issues).toBeGreaterThanOrEqual(1);
    // A second run moves nothing new for the good site.
    const menus = await prisma.menu.count({ where: { ownerId: good.clientId } });
    await migration.run();
    expect(await prisma.menu.count({ where: { ownerId: good.clientId } })).toBe(menus);
  });

  it('writes the menu, the link and the due build in one transaction', async () => {
    const repository = app.get(ManagedSitesRepository);
    const crash = await makeSite('crash', { ...base, menu: oldMenu });
    const slug = `rolled-${tag}`;
    // The site does not exist: the link fails after the menu was created, and all of it rolls back.
    await expect(
      repository.migrateMenu(
        randomUUID(),
        {
          ownerId: crash.clientId,
          slug,
          kind: 'MENU',
          businessName: 'X',
          language: 'ES',
          currency: 'EUR',
          title: 'Carta',
          intro: '',
          note: '',
          content: { categories: [] },
        },
        new Date(),
        new Date(),
        null,
      ),
    ).rejects.toThrow(/Record|not found|No record/i);
    expect(await prisma.menu.findUnique({ where: { slug } })).toBeNull();
    // Nothing was left half done: the site can still be migrated.
    expect((await migrate(crash.projectId).expect(200)).body.result).toBe('MIGRATED');
  });
});
