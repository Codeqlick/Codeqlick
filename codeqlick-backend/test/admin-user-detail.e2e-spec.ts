import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// Its own file, so its own app: login is limited to 5 per minute and per IP.
const tag = randomUUID().slice(0, 8);
const password = 'detail-password-1';
const DAY_MS = 86_400_000;

// What must never reach the answer.
const SECRET_IP = '203.0.113.77';
const SECRET_AGENT = `SecretBrowser/${tag} (Hidden OS)`;
const SECRET_HASH = `hash-${tag}-aaaaaaaaaaaaaaaa`;
const SECRET_STRIPE = `cus_secret${tag}`;
const SECRET_MENU_TEXT = `Secret dish ${tag}`;

describe('A user’s detail in the admin panel (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let adminAuth: { Authorization: string };
  let clientAuth: { Authorization: string };
  let adminId: string;
  let personId: string;
  let outsiderId: string;
  let emptyId: string;
  let passwordHash: string;
  const emails = {
    admin: `e2e-ud-admin-${tag}@codeqlick.test`,
    person: `e2e-ud-person-${tag}@codeqlick.test`,
    outsider: `e2e-ud-outsider-${tag}@codeqlick.test`,
    empty: `e2e-ud-empty-${tag}@codeqlick.test`,
  };
  const teamSlugs = [`ud-a-${tag}`, `ud-b-${tag}`, `ud-c-${tag}`];

  const login = async (email: string) => {
    const response = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ email, password })
      .expect(200);
    return { Authorization: `Bearer ${response.body.accessToken as string}` };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    passwordHash = await argon2.hash(password, { type: argon2.argon2id });

    const admin = await prisma.user.create({
      data: { email: emails.admin, name: 'Detail Admin', role: Role.ADMIN, passwordHash },
    });
    adminId = admin.id;
    const person = await prisma.user.create({
      data: {
        email: emails.person,
        name: 'Detail Person',
        passwordHash,
        signupApp: 'cloud',
        totpSecret: `secret-${tag}`,
        totpEnabledAt: new Date(),
      },
    });
    personId = person.id;
    const outsider = await prisma.user.create({
      data: { email: emails.outsider, name: 'Detail Outsider', passwordHash },
    });
    outsiderId = outsider.id;
    emptyId = (
      await prisma.user.create({ data: { email: emails.empty, name: 'Nothing Yet', passwordHash } })
    ).id;

    // Two teams for the person (owner of one with 25 projects, member of the other) and one of
    // somebody else's.
    const terms = { termsVersion: '1', termsAcceptedAt: new Date() };
    const teamA = await prisma.cloudTeam.create({
      data: {
        slug: teamSlugs[0]!,
        name: 'Team A',
        plan: 'PRO',
        stripeCustomerId: SECRET_STRIPE,
        stripeSubscriptionId: `sub_secret${tag}`,
        subscriptionStatus: 'active',
        currentPeriodEnd: new Date(Date.now() + 20 * DAY_MS),
        cancelAtPeriodEnd: true,
        subscriptionAmountCents: 1900,
        members: { create: [{ userId: personId, role: 'OWNER', ...terms }] },
      },
    });
    const teamB = await prisma.cloudTeam.create({
      data: {
        slug: teamSlugs[1]!,
        name: 'Team B',
        members: {
          create: [
            { userId: personId, role: 'MEMBER', ...terms, createdAt: new Date(Date.now() + 1000) },
            { userId: outsiderId, role: 'OWNER', ...terms },
          ],
        },
      },
    });
    const teamC = await prisma.cloudTeam.create({
      data: {
        slug: teamSlugs[2]!,
        name: 'Team C',
        members: { create: [{ userId: outsiderId, role: 'OWNER', ...terms }] },
      },
    });
    await prisma.cloudProject.createMany({
      data: Array.from({ length: 25 }, (_, i) => ({
        teamId: teamA.id,
        slug: `ud-p${String(i).padStart(2, '0')}-${tag}`,
        name: `Project ${i}`,
        createdAt: new Date(Date.now() - (100 - i) * 1000),
      })),
    });
    await prisma.cloudProject.create({
      data: {
        teamId: teamA.id,
        slug: `ud-gone-${tag}`,
        name: 'Deleted project',
        deletedAt: new Date(),
      },
    });
    const suspended = await prisma.cloudProject.create({
      data: {
        teamId: teamB.id,
        slug: `ud-susp-${tag}`,
        name: 'Suspended project',
        suspendedAt: new Date(),
        suspendedReason: 'abuse',
      },
    });
    await prisma.cloudProject.create({
      data: { teamId: teamC.id, slug: `ud-other-${tag}`, name: 'Somebody else’s project' },
    });
    const deployment = await prisma.cloudDeployment.create({
      data: {
        projectId: suspended.id,
        shortId: tag.slice(0, 8),
        target: 'PRODUCTION',
        sizeBytes: 5_000_000_000n,
        fileCount: 3,
      },
    });
    await prisma.cloudProject.update({
      where: { id: suspended.id },
      data: { productionDeploymentId: deployment.id },
    });

    // Client work.
    const clientProject = await prisma.clientProject.create({
      data: {
        clientId: personId,
        name: 'Shop',
        phase: 'DEVELOPMENT',
        progress: 40,
        productionUrl: 'https://shop.example.com',
        maintenanceStatus: 'ACTIVE',
        maintenanceCustomerId: `cus_maint${tag}`,
      },
    });
    await prisma.proposal.create({
      data: {
        clientId: personId,
        projectId: clientProject.id,
        title: 'Redesign',
        summary: 'Secret scope',
        status: 'SENT',
        items: {
          create: [
            { position: 0, description: 'Design', quantity: 2, unitPrice: 50_000 },
            { position: 1, description: 'Build', quantity: 1, unitPrice: 25_000 },
          ],
        },
      },
    });
    await prisma.supportTicket.create({
      data: { clientId: personId, type: 'BUG', title: 'It broke', status: 'OPEN' },
    });
    const day = (offset: number) => new Date(Date.now() + offset * DAY_MS);
    await prisma.proposal.createMany({
      data: [
        { title: 'Late', status: 'SENT' as const, validUntil: day(-5) },
        { title: 'In date', status: 'SENT' as const, validUntil: day(5) },
        { title: 'Accepted late', status: 'ACCEPTED' as const, validUntil: day(-5) },
        { title: 'Draft late', status: 'DRAFT' as const, validUntil: day(-5) },
      ].map((p) => ({ ...p, clientId: personId, summary: 'x' })),
    });
    await prisma.proposal.create({
      data: { clientId: outsiderId, title: 'Not theirs', summary: 'x' },
    });

    // Menu, meetings and booking pages.
    await prisma.menuSubscription.create({
      data: {
        userId: personId,
        stripeCustomerId: `cus_menu${tag}`,
        status: 'active',
        currentPeriodEnd: new Date(Date.now() + 10 * DAY_MS),
        amountCents: 900,
      },
    });
    for (const [i, suspendedAt] of [null, new Date()].entries()) {
      await prisma.menu.create({
        data: {
          ownerId: personId,
          slug: `ud-menu-${i}-${tag}`,
          businessName: `Bar ${i}`,
          language: 'ES',
          title: 'Carta',
          content: { categories: [{ name: SECRET_MENU_TEXT, items: [] }] },
          suspendedAt,
        },
      });
    }
    await prisma.meetingRoom.create({
      data: {
        ownerId: personId,
        code: `ud${tag.slice(0, 6)}`,
        title: 'Room',
        lastUsedAt: new Date(),
      },
    });
    await prisma.bookingPage.create({
      data: {
        ownerId: personId,
        slug: `ud-page-${tag}`,
        title: 'Consultas',
        durationMinutes: 30,
        timeZone: 'Europe/Madrid',
        weekly: {},
        minNoticeHours: 1,
        horizonDays: 30,
      },
    });

    // Sessions: two open, one revoked, one expired, one rotated away (revoked + replaced).
    const session = (over: Record<string, unknown>) => ({
      userId: personId,
      tokenHash: `${SECRET_HASH}-${randomUUID()}`,
      familyId: randomUUID(),
      expiresAt: new Date(Date.now() + 5 * DAY_MS),
      ip: SECRET_IP,
      userAgent: SECRET_AGENT,
      ...over,
    });
    const newest = new Date(Date.now() - 60_000);
    const family = randomUUID();
    await prisma.session.createMany({
      data: [
        session({ createdAt: new Date(Date.now() - 3 * DAY_MS) }),
        session({ familyId: family, createdAt: newest }),
        session({ revokedAt: new Date() }),
        session({ expiresAt: new Date(Date.now() - DAY_MS) }),
        session({
          familyId: family,
          revokedAt: new Date(),
          createdAt: new Date(Date.now() - DAY_MS),
        }),
      ],
    });

    // Activity: made by the person, about the person, and about somebody else.
    await prisma.activityLog.createMany({
      data: [
        {
          actorId: personId,
          actorName: 'Detail Person',
          action: 'cloud.suspended',
          targetType: 'cloud',
          details: { ip: SECRET_IP },
        },
        {
          actorId: adminId,
          actorName: 'Detail Admin',
          action: 'user.updated',
          targetType: 'user',
          targetId: personId,
          targetLabel: emails.person,
        },
        {
          actorId: adminId,
          actorName: 'Detail Admin',
          action: 'user.updated',
          targetType: 'user',
          targetId: outsiderId,
          targetLabel: emails.outsider,
        },
        // The Menu plan's change has no actor and stores the person's id; so do the account's own.
        {
          actorId: null,
          actorName: 'Stripe',
          action: 'menu.plan_changed',
          targetType: 'menu',
          targetId: personId,
        },
        {
          actorName: 'Someone',
          action: 'account.password_changed',
          targetType: 'account',
          targetId: personId,
        },
        // A menu entry about a menu (not the plan) doesn't count, nor does another kind of target
        // that happens to carry the same id.
        {
          actorId: adminId,
          actorName: 'Detail Admin',
          action: 'menu.suspend',
          targetType: 'menu',
          targetId: personId,
        },
        {
          actorId: adminId,
          actorName: 'Detail Admin',
          action: 'lead.updated',
          targetType: 'lead',
          targetId: personId,
        },
      ],
    });

    adminAuth = await login(emails.admin);
    clientAuth = await login(emails.outsider);
  });

  afterAll(async () => {
    if (prisma) {
      const users = { email: { contains: `-${tag}@` } };
      await prisma.activityLog.deleteMany({
        where: { OR: [{ actorId: { in: [adminId, personId] } }, { targetId: personId }] },
      });
      await prisma.cloudTeam.deleteMany({ where: { slug: { in: teamSlugs } } });
      await prisma.clientProject.deleteMany({ where: { client: users } });
      await prisma.user.deleteMany({ where: users });
    }
    await app?.close();
  });

  const detail = (id: string, auth = adminAuth) =>
    request(app.getHttpServer()).get(`/v1/admin/users/${id}/detail`).set(auth);

  it('is for administrators only, and refuses what is not an id or a person', async () => {
    const anonymous = await request(app.getHttpServer()).get(`/v1/admin/users/${personId}/detail`);
    expect(anonymous.status).toBe(401);
    expect((await detail(personId, clientAuth)).status).toBe(403);
    expect((await detail('not-a-uuid')).status).toBe(400);
    expect((await detail(randomUUID())).status).toBe(404);
  });

  it('answers with everything the person has, newest first and capped at 20', async () => {
    const before = await prisma.activityLog.count();
    const response = await detail(personId).expect(200);
    const body = response.body;

    expect(body.account).toMatchObject({
      signupApp: 'cloud',
      apps: ['meetings', 'citas', 'cloud', 'menu'],
      twoFactor: true,
      passkeys: 0,
      sessions: 2,
      memberOf: null,
    });
    expect(body.account.registeredAt).toEqual(expect.any(String));
    expect(new Date(body.account.lastActiveAt).getTime()).toBeGreaterThan(Date.now() - 120_000);

    // Teams in two roles; the other team's data stays out.
    expect(body.teams.total).toBe(2);
    expect(body.teams.items.map((t: { slug: string }) => t.slug)).toEqual([
      teamSlugs[1],
      teamSlugs[0],
    ]);
    const [b, a] = body.teams.items;
    expect(a).toMatchObject({
      name: 'Team A',
      role: 'OWNER',
      plan: 'PRO',
      members: 1,
      storageBytes: 0,
      subscription: { status: 'active', cancelAtPeriodEnd: true, amountCents: 1900 },
    });
    expect(a.projects.total).toBe(25);
    expect(a.projects.items).toHaveLength(20);
    expect(a.projects.items[0].name).toBe('Project 24');
    expect(a.projects.items[0].url).toMatch(new RegExp(`^https://ud-p24-${tag}\\.`));
    expect(JSON.stringify(a.projects)).not.toContain('Deleted project');
    expect(b).toMatchObject({ name: 'Team B', role: 'MEMBER', plan: 'FREE', subscription: null });
    expect(b.members).toBe(2);
    expect(b.storageBytes).toBe(5_000_000_000);
    expect(b.projects.total).toBe(1);
    expect(b.projects.items[0]).toMatchObject({ name: 'Suspended project' });
    expect(b.projects.items[0].suspendedAt).toEqual(expect.any(String));
    expect(b.projects.items[0].lastDeployedAt).toEqual(expect.any(String));
    expect(JSON.stringify(body)).not.toContain('Somebody else');
    expect(JSON.stringify(body)).not.toContain('Not theirs');

    expect(body.projects).toMatchObject({
      total: 1,
      items: [
        {
          name: 'Shop',
          phase: 'DEVELOPMENT',
          progress: 40,
          siteUrl: 'https://shop.example.com',
          maintenance: 'ACTIVE',
        },
      ],
    });
    expect(body.proposals.total).toBe(5);
    const byTitle = Object.fromEntries(
      body.proposals.items.map((p: { title: string }) => [p.title, p]),
    );
    expect(byTitle['Redesign']).toMatchObject({
      number: expect.any(Number),
      status: 'SENT',
      total: 125_000,
      currency: 'EUR',
      expired: false,
    });
    expect(byTitle['Late'].expired).toBe(true);
    expect(byTitle['In date'].expired).toBe(false);
    expect(byTitle['Accepted late'].expired).toBe(false);
    expect(byTitle['Draft late'].expired).toBe(false);
    expect(body.tickets).toMatchObject({
      total: 1,
      items: [{ title: 'It broke', status: 'OPEN' }],
    });
    expect(body.menuPlan).toMatchObject({
      status: 'active',
      cancelAtPeriodEnd: false,
      amountCents: 900,
    });
    expect(body.menus.total).toBe(2);
    expect(body.menus.items[0]).toMatchObject({ businessName: 'Bar 1', enabled: true });
    expect(body.menus.items[0].suspendedAt).toEqual(expect.any(String));
    expect(body.menus.items[0].url).toContain(`/ud-menu-1-${tag}`);
    expect(body.meetingRooms).toMatchObject({ total: 1, items: [{ title: 'Room' }] });
    expect(body.bookingPages).toMatchObject({
      total: 1,
      items: [{ title: 'Consultas', slug: `ud-page-${tag}`, enabled: true }],
    });
    expect(body.bookingPages.items[0].url).toContain(`/ud-page-${tag}`);

    // What they did and what was done to their account, not what was done to somebody else.
    expect(body.activity.map((e: { action: string }) => e.action).sort()).toEqual([
      'account.password_changed',
      'cloud.suspended',
      'menu.plan_changed',
      'user.updated',
    ]);
    expect(
      body.activity.every((e: { targetLabel: string | null }) => e.targetLabel !== emails.outsider),
    ).toBe(true);

    // Nothing private, in any shape.
    const text = response.text;
    for (const secret of [
      SECRET_IP,
      SECRET_AGENT,
      SECRET_HASH,
      SECRET_STRIPE,
      `sub_secret${tag}`,
      `cus_menu${tag}`,
      `cus_maint${tag}`,
      SECRET_MENU_TEXT,
      'Secret scope',
      `secret-${tag}`,
      '$argon2',
      'passwordHash',
      'totpSecret',
    ]) {
      expect(text).not.toContain(secret);
    }

    // Reading writes nothing, not even an activity entry.
    expect(await prisma.activityLog.count()).toBe(before);
  });

  it('keeps the teams list of the cloud admin right with the storage query it shares', async () => {
    const { body } = await request(app.getHttpServer())
      .get('/v1/admin/cloud/teams')
      .query({ q: `Team B` })
      .set(adminAuth)
      .expect(200);
    const team = body.items.find((t: { slug: string }) => t.slug === teamSlugs[1]);
    expect(team.storageBytes).toBe(5_000_000_000);
  });

  it('dates the last activity from any kept session, revoked ones too', async () => {
    const revoked = await prisma.user.create({
      data: { email: `e2e-ud-revoked-${tag}@codeqlick.test`, name: 'Revoked Only', passwordHash },
    });
    const at = new Date(Date.now() - 2 * DAY_MS);
    await prisma.session.create({
      data: {
        userId: revoked.id,
        tokenHash: `${SECRET_HASH}-${randomUUID()}`,
        familyId: randomUUID(),
        expiresAt: new Date(Date.now() + DAY_MS),
        revokedAt: new Date(),
        createdAt: at,
      },
    });
    const { body } = await detail(revoked.id).expect(200);
    expect(body.account.sessions).toBe(0);
    expect(body.account.lastActiveAt).toBe(at.toISOString());
  });

  it('works for an administrator and for a person with nothing', async () => {
    for (const id of [adminId, emptyId]) {
      const { body } = await detail(id).expect(200);
      expect(body.account).toMatchObject({
        twoFactor: false,
        passkeys: 0,
        sessions: id === adminId ? 1 : 0,
        memberOf: null,
      });
      expect(body.account.lastActiveAt === null).toBe(id === emptyId);
      expect(body.menuPlan).toBeNull();
      for (const list of [
        'teams',
        'projects',
        'proposals',
        'tickets',
        'menus',
        'meetingRooms',
        'bookingPages',
      ]) {
        expect(body[list]).toEqual({ total: 0, items: [] });
      }
      expect(body.activity.length).toBeLessThanOrEqual(10);
    }
    expect((await detail(emptyId)).body.activity).toEqual([]);
  });
});
