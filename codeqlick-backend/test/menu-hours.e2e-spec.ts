import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { MENU_TERMS_VERSION } from '../src/modules/menus/menu-limits.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const closed = { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
const hours = {
  ...closed,
  fri: [
    { start: '13:00', end: '16:00' },
    { start: '20:00', end: '02:00' },
  ],
};

// Architecture 4.20, 3c: the QR as a PNG and what a save accepts as opening hours.
describe('Menu: opening hours and the PNG of the QR (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const auth: Record<string, { Authorization: string }> = {};
  let menuId = '';
  let ip = 0;

  const sign = async (id: string, email: string, role: Role) => ({
    Authorization: `Bearer ${await app
      .get(JwtService)
      .signAsync({ sub: id, email, name: email, role })}`,
  });
  const server = () => app.getHttpServer();
  const from = () => ({ 'X-Forwarded-For': `10.13.${tag.charCodeAt(0)}.${++ip}` });
  const qr = (who: string | null, id: string) =>
    request(server())
      .get(`/v1/menus/${id}/qr.png`)
      .set(who ? auth[who]! : {})
      .set(from());
  const stored = () => prisma.menu.findUniqueOrThrow({ where: { id: menuId } });
  const patch = async (who: string, body: object) => {
    const { revision } = await stored();
    return request(server())
      .patch(`/v1/menus/${menuId}`)
      .set(auth[who]!)
      .set(from())
      .send({ revision, ...body });
  };
  const page = () => request(server()).get(`/v1/menus/p/horas-${tag}`).set(from()).expect(200);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const make = (name: string) =>
      prisma.user.create({
        data: {
          email: `e2e-mh-${name}-${tag}@codeqlick.test`,
          name,
          role: Role.CLIENT,
          passwordHash: 'x',
        },
      });
    const owner = await make('owner');
    const other = await make('other');
    auth.owner = await sign(owner.id, owner.email, Role.CLIENT);
    auth.other = await sign(other.id, other.email, Role.CLIENT);
    menuId = (
      await prisma.menu.create({
        data: {
          ownerId: owner.id,
          slug: `horas-${tag}`,
          businessName: 'Bar',
          language: 'ES',
          title: 'Carta',
          content: { categories: [] },
          termsVersion: MENU_TERMS_VERSION,
          termsAcceptedAt: new Date(),
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@codeqlick.test` } } });
    }
    await app?.close();
  });

  it('draws the QR as a PNG for whoever may edit the menu, and 404 for anyone else', async () => {
    expect((await qr(null, menuId)).status).toBe(401);
    await qr('other', menuId).expect(404);
    await qr('owner', randomUUID()).expect(404);
    const res = await qr('owner', menuId).expect(200);
    expect(res.headers['content-type']).toBe('image/png');
    const meta = await sharp(res.body as Buffer).metadata();
    expect(meta.format).toBe('png');
    expect(meta.height).toBe(meta.width);
    expect([2047, 2048]).toContain(meta.width);
  });

  it('refuses bad hours with 422 on the day and a wrong shape with 400', async () => {
    const cases: Array<[unknown, string]> = [
      [[{ start: '13:00', end: '24:00' }], 'Write times as HH:MM, from 00:00 to 23:59'],
      [[{ start: '13:00', end: '13:00' }], 'A time range cannot start and end at the same time'],
      [
        [
          { start: '20:00', end: '02:00' },
          { start: '23:00', end: '23:30' },
        ],
        'The time ranges of a day overlap',
      ],
      [
        [
          { start: '09:00', end: '10:00' },
          { start: '11:00', end: '12:00' },
          { start: '13:00', end: '14:00' },
        ],
        'At most 2 time ranges a day',
      ],
    ];
    for (const [tue, message] of cases) {
      const res = await patch('owner', { openingHours: { ...closed, tue } });
      expect(res.status).toBe(422);
      expect(res.body.errors).toEqual([{ path: 'openingHours.tue', message }]);
    }
    const { sun: _sun, ...six } = closed;
    for (const openingHours of [six, { ...closed, holiday: [] }, 'always', []]) {
      expect((await patch('owner', { openingHours })).status).toBe(400);
    }
    const row = await stored();
    expect([row.revision, row.openingHours]).toEqual([1, null]);
  });

  it('takes them on PATCH only: create and content refuse them with 400', async () => {
    await request(server())
      .post('/v1/menus')
      .set(auth.other!)
      .set(from())
      .send({
        slug: `horas-nuevo-${tag}`,
        kind: 'MENU',
        businessName: 'Bar',
        language: 'ES',
        acceptTerms: true,
        termsVersion: MENU_TERMS_VERSION,
        openingHours: hours,
      })
      .expect(400);
    await request(server())
      .put(`/v1/menus/${menuId}/content`)
      .set(auth.owner!)
      .set(from())
      .send({ revision: 1, content: { categories: [] }, openingHours: hours })
      .expect(400);
    expect((await patch('other', { openingHours: hours })).status).toBe(404);
  });

  it('saves them, keeps them through other saves and shows them', async () => {
    const saved = await patch('owner', { openingHours: hours });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ openingHours: hours, revision: 2 });
    await request(server())
      .put(`/v1/menus/${menuId}/content`)
      .set(auth.owner!)
      .set(from())
      .send({ revision: 2, content: { categories: [{ name: 'Tapas', items: [] }] } })
      .expect(200);
    expect((await patch('owner', { openingNote: 'Cerramos en agosto' })).status).toBe(200);
    expect((await page()).body.openingHours).toEqual(hours);
    const exported = await request(server())
      .get('/v1/auth/me/export')
      .set(auth.owner!)
      .set(from())
      .expect(200);
    expect(exported.body.menus[0].openingHours).toEqual(hours);
  });

  it('removes them with null or with seven closed days', async () => {
    for (const openingHours of [null, closed]) {
      expect((await patch('owner', { openingHours: hours })).status).toBe(200);
      const removed = await patch('owner', { openingHours });
      expect(removed.body.openingHours).toBeNull();
      expect((await page()).body.openingHours).toBeNull();
      // SQL NULL, not a JSON null.
      const [row] = await prisma.$queryRaw<Array<{ empty: boolean }>>`
        SELECT opening_hours IS NULL AS empty FROM menus WHERE id = ${menuId}::uuid`;
      expect(row!.empty).toBe(true);
    }
  });
});
