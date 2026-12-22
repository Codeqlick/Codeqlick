import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { MENU_TERMS_VERSION } from '../src/modules/menus/menu-limits.js';
import { AdminOverviewService } from '../src/modules/stats/admin-overview.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const password = 'menu-plan-password-1';

interface Account {
  id: string;
  auth: { Authorization: string };
}

// Architecture 4.20, 3e, with Stripe off (no keys): the plan's routes, the reserved link, the
// limits and badge of a paid owner, and account deletion.
describe("Menu's paid plan with Stripe off (e2e)", () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let passwordHash: string;
  let admin: Account;
  let ip = 0;

  const server = () => app.getHttpServer();
  const from = () => ({ 'X-Forwarded-For': `10.13.${tag.charCodeAt(0)}.${++ip}` });

  async function account(
    label: string,
    role: Role = Role.CLIENT,
    memberOfId?: string,
  ): Promise<Account> {
    const email = `e2e-mplan-${label}-${tag}@codeqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: `Plan ${label}`,
        role,
        passwordHash,
        locale: 'ES',
        memberOfId,
        registeredAt: new Date(),
      },
    });
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email, name: user.name, role });
    return { id: user.id, auth: { Authorization: `Bearer ${token}` } };
  }

  const subscribe = (userId: string, status: string) =>
    prisma.menuSubscription.upsert({
      where: { userId },
      create: { userId, stripeCustomerId: `cus_${userId}`, status, amountCents: 500 },
      update: { status },
    });
  const get = (who: Account | null, path: string) =>
    request(server())
      .get(`/v1${path}`)
      .set(who?.auth ?? {})
      .set(from());
  const post = (who: Account | null, path: string, body: object) =>
    request(server())
      .post(`/v1${path}`)
      .set(who?.auth ?? {})
      .set(from())
      .send(body);
  const create = (who: Account, slug: string) =>
    post(who, '/menus', {
      slug,
      kind: 'MENU',
      businessName: 'Bar Pepe',
      language: 'ES',
      acceptTerms: true,
      termsVersion: MENU_TERMS_VERSION,
    });
  const deleteMe = (who: Account) =>
    request(server()).delete('/v1/auth/me').set(who.auth).set(from()).send({ password });
  const exists = async (id: string) => (await prisma.user.count({ where: { id } })) === 1;
  const overview = async () => {
    app.get(AdminOverviewService).clearCache();
    return (await get(admin, '/admin/overview').expect(200)).body.revenue;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    admin = await account('admin', Role.ADMIN);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@codeqlick.test` } } });
    }
    await app?.close();
  });

  it('asks to sign in and answers as off', async () => {
    await get(null, '/menus/plan').expect(401);
    await post(null, '/menus/plan/checkout', { locale: 'es' }).expect(401);
    await post(null, '/menus/plan/portal', { locale: 'es' }).expect(401);

    // The landing's offer is public, and says the plan can't be bought.
    const offer = await get(null, '/menus/plan/offer').expect(200);
    expect(Object.keys(offer.body)).toEqual(['available', 'price', 'limits']);
    expect(offer.body).toMatchObject({ available: false, price: null });

    const owner = await account('off');
    const view = await get(owner, '/menus/plan').expect(200);
    expect(view.body).toEqual({
      available: false,
      plan: 'FREE',
      price: null,
      subscription: null,
      canManage: false,
      limits: {
        FREE: { menus: 1, categories: 20, itemsPerCategory: 60, photos: 20, showBadge: true },
        PAID: { menus: 5, categories: 20, itemsPerCategory: 60, photos: 60, showBadge: false },
      },
    });
    await post(owner, '/menus/plan/checkout', { locale: 'es' }).expect(503);
    await post(owner, '/menus/plan/portal', { locale: 'en' }).expect(503);
    await post(owner, '/menus/plan/checkout', { locale: 'fr' }).expect(400);
    await post(owner, '/menus/plan/portal', { locale: 'es', extra: 1 }).expect(400);
  });

  it('keeps the link `plan` for the app', async () => {
    const owner = await account('reserved');
    const refused = await create(owner, 'plan').expect(422);
    expect(refused.body.errors.map((e: { path: string }) => e.path)).toContain('slug');
    const check = await get(owner, '/menus/slug-check?slug=plan').expect(200);
    expect(check.body).toEqual({ available: false, reason: 'reserved' });
    const menu = await create(owner, `reserved-${tag}`).expect(201);
    await request(server())
      .patch(`/v1/menus/${menu.body.id}`)
      .set(owner.auth)
      .set(from())
      .send({ revision: 1, slug: 'plan' })
      .expect(422);
  });

  it("gives a paid owner its limits and no badge, and takes nothing offline when it's lost", async () => {
    const owner = await account('paid');
    const before = await overview();
    await subscribe(owner.id, 'active');

    expect((await get(owner, '/menus').expect(200)).body).toMatchObject({
      plan: 'PAID',
      limits: { menus: 5, photos: 60, showBadge: false },
    });
    const first = await create(owner, `paid-1-${tag}`).expect(201);
    expect(first.body).toMatchObject({ showBadge: false, photoLimit: 60 });
    for (const n of [2, 3, 4, 5]) await create(owner, `paid-${n}-${tag}`).expect(201);
    expect((await create(owner, `paid-6-${tag}`).expect(409)).body.code).toBe('MENU_LIMIT');
    const badge = async (n: number) =>
      (await get(null, `/menus/p/paid-${n}-${tag}`).expect(200)).body.showBadge;
    expect(await badge(1)).toBe(false);

    const listed = await get(admin, `/admin/menus?q=paid-1-${tag}`).expect(200);
    expect(listed.body.items[0].owner).toMatchObject({
      plan: 'PAID',
      subscriptionStatus: 'active',
    });
    const after = await overview();
    expect(after.menu.active - before.menu.active).toBe(1);
    expect(after.menu.mrrCents - before.menu.mrrCents).toBe(500);
    expect(after.mrrCents - before.mrrCents).toBe(500);

    const exported = await get(owner, '/auth/me/export').expect(200);
    expect(exported.body.menuPlan).toEqual({
      status: 'active',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      amountCents: 500,
      since: null,
    });

    await subscribe(owner.id, 'unpaid');
    expect((await get(owner, '/menus').expect(200)).body).toMatchObject({
      plan: 'FREE',
      limits: { menus: 1, showBadge: true },
    });
    expect((await get(owner, '/menus').expect(200)).body.items).toHaveLength(5);
    for (const n of [1, 5]) expect(await badge(n)).toBe(true);
    await request(server())
      .patch(`/v1/menus/${first.body.id}`)
      .set(owner.auth)
      .set(from())
      .send({ revision: 1, intro: 'Seguimos abiertos' })
      .expect(200);
  });

  it('deletes an account without a subscription, and exports no plan', async () => {
    const owner = await account('leaving');
    expect((await get(owner, '/auth/me/export').expect(200)).body.menuPlan).toBeNull();
    await deleteMe(owner).expect(204);
    expect(await exists(owner.id)).toBe(false);
  });

  it("deletes nothing while a plan can't be cancelled", async () => {
    const owner = await account('stuck');
    await subscribe(owner.id, 'active');
    const refused = await deleteMe(owner).expect(503);
    expect(refused.body.detail).toBe("We couldn't cancel your paid plan. Try again later");
    await request(server())
      .delete(`/v1/admin/users/${owner.id}`)
      .set(admin.auth)
      .set(from())
      .expect(503);
    expect(await exists(owner.id)).toBe(true);

    // A company's account takes its people, so their plans count too.
    const company = await account('company');
    const person = await account('person', Role.CLIENT, company.id);
    await subscribe(person.id, 'past_due');
    await deleteMe(company).expect(503);
    await request(server())
      .delete(`/v1/admin/users/${company.id}`)
      .set(admin.auth)
      .set(from())
      .expect(503);
    expect(await exists(person.id)).toBe(true);

    await subscribe(person.id, 'canceled');
    await deleteMe(company).expect(204);
    expect(await exists(person.id)).toBe(false);
    expect(await prisma.menuSubscription.count({ where: { userId: person.id } })).toBe(0);
  });
});
