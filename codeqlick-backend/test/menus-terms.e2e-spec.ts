import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { MENU_TERMS_VERSION } from '../src/modules/menus/menu-limits.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const accept = { acceptTerms: true, termsVersion: MENU_TERMS_VERSION };
const content = {
  categories: [{ key: 'cat00001', name: 'A', items: [{ key: 'it000001', name: 'Croquetas' }] }],
};

describe('Menu: terms acceptance (e2e, decision 149)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const auth: Record<string, { Authorization: string }> = {};
  const ids: Record<string, string> = {};
  let ip = 0;

  const sign = async (id: string, email: string, role: Role, acc?: string) => ({
    Authorization: `Bearer ${await app
      .get(JwtService)
      .signAsync({ sub: id, email, name: email, role, ...(acc ? { acc } : {}) })}`,
  });
  const server = () => app.getHttpServer();
  const from = () => ({ 'X-Forwarded-For': `10.9.${tag.charCodeAt(0)}.${++ip}` });
  const post = (who: string, payload: Record<string, unknown>) =>
    request(server()).post('/v1/menus').set(auth[who]!).set(from()).send(payload);
  const patch = (who: string, id: string, payload: Record<string, unknown>) =>
    request(server()).patch(`/v1/menus/${id}`).set(auth[who]!).set(from()).send(payload);
  const put = (who: string, id: string, payload: Record<string, unknown>) =>
    request(server()).put(`/v1/menus/${id}/content`).set(auth[who]!).set(from()).send(payload);
  const read = (who: string, id: string) =>
    request(server()).get(`/v1/menus/${id}`).set(auth[who]!).set(from());
  const row = (id: string) => prisma.menu.findUniqueOrThrow({ where: { id } });
  /** A menu as the migration of old menus leaves it: no terms. */
  const legacy = (ownerId: string, name: string, extra: object = {}) =>
    prisma.menu.create({
      data: {
        ownerId,
        slug: `${name}-${tag}`,
        businessName: 'Bar',
        language: 'ES',
        title: 'Carta',
        content,
        ...extra,
      },
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const make = (role: Role, name: string, extra: object = {}) =>
      prisma.user.create({
        data: {
          email: `e2e-mt-${name}-${tag}@codeqlick.test`,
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
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.clientProject.deleteMany({
        where: { client: { email: { contains: `-${tag}@codeqlick.test` } } },
      });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@codeqlick.test` } } });
    }
    await app?.close();
  });

  const create = (who: string, name: string, extra: Record<string, unknown> = {}) =>
    post(who, {
      slug: `${name}-${tag}`,
      kind: 'MENU',
      businessName: 'Bar',
      language: 'ES',
      ...extra,
    });

  it('creating needs the acceptance: 422 without it, 409 for an old version, nothing stored', async () => {
    const none = await create('other', 'sin').expect(422);
    expect(none.body.errors).toEqual([{ path: 'acceptTerms', message: expect.any(String) }]);
    const no = await create('other', 'sin', {
      acceptTerms: false,
      termsVersion: MENU_TERMS_VERSION,
    });
    expect(no.status).toBe(422);
    const unversioned = await create('other', 'sin', { acceptTerms: true }).expect(422);
    expect(unversioned.body.errors).toEqual([
      { path: 'termsVersion', message: expect.any(String) },
    ]);
    const old = await create('other', 'sin', {
      acceptTerms: true,
      termsVersion: '2020-01-01',
    }).expect(409);
    expect(old.body).toMatchObject({ status: 409, code: 'MENU_TERMS_CHANGED' });
    expect(await prisma.menu.count({ where: { ownerId: ids.other! } })).toBe(0);
  });

  it('creating stores the version and the date, and the view and list say so', async () => {
    const created = await create('other', 'nuevo', accept).expect(201);
    expect(created.body).toMatchObject({ termsVersion: MENU_TERMS_VERSION, termsAccepted: true });
    ids.created = created.body.id;
    const stored = await row(ids.created);
    expect(stored.termsVersion).toBe(MENU_TERMS_VERSION);
    expect(stored.termsAcceptedAt?.getTime()).toBeGreaterThan(Date.now() - 60_000);
    const list = await request(server()).get('/v1/menus').set(auth.other!).set(from()).expect(200);
    expect(list.body.termsVersion).toBe(MENU_TERMS_VERSION);
    // Saving needs nothing more.
    await patch('other', ids.created, { revision: 1, title: 'Otra' }).expect(200);
  });

  it('a menu without the current version: the owner is asked, nothing is written, the order of the checks holds', async () => {
    const menu = await legacy(ids.owner!, 'viejo');
    ids.legacy = menu.id;
    const required = await patch('owner', menu.id, { revision: 1, title: 'Nueva' }).expect(409);
    expect(required.body).toMatchObject({ status: 409, code: 'MENU_TERMS_REQUIRED' });
    const putRequired = await put('owner', menu.id, { revision: 1, content }).expect(409);
    expect(putRequired.body.code).toBe('MENU_TERMS_REQUIRED');
    const untouched = await row(menu.id);
    expect(untouched).toMatchObject({ revision: 1, title: 'Carta', termsVersion: null });

    // A stranger still gets 404 (nothing about terms), a stale revision wins, 422 comes first.
    await patch('other', menu.id, { revision: 1, title: 'x' }).expect(404);
    await put('other', menu.id, { revision: 1, content }).expect(404);
    const stale = await patch('owner', menu.id, { revision: 9, title: 'x' }).expect(409);
    expect(stale.body.code).toBe('STALE_REVISION');
    const invalid = await patch('owner', menu.id, { revision: 1, content: { categories: [] } });
    expect(invalid.status).toBe(422);
    const old = await patch('owner', menu.id, {
      revision: 1,
      title: 'Nueva',
      acceptTerms: true,
      termsVersion: '2020-01-01',
    }).expect(409);
    expect(old.body.code).toBe('MENU_TERMS_CHANGED');
    const nothing = await patch('owner', menu.id, {
      revision: 1,
      title: 'Nueva',
      acceptTerms: true,
    }).expect(422);
    expect(nothing.body.errors[0].path).toBe('termsVersion');
    expect(await row(menu.id)).toMatchObject({ revision: 1, termsVersion: null });

    const viewed = await read('owner', menu.id).expect(200);
    expect(viewed.body).toMatchObject({ termsVersion: MENU_TERMS_VERSION, termsAccepted: false });
  });

  it('a save that fails or loses the race writes no acceptance and no revision', async () => {
    const menu = await legacy(ids.owner!, 'falla');
    const untouched = async () =>
      expect(await row(menu.id)).toMatchObject({
        revision: 1,
        title: 'Carta',
        termsVersion: null,
        termsAcceptedAt: null,
      });
    // Stale revision: refused before anything, and not as a terms error.
    const stale = await patch('owner', menu.id, { revision: 7, title: 'x', ...accept }).expect(409);
    expect(stale.body.code).toBe('STALE_REVISION');
    await untouched();
    // Invalid text: 422 with its path.
    const invalid = await patch('owner', menu.id, {
      revision: 1,
      intro: 'Mira www.bar.com',
      ...accept,
    }).expect(422);
    expect(invalid.body.errors[0].path).toBe('intro');
    await untouched();
    // A taken link: refused after the terms were accepted in the request, before any write.
    const taken = await patch('owner', menu.id, {
      revision: 1,
      slug: `nuevo-${tag}`,
      ...accept,
    }).expect(409);
    expect(taken.body.detail).toBe('That link is taken');
    expect(taken.body.code).toBeUndefined();
    await untouched();
  });

  it('a failure inside the transaction, after the guarded update, rolls the acceptance back', async () => {
    const menu = await legacy(ids.owner!, 'revierte');
    const project = await prisma.clientProject.create({
      data: { clientId: ids.owner!, name: 'Bar 2' },
    });
    await prisma.managedSite.create({
      data: {
        projectId: project.id,
        slug: `revierte-${tag}`,
        preset: 'peluqueria',
        content: {},
        menuEnabled: true,
        menuId: menu.id,
      },
    });
    // Only the repository sees the link under the lock: the service has already accepted.
    const refused = await patch('owner', menu.id, {
      revision: 1,
      language: 'EN',
      ...accept,
    }).expect(422);
    expect(refused.body.errors).toEqual([{ path: 'language', message: expect.any(String) }]);
    expect(await row(menu.id)).toMatchObject({
      revision: 1,
      language: 'ES',
      termsVersion: null,
      termsAcceptedAt: null,
    });
    // The same save without the language change works and accepts.
    await patch('owner', menu.id, { revision: 1, title: 'Ok', ...accept }).expect(200);
    expect((await row(menu.id)).termsVersion).toBe(MENU_TERMS_VERSION);
  });

  it('a save of the owner with the acceptance stores it with the save, once', async () => {
    const menu = await legacy(ids.owner!, 'acepta');
    const saved = await patch('owner', menu.id, { revision: 1, title: 'Nueva', ...accept }).expect(
      200,
    );
    expect(saved.body).toMatchObject({
      revision: 2,
      title: 'Nueva',
      termsVersion: MENU_TERMS_VERSION,
      termsAccepted: true,
    });
    const first = await row(menu.id);
    expect(first.termsVersion).toBe(MENU_TERMS_VERSION);
    expect(first.termsAcceptedAt).not.toBeNull();
    // Now it is not asked, and sending the acceptance again keeps the date.
    await patch('owner', menu.id, { revision: 2, title: 'Otra' }).expect(200);
    await patch('owner', menu.id, { revision: 3, title: 'Otra más', ...accept }).expect(200);
    expect((await row(menu.id)).termsAcceptedAt).toEqual(first.termsAcceptedAt);
  });

  it('PUT content follows the same rule', async () => {
    const menu = await legacy(ids.owner!, 'contenido');
    const required = await put('owner', menu.id, { revision: 1, content }).expect(409);
    expect(required.body.code).toBe('MENU_TERMS_REQUIRED');
    const saved = await put('owner', menu.id, { revision: 1, content, ...accept }).expect(200);
    expect(saved.body).toMatchObject({ revision: 2, termsAccepted: true });
    await put('owner', menu.id, { revision: 2, content }).expect(200);
  });

  it('two saves with the acceptance at once: one wins, the other is a stale revision', async () => {
    const menu = await legacy(ids.owner!, 'carrera');
    const results = await Promise.all([
      patch('owner', menu.id, { revision: 1, title: 'A', ...accept }),
      patch('owner', menu.id, { revision: 1, title: 'B', ...accept }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const stored = await row(menu.id);
    expect(stored).toMatchObject({ revision: 2, termsVersion: MENU_TERMS_VERSION });
  });

  it('pausing alone never asks, resuming or anything else does', async () => {
    const menu = await legacy(ids.owner!, 'pausa');
    const paused = await patch('owner', menu.id, { revision: 1, enabled: false }).expect(200);
    expect(paused.body).toMatchObject({ enabled: false, termsAccepted: false, revision: 2 });
    expect((await row(menu.id)).termsVersion).toBeNull();
    const resume = await patch('owner', menu.id, { revision: 2, enabled: true }).expect(409);
    expect(resume.body.code).toBe('MENU_TERMS_REQUIRED');
    const mixed = await patch('owner', menu.id, { revision: 2, enabled: false, title: 'x' }).expect(
      409,
    );
    expect(mixed.body.code).toBe('MENU_TERMS_REQUIRED');
  });

  it('the quick changes never ask', async () => {
    const menu = await legacy(ids.owner!, 'rapido');
    const result = await request(server())
      .patch(`/v1/menus/${menu.id}/items/it000001`)
      .set(auth.owner!)
      .set(from())
      .send({ soldOut: true })
      .expect(200);
    expect(result.body.revision).toBe(2);
    expect((await row(menu.id)).termsVersion).toBeNull();
  });

  it('a person of the account and an admin edit a linked menu without being asked, and cannot accept', async () => {
    const menu = await legacy(ids.owner!, 'enlazado');
    const project = await prisma.clientProject.create({
      data: { clientId: ids.owner!, name: 'Bar' },
    });
    await prisma.managedSite.create({
      data: {
        projectId: project.id,
        slug: `enlazado-${tag}`,
        preset: 'peluqueria',
        content: {},
        menuEnabled: true,
        menuId: menu.id,
      },
    });
    const byMember = await patch('member', menu.id, { revision: 1, title: 'M' }).expect(200);
    expect(byMember.body).toMatchObject({ owned: false, termsAccepted: false });
    const byAdmin = await put('admin', menu.id, { revision: 2, content, ...accept }).expect(200);
    expect(byAdmin.body).toMatchObject({ revision: 3, termsAccepted: false });
    await patch('member', menu.id, { revision: 3, title: 'N', ...accept }).expect(200);
    expect(await row(menu.id)).toMatchObject({ termsVersion: null, termsAcceptedAt: null });
    // The owner, in turn, is asked.
    const owner = await patch('owner', menu.id, { revision: 4, title: 'O' }).expect(409);
    expect(owner.body.code).toBe('MENU_TERMS_REQUIRED');
  });

  it('an old version on a menu that had accepted it asks again', async () => {
    const menu = await legacy(ids.owner!, 'antigua', {
      termsVersion: '2020-01-01',
      termsAcceptedAt: new Date('2020-01-01T00:00:00Z'),
    });
    const required = await patch('owner', menu.id, { revision: 1, title: 'x' }).expect(409);
    expect(required.body.code).toBe('MENU_TERMS_REQUIRED');
    await patch('owner', menu.id, { revision: 1, title: 'x', ...accept }).expect(200);
    expect((await row(menu.id)).termsVersion).toBe(MENU_TERMS_VERSION);
  });

  it('the account export carries the terms of each menu', async () => {
    const exported = await request(server())
      .get('/v1/auth/me/export')
      .set(auth.other!)
      .set(from())
      .expect(200);
    expect(exported.body.menus[0]).toMatchObject({
      termsVersion: MENU_TERMS_VERSION,
      termsAcceptedAt: expect.any(String),
    });
    const old = await request(server())
      .get('/v1/auth/me/export')
      .set(auth.owner!)
      .set(from())
      .expect(200);
    expect(old.body.menus.some((m: { termsVersion: unknown }) => m.termsVersion === null)).toBe(
      true,
    );
  });
});
