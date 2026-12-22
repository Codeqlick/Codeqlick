import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { MENU_TERMS_VERSION } from '../src/modules/menus/menu-limits.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);

// Architecture 4.20, 3b: who may upload a menu's logo and what a save accepts.
describe('Menu: logo and accent colour (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const auth: Record<string, { Authorization: string }> = {};
  const ids: Record<string, string> = {};
  let png: Buffer;
  let ip = 0;

  const sign = async (id: string, email: string, role: Role, acc?: string) => ({
    Authorization: `Bearer ${await app
      .get(JwtService)
      .signAsync({ sub: id, email, name: email, role, ...(acc ? { acc } : {}) })}`,
  });
  const server = () => app.getHttpServer();
  const from = () => ({ 'X-Forwarded-For': `10.12.${tag.charCodeAt(0)}.${++ip}` });
  const upload = (who: string | null, menuId: string, data: Buffer, name = 'logo.png') =>
    request(server())
      .post(`/v1/menus/${menuId}/logo`)
      .set(who ? auth[who]! : {})
      .set(from())
      .attach('file', data, name);
  const file = (menuId: string, name: string) =>
    request(server()).get(`/v1/menus/photos/${menuId}/${name}`).set(from());
  const patch = async (who: string, menuId: string, body: object) => {
    const { revision } = await prisma.menu.findUniqueOrThrow({ where: { id: menuId } });
    return request(server())
      .patch(`/v1/menus/${menuId}`)
      .set(auth[who]!)
      .set(from())
      .send({ revision, ...body });
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    png = await sharp({
      create: { width: 1200, height: 600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const make = (role: Role, name: string, extra: object = {}) =>
      prisma.user.create({
        data: {
          email: `e2e-ma-${name}-${tag}@codeqlick.test`,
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
    Object.assign(ids, { owner: owner.id });
    auth.admin = await sign(admin.id, admin.email, Role.ADMIN);
    auth.owner = await sign(owner.id, owner.email, Role.CLIENT);
    auth.member = await sign(member.id, member.email, Role.CLIENT, owner.id);
    auth.other = await sign(other.id, other.email, Role.CLIENT);
    const menu = (ownerId: string, name: string) =>
      prisma.menu.create({
        data: {
          ownerId,
          slug: `${name}-${tag}`,
          businessName: 'Bar',
          language: 'ES',
          title: 'Carta',
          content: { categories: [] },
          termsVersion: MENU_TERMS_VERSION,
          termsAcceptedAt: new Date(),
        },
      });
    ids.menu = (await menu(owner.id, 'logo')).id;
    ids.theirs = (await menu(other.id, 'logo-otra')).id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.clientProject.deleteMany({
        where: { client: { email: { contains: `-${tag}@codeqlick.test` } } },
      });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@codeqlick.test` } } });
    }
    const root = join(app.get(AppConfigService).uploadsDir, 'menus');
    for (const id of [ids.menu, ids.theirs]) {
      if (id) await rm(join(root, id), { recursive: true, force: true });
    }
    await app?.close();
  });

  it('uploads for whoever may edit the menu, and 404 for anyone else', async () => {
    expect((await upload(null, ids.menu!, png)).status).toBe(401);
    await upload('other', ids.menu!, png).expect(404);
    await upload('owner', ids.theirs!, png).expect(404);
    await upload('owner', randomUUID(), png).expect(404);
    await upload('member', ids.menu!, png).expect(404);
    await upload('admin', ids.menu!, png).expect(404);
  });

  it('takes a PNG, JPEG or WebP by its bytes, up to 5 MB, and stores 400 px WebP', async () => {
    await upload('owner', ids.menu!, Buffer.from('<svg/>'), 'a.png').expect(400);
    await upload('owner', ids.menu!, await sharp(png).gif().toBuffer()).expect(400);
    await upload('owner', ids.menu!, Buffer.alloc(5 * 1024 * 1024 + 1)).expect(413);
    await request(server()).post(`/v1/menus/${ids.menu}/logo`).set(auth.owner!).expect(400);

    const res = await upload('owner', ids.menu!, png).expect(201);
    expect(res.body).toEqual({ logo: expect.stringMatching(/^[0-9a-f-]{36}\.webp$/) });
    ids.logo = res.body.logo;
    const served = await file(ids.menu!, ids.logo!).expect(200);
    expect(served.headers['content-type']).toBe('image/webp');
    expect(await sharp(served.body as Buffer).metadata()).toMatchObject({
      format: 'webp',
      width: 400,
      height: 200,
      hasAlpha: true,
    });
    const row = await prisma.menu.findUniqueOrThrow({ where: { id: ids.menu! } });
    expect([row.revision, row.logo]).toEqual([1, null]);
  });

  it("refuses another menu's file, a path and a colour that can't be read, with 422", async () => {
    const theirs = (await upload('other', ids.theirs!, png).expect(201)).body.logo as string;
    for (const logo of [theirs, `../${ids.theirs}/${theirs}`, `${randomUUID()}.webp`]) {
      const res = await patch('owner', ids.menu!, { logo });
      expect(res.status).toBe(422);
      expect(res.body.errors).toEqual([{ path: 'logo', message: 'Upload this logo again' }]);
    }
    for (const accentColor of ['#777777', 'red', '#fff', '#000000;', 'url(https://x.test/a)']) {
      const res = await patch('owner', ids.menu!, { accentColor });
      expect([accentColor, res.status]).toEqual([accentColor, 422]);
      expect(res.body.errors.map((e: { path: string }) => e.path)).toEqual(['accentColor']);
    }
    expect((await patch('owner', ids.menu!, { accentColor: 7 })).status).toBe(400);
    const row = await prisma.menu.findUniqueOrThrow({ where: { id: ids.menu! } });
    expect([row.revision, row.logo, row.accentColor]).toEqual([1, null, null]);
  });

  it('takes them on PATCH only: create and content refuse them with 400', async () => {
    const fields = { logo: ids.logo, accentColor: '#000000' };
    for (const [field, value] of Object.entries(fields)) {
      await request(server())
        .post('/v1/menus')
        .set(auth.other!)
        .set(from())
        .send({
          slug: `nuevo-${tag}`,
          kind: 'MENU',
          businessName: 'Bar',
          language: 'ES',
          acceptTerms: true,
          termsVersion: MENU_TERMS_VERSION,
          [field]: value,
        })
        .expect(400);
      await request(server())
        .put(`/v1/menus/${ids.menu}/content`)
        .set(auth.owner!)
        .set(from())
        .send({ revision: 1, content: { categories: [] }, [field]: value })
        .expect(400);
    }
    expect((await patch('other', ids.menu!, { accentColor: '#000000' })).status).toBe(404);
  });

  it('saves them, and shows them to the owner, the public and the export', async () => {
    const saved = await patch('owner', ids.menu!, { logo: ids.logo, accentColor: '#D9177E' });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ logo: ids.logo, accentColor: '#d9177e', revision: 2 });

    const page = await request(server()).get(`/v1/menus/p/logo-${tag}`).set(from()).expect(200);
    expect(page.body).toMatchObject({ id: ids.menu, logo: ids.logo, accentColor: '#d9177e' });

    const exported = await request(server())
      .get('/v1/auth/me/export')
      .set(auth.owner!)
      .set(from())
      .expect(200);
    expect(exported.body.menus[0].accentColor).toBe('#d9177e');
    expect(exported.body.menus[0].logoUrl).toMatch(
      new RegExp(`/menu-photo/${ids.menu}/${ids.logo}$`),
    );
    expect(exported.body.menus[0]).not.toHaveProperty('logo');
  });

  it('lets the account people and admins set them once the menu is on a website', async () => {
    const project = await prisma.clientProject.create({
      data: { clientId: ids.owner!, name: 'Bar' },
    });
    await prisma.managedSite.create({
      data: {
        projectId: project.id,
        slug: `logo-${tag}`,
        preset: 'restaurante',
        content: { business: { name: 'Bar' } },
        menuId: ids.menu!,
      },
    });
    const logo = (await upload('member', ids.menu!, png).expect(201)).body.logo as string;
    expect((await patch('member', ids.menu!, { logo })).status).toBe(200);
    await file(ids.menu!, ids.logo!).expect(404);
    expect((await patch('admin', ids.menu!, { accentColor: '#000000' })).status).toBe(200);
    await upload('other', ids.menu!, png).expect(404);
    ids.logo = logo;
  });

  it('hides the logo of a suspended menu, and removes it with null', async () => {
    await prisma.menu.update({
      where: { id: ids.menu! },
      data: { suspendedAt: new Date(), suspendedReason: 'Spam page' },
    });
    await file(ids.menu!, ids.logo!).expect(404);
    // Suspended menus still save.
    expect((await patch('owner', ids.menu!, { accentColor: null })).status).toBe(200);
    await prisma.menu.update({
      where: { id: ids.menu! },
      data: { suspendedAt: null, suspendedReason: null },
    });
    await file(ids.menu!, ids.logo!).expect(200);
    const removed = await patch('owner', ids.menu!, { logo: null });
    expect(removed.body).toMatchObject({ logo: null, accentColor: null });
    await file(ids.menu!, ids.logo!).expect(404);
  });
});
