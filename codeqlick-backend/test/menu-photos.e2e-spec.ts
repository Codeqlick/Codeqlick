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

// Architecture 4.20, 3a: who may upload a menu's photos, what a save accepts and who is served.
describe('Menu: photos per item (e2e)', () => {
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
  const from = () => ({ 'X-Forwarded-For': `10.11.${tag.charCodeAt(0)}.${++ip}` });
  const upload = (who: string | null, menuId: string, data: Buffer, name = 'photo.png') =>
    request(server())
      .post(`/v1/menus/${menuId}/photos`)
      .set(who ? auth[who]! : {})
      .set(from())
      .attach('file', data, name);
  const file = (menuId: string, name: string) =>
    request(server()).get(`/v1/menus/photos/${menuId}/${name}`).set(from());
  const content = (photo?: string) => ({
    categories: [
      {
        key: 'cat00001',
        name: 'A',
        items: [{ key: 'it000001', name: 'Croquetas', ...(photo ? { photo } : {}) }],
      },
    ],
  });
  const save = async (who: string, menuId: string, body: unknown) => {
    const { revision } = await prisma.menu.findUniqueOrThrow({ where: { id: menuId } });
    return request(server())
      .put(`/v1/menus/${menuId}/content`)
      .set(auth[who]!)
      .set(from())
      .send({ revision, content: body });
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    png = await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#d9177e' } })
      .png()
      .toBuffer();
    const make = (role: Role, name: string, extra: object = {}) =>
      prisma.user.create({
        data: {
          email: `e2e-mp-${name}-${tag}@codeqlick.test`,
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
          content: content(),
          termsVersion: MENU_TERMS_VERSION,
          termsAcceptedAt: new Date(),
        },
      });
    ids.menu = (await menu(owner.id, 'foto')).id;
    ids.theirs = (await menu(other.id, 'foto-otra')).id;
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

  it('needs a session, and answers 404 for a menu that is not mine', async () => {
    expect((await upload(null, ids.menu!, png)).status).toBe(401);
    await upload('other', ids.menu!, png).expect(404);
    await upload('owner', ids.theirs!, png).expect(404);
    await upload('owner', randomUUID(), png).expect(404);
    // Not linked to a website: the account's people and the team have no part in it.
    await upload('member', ids.menu!, png).expect(404);
    await upload('admin', ids.menu!, png).expect(404);
  });

  it('takes a PNG, JPEG or WebP by its bytes, up to 5 MB', async () => {
    const gif = await sharp(png).gif().toBuffer();
    await upload('owner', ids.menu!, gif).expect(400);
    await upload('owner', ids.menu!, Buffer.from('<svg/>'), 'a.png').expect(400);
    await upload('owner', ids.menu!, Buffer.alloc(5 * 1024 * 1024 + 1)).expect(413);
    await request(server()).post(`/v1/menus/${ids.menu}/photos`).set(auth.owner!).expect(400);

    const res = await upload('owner', ids.menu!, png, '../../evil.svg').expect(201);
    expect(res.body).toEqual({
      photo: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.webp$/),
    });
    ids.photo = res.body.photo;
    // Nothing of the menu changed.
    const row = await prisma.menu.findUniqueOrThrow({ where: { id: ids.menu! } });
    expect(row.revision).toBe(1);
  });

  it('serves it to anyone, 800 px WebP with a short cache; 404 for anything else', async () => {
    const res = await file(ids.menu!, ids.photo!).expect(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(await sharp(res.body as Buffer).metadata()).toMatchObject({
      format: 'webp',
      width: 800,
      height: 400,
    });
    await file(ids.theirs!, ids.photo!).expect(404);
    await file(ids.menu!, `${randomUUID()}.webp`).expect(404);
    await file(randomUUID(), ids.photo!).expect(404);
    await file(ids.menu!, `..%2F${ids.menu}%2F${ids.photo}`).expect(404);
    await file('..', ids.photo!).expect(404);
    await file(ids.menu!, 'x'.repeat(120)).expect(400);
  });

  it("saves only this menu's photos: another menu's name and paths are 422", async () => {
    const theirs = (await upload('other', ids.theirs!, png).expect(201)).body.photo as string;
    for (const photo of [theirs, `../${ids.theirs}/${theirs}`, `${randomUUID()}.webp`]) {
      const res = await save('owner', ids.menu!, content(photo));
      expect(res.status).toBe(422);
      expect(res.body.errors).toEqual([
        { path: 'content.categories.0.items.0.photo', message: 'Upload this photo again' },
      ]);
    }
    const ok = await save('owner', ids.menu!, content(ids.photo));
    expect(ok.status).toBe(200);
    expect(ok.body.photoLimit).toBe(20);
    expect(ok.body.content.categories[0].items[0].photo).toBe(ids.photo);

    const page = await request(server()).get(`/v1/menus/p/foto-${tag}`).set(from()).expect(200);
    expect(page.body.id).toBe(ids.menu);
    expect(page.body.content.categories[0].items[0].photo).toBe(ids.photo);

    const exported = await request(server())
      .get('/v1/auth/me/export')
      .set(auth.owner!)
      .set(from())
      .expect(200);
    expect(exported.body.menus[0].photoUrls).toEqual([
      expect.stringMatching(new RegExp(`/menu-photo/${ids.menu}/${ids.photo}$`)),
    ]);
    expect(exported.body.menus[0]).not.toHaveProperty('id');
  });

  it('lets the account people and admins upload once the menu is on a website', async () => {
    const project = await prisma.clientProject.create({
      data: { clientId: ids.owner!, name: 'Bar' },
    });
    await prisma.managedSite.create({
      data: {
        projectId: project.id,
        slug: `foto-${tag}`,
        preset: 'restaurante',
        content: { business: { name: 'Bar' } },
        menuId: ids.menu!,
      },
    });
    expect((await upload('member', ids.menu!, png)).status).toBe(201);
    await upload('admin', ids.menu!, png).expect(201);
    await upload('other', ids.menu!, png).expect(404);
  });

  it('keeps serving a paused menu, and stops for a suspended one', async () => {
    await prisma.menu.update({ where: { id: ids.menu! }, data: { enabled: false } });
    await file(ids.menu!, ids.photo!).expect(200);
    await prisma.menu.update({
      where: { id: ids.menu! },
      data: { enabled: true, suspendedAt: new Date(), suspendedReason: 'Spam page' },
    });
    const res = await file(ids.menu!, ids.photo!).expect(404);
    expect(res.headers['cache-control']).toBeUndefined();
    await prisma.menu.update({
      where: { id: ids.menu! },
      data: { suspendedAt: null, suspendedReason: null },
    });
  });

  it('deletes a replaced photo after the save, and the folder with the menu', async () => {
    const next = (await upload('owner', ids.menu!, png).expect(201)).body.photo as string;
    expect((await save('owner', ids.menu!, content(next))).status).toBe(200);
    await file(ids.menu!, ids.photo!).expect(404);
    await file(ids.menu!, next).expect(200);
    await request(server())
      .delete(`/v1/menus/${ids.menu}`)
      .set(auth.owner!)
      .set(from())
      .expect(204);
    await file(ids.menu!, next).expect(404);
  });
});
