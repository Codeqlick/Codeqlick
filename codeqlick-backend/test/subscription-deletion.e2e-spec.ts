import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { CLOUD_TERMS_VERSION } from '../src/modules/cloud/cloud-plans.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import { SiteBuilderClient } from '../src/modules/managed-sites/site-builder.client.js';
import { StripeClient } from '../src/modules/managed-sites/stripe.client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

vi.hoisted(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_e2e';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_e2e_deletion';
});

const tag = randomUUID().slice(0, 8);
const password = 'deleting-what-is-paid-3';
const mail = (who: string) => `e2e-del-${who}-${tag}@codeqlick.test`;

// Decision 165, with Stripe's client faked and the real database: what a deletion takes away
// stops being charged first, and nothing is deleted when Stripe can't cancel.
describe('deleting what a subscription pays for (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let ip = 0;
  let stripeDown = false;
  /** Each customer's live subscription, and every cancellation as `subscription comment`. */
  const live = new Map<string, string>();
  const cancelled: string[] = [];
  const sent: MailMessage[] = [];
  /** Who was written to about a plan ended by the team, and with what subject. */
  const told = () =>
    sent.filter((m) => /plan/i.test(m.subject)).map((m) => `${m.to}: ${m.subject}`);
  const expired: string[] = [];
  const users: Record<string, string> = {};

  const server = () => app.getHttpServer();
  const from = () => ({ 'X-Forwarded-For': `10.19.${tag.charCodeAt(0)}.${++ip}` });
  const login = async (who: string) => {
    const response = await request(server())
      .post('/v1/auth/login')
      .set(from())
      .send({ email: mail(who), password })
      .expect(200);
    return { Authorization: `Bearer ${response.body.accessToken as string}` };
  };
  const customer = (name: string) => `cus_${name}_${tag}`;
  const sub = (name: string) => `sub_${name}_${tag}`;
  const paid = (name: string) => {
    live.set(customer(name), sub(name));
    return customer(name);
  };
  const team = async (name: string, members: Array<[string, 'OWNER' | 'ADMIN']>) => {
    const created = await prisma.cloudTeam.create({
      data: {
        slug: `d${name}-${tag}`,
        name,
        plan: 'PRO',
        stripeCustomerId: paid(name),
        stripeSubscriptionId: sub(name),
        subscriptionStatus: 'active',
        subscriptionAmountCents: 900,
        members: {
          create: members.map(([who, role]) => ({
            userId: users[who]!,
            role,
            termsVersion: CLOUD_TERMS_VERSION,
            termsAcceptedAt: new Date(),
          })),
        },
      },
    });
    return created.id;
  };
  const teamRow = (id: string) => prisma.cloudTeam.findUnique({ where: { id } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      bufferLogs: true,
      rawBody: true,
    });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const stripe = app.get(StripeClient);
    vi.spyOn(stripe, 'openCheckouts').mockImplementation((id) =>
      stripeDown
        ? Promise.reject(new Error('Stripe is down'))
        : Promise.resolve(live.has(id) ? [`cs_${id}`] : []),
    );
    vi.spyOn(stripe, 'expireCheckout').mockImplementation((id) => {
      expired.push(id);
      return Promise.resolve();
    });
    vi.spyOn(stripe, 'subscriptions').mockImplementation((id) => {
      const found = live.get(id);
      return Promise.resolve(found ? [{ id: found, status: 'active' }] : []);
    });
    vi.spyOn(stripe, 'cancelSubscription').mockImplementation((id, comment) => {
      cancelled.push(`${id} ${comment}`);
      for (const [key, value] of live) if (value === id) live.delete(key);
      return Promise.resolve();
    });
    vi.spyOn(app.get(MailService), 'send').mockImplementation((message) => {
      sent.push(message);
      return Promise.resolve();
    });
    vi.spyOn(stripe, 'unused').mockResolvedValue({ amountCents: 1150, currency: 'eur' });
    const builder = app.get(SiteBuilderClient);
    vi.spyOn(builder, 'remove').mockResolvedValue(undefined);
    vi.spyOn(builder, 'removeDraft').mockResolvedValue(undefined);
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const person = async (who: string, role: Role = Role.CLIENT, memberOfId?: string) => {
      const user = await prisma.user.create({
        data: {
          email: mail(who),
          name: who,
          role,
          passwordHash,
          memberOfId: memberOfId ?? null,
          registeredAt: new Date(),
        },
      });
      users[who] = user.id;
    };
    await person('admin', Role.ADMIN);
    await person('solo');
    await person('company');
    await person('colleague', Role.CLIENT, users.company);
    await person('partner');
    await person('leaving');
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.cloudTeam.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
      await prisma.clientProject.deleteMany({ where: { name: { endsWith: tag } } });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@` } } });
    }
    await app?.close();
  });

  it("cancels a team's PRO before deleting it", async () => {
    const id = await team('solo', [['solo', 'OWNER']]);
    const auth = await login('solo');
    const remove = () =>
      request(server()).delete(`/v1/cloud/teams/dsolo-${tag}`).set(auth).set(from());

    stripeDown = true;
    await remove().expect(503);
    expect(await teamRow(id)).toMatchObject({ plan: 'PRO', subscriptionStatus: 'active' });
    expect(cancelled).toEqual([]);

    stripeDown = false;
    await remove().expect(204);
    expect(await teamRow(id)).toBeNull();
    expect(cancelled).toEqual([`${sub('solo')} codeqlick:team-deleted`]);
    expect(told()).toEqual([]);
    expect(expired).toContain(`cs_${customer('solo')}`);
  });

  it("cancels a project's maintenance plan before deleting it", async () => {
    cancelled.length = 0;
    const project = await prisma.clientProject.create({
      data: {
        clientId: users.partner!,
        name: `Bar ${tag}`,
        maintenanceStatus: 'ACTIVE',
        maintenanceSubscriptionStatus: 'active',
        maintenanceSubscriptionId: sub('bar'),
        maintenanceCustomerId: paid('bar'),
      },
    });
    const auth = await login('admin');
    const remove = () =>
      request(server()).delete(`/v1/admin/projects/${project.id}`).set(auth).set(from());

    stripeDown = true;
    await remove().expect(503);
    expect(await prisma.clientProject.count({ where: { id: project.id } })).toBe(1);

    stripeDown = false;
    await remove().expect(204);
    expect(await prisma.clientProject.count({ where: { id: project.id } })).toBe(0);
    expect(cancelled).toEqual([`${sub('bar')} codeqlick:project-deleted`]);
    await vi.waitFor(() => expect(told()).toHaveLength(2));
    expect(told()).toEqual([
      expect.stringMatching(/: Refund €11\.50: the maintenance plan of Bar /),
      expect.stringContaining(`${mail('partner')}: `),
    ]);
  });

  it('cancels the plan when only the website is deleted, and keeps the project', async () => {
    cancelled.length = 0;
    sent.length = 0;
    const project = await prisma.clientProject.create({
      data: {
        clientId: users.partner!,
        name: `Web ${tag}`,
        maintenanceStatus: 'ACTIVE',
        maintenanceSubscriptionStatus: 'active',
        maintenanceSubscriptionId: sub('web'),
        maintenanceCustomerId: paid('web'),
        site: { create: { slug: `web-${tag}`, preset: 'peluqueria', content: {} } },
      },
    });
    const auth = await login('admin');
    const remove = () =>
      request(server()).delete(`/v1/admin/projects/${project.id}/site`).set(auth).set(from());
    const sites = () => prisma.managedSite.count({ where: { projectId: project.id } });

    stripeDown = true;
    await remove().expect(503);
    expect(await sites()).toBe(1);
    expect(
      await prisma.clientProject.findUniqueOrThrow({ where: { id: project.id } }),
    ).toMatchObject({ maintenanceStatus: 'ACTIVE' });

    stripeDown = false;
    await remove().expect(204);
    expect(await sites()).toBe(0);
    expect(cancelled).toEqual([`${sub('web')} codeqlick:site-deleted`]);
    await vi.waitFor(() => expect(told()).toHaveLength(2));
    expect(
      await prisma.clientProject.findUniqueOrThrow({ where: { id: project.id } }),
    ).toMatchObject({ maintenanceStatus: 'CANCELED', maintenanceSubscriptionStatus: 'canceled' });
  });

  it('an admin deleting an account cancels the teams left without an owner', async () => {
    cancelled.length = 0;
    const own = await team('own', [['company', 'OWNER']]);
    const theirs = await team('theirs', [['colleague', 'OWNER']]);
    const orphaned = await team('orphan', [
      ['company', 'OWNER'],
      ['colleague', 'OWNER'],
      ['partner', 'ADMIN'],
    ]);
    const shared = await team('shared', [
      ['company', 'OWNER'],
      ['partner', 'OWNER'],
    ]);
    const auth = await login('admin');
    const remove = () =>
      request(server()).delete(`/v1/admin/users/${users.company}`).set(auth).set(from());

    stripeDown = true;
    await remove().expect(503);
    expect(await prisma.user.count({ where: { id: users.company! } })).toBe(1);

    stripeDown = false;
    await remove().expect(204);
    expect(cancelled.toSorted()).toEqual(
      ['orphan', 'own', 'theirs'].map((name) => `${sub(name)} codeqlick:account-deleted`),
    );
    for (const id of [own, theirs, orphaned]) {
      expect(await teamRow(id)).toMatchObject({
        plan: 'FREE',
        subscriptionStatus: 'canceled',
        subscriptionAmountCents: null,
      });
    }
    expect(await teamRow(shared)).toMatchObject({ plan: 'PRO', subscriptionStatus: 'active' });
  });

  it('deleting your own account cancels your team’s PRO and keeps it until Stripe can', async () => {
    cancelled.length = 0;
    const id = await team('leaving', [['leaving', 'OWNER']]);
    const auth = await login('leaving');
    const remove = () =>
      request(server()).delete('/v1/auth/me').set(auth).set(from()).send({ password });

    stripeDown = true;
    await remove().expect(503);
    expect(await teamRow(id)).toMatchObject({ plan: 'PRO' });
    expect(await prisma.user.count({ where: { id: users.leaving! } })).toBe(1);

    stripeDown = false;
    await remove().expect(204);
    expect(await teamRow(id)).toBeNull();
    expect(cancelled).toEqual([`${sub('leaving')} codeqlick:account-deleted`]);
  });
});
