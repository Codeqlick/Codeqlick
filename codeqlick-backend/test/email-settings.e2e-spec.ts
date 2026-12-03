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
import { EMAIL_KINDS } from '../src/modules/auth/email-kinds.js';
import { EmailPreferencesService } from '../src/modules/auth/email-preferences.service.js';
import { makeUnsubscribeToken } from '../src/modules/auth/unsubscribe-token.js';
import { CLOUD_TERMS_VERSION } from '../src/modules/cloud/cloud-plans.js';
import { CloudRepository } from '../src/modules/cloud/cloud.repository.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// Its own file, so its own app: login is limited to 5 per minute and per IP.
const tag = randomUUID().slice(0, 8);
const password = 'settings-password-1';
const secret = process.env.JWT_ACCESS_SECRET!;
const people = {
  admin: { email: `e2e-es-admin-${tag}@codeqlick.test`, role: Role.ADMIN },
  client: { email: `e2e-es-client-${tag}@codeqlick.test`, role: Role.CLIENT },
  owner: { email: `e2e-es-owner-${tag}@codeqlick.test`, role: Role.CLIENT },
  ops: { email: `e2e-es-ops-${tag}@codeqlick.test`, role: Role.CLIENT },
  mate: { email: `e2e-es-mate-${tag}@codeqlick.test`, role: Role.CLIENT },
  former: { email: `e2e-es-former-${tag}@codeqlick.test`, role: Role.CLIENT },
} as const;
type Who = keyof typeof people;
const teamSlug = `t-es-${tag}`;

describe('Email settings (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const ids = {} as Record<Who, string>;
  const auth = {} as Record<Who, { Authorization: string }>;

  const optOuts = async (who: Who) =>
    (await prisma.userEmailOptOut.findMany({ where: { userId: ids[who] } }))
      .map((row) => row.kind)
      .sort();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const registeredAt = new Date();
    for (const [who, person] of Object.entries(people) as Array<[Who, (typeof people)[Who]]>) {
      ids[who] = (
        await prisma.user.create({
          data: { email: person.email, name: who, role: person.role, passwordHash, registeredAt },
        })
      ).id;
    }
    const team = await prisma.cloudTeam.create({ data: { slug: teamSlug, name: 'Team ES' } });
    const member = (who: Who, role: 'OWNER' | 'ADMIN' | 'MEMBER') => ({
      teamId: team.id,
      userId: ids[who],
      role,
      termsVersion: CLOUD_TERMS_VERSION,
      termsAcceptedAt: registeredAt,
    });
    await prisma.cloudMember.createMany({
      data: [
        member('owner', 'OWNER'),
        member('ops', 'ADMIN'),
        member('mate', 'MEMBER'),
        member('former', 'OWNER'),
      ],
    });
    const server = app.getHttpServer();
    for (const who of ['admin', 'client', 'owner', 'ops', 'mate'] as const) {
      const login = await request(server)
        .post('/v1/auth/login')
        .send({ email: people[who].email, password })
        .expect(200);
      auth[who] = { Authorization: `Bearer ${login.body.accessToken as string}` };
    }
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.cloudTeam.deleteMany({ where: { slug: teamSlug } });
      await prisma.user.deleteMany({
        where: { email: { contains: `-es-` }, AND: { email: { contains: `-${tag}@` } } },
      });
    }
    await app?.close();
  });

  it('needs a session', async () => {
    const server = app.getHttpServer();
    expect((await request(server).get('/v1/auth/preferences')).status).toBe(401);
    expect((await request(server).patch('/v1/auth/preferences').send({ emails: {} })).status).toBe(
      401,
    );
  });

  it.each(['admin', 'client'] as const)('lists and switches every kind for a %s', async (who) => {
    const server = app.getHttpServer();
    const first = await request(server).get('/v1/auth/preferences').set(auth[who]).expect(200);
    expect(Object.keys(first.body.emails)).toEqual([...EMAIL_KINDS]);
    expect(Object.values(first.body.emails).every((on) => on === true)).toBe(true);
    expect(first.body.locale).toBe('en');

    const off = await request(server)
      .patch('/v1/auth/preferences')
      .set(auth[who])
      .send({ emails: { cloudUsage: false, cloudMentions: false, weeklyDigest: false } })
      .expect(200);
    expect(off.body.emails).toMatchObject({
      weeklyDigest: false,
      monthlyReport: true,
      cloudUsage: false,
      cloudMentions: false,
      cloudBuilds: true,
    });
    expect(await optOuts(who)).toEqual(['cloudMentions', 'cloudUsage']);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids[who] } })).weeklyDigest).toBe(
      false,
    );

    // Idempotent, and an empty `emails` changes nothing.
    await request(server)
      .patch('/v1/auth/preferences')
      .set(auth[who])
      .send({ emails: { cloudUsage: false } })
      .expect(200);
    const same = await request(server)
      .patch('/v1/auth/preferences')
      .set(auth[who])
      .send({ emails: {} })
      .expect(200);
    expect(same.body).toEqual(off.body);
    expect(await optOuts(who)).toEqual(['cloudMentions', 'cloudUsage']);

    // Back on: the rows go, so no row means on.
    const on = await request(server)
      .patch('/v1/auth/preferences')
      .set(auth[who])
      .send({ emails: { cloudUsage: true, cloudMentions: true, weeklyDigest: true } })
      .expect(200);
    expect(Object.values(on.body.emails).every((value) => value === true)).toBe(true);
    expect(await optOuts(who)).toEqual([]);
    const read = await request(server).get('/v1/auth/preferences').set(auth[who]).expect(200);
    expect(read.body).toEqual(on.body);
  });

  it('refuses unknown kinds, unknown fields and non-booleans, and changes nothing', async () => {
    const server = app.getHttpServer();
    for (const body of [
      { emails: { cloudNews: false } },
      { emails: { cloudUsage: 'no' } },
      { emails: { cloudUsage: false }, extra: 1 },
      { weeklyDigest: false },
      {},
    ]) {
      await request(server).patch('/v1/auth/preferences').set(auth.client).send(body).expect(400);
    }
    expect(await optOuts('client')).toEqual([]);
  });

  it('takes the new kinds through the unsubscribe links and the public preferences', async () => {
    const server = app.getHttpServer();
    const token = makeUnsubscribeToken({ userId: ids.mate, kind: 'cloud-builds' }, secret);
    await request(server)
      .get('/v1/email/preferences')
      .query({ token })
      .expect(200, { kind: 'cloud-builds', subscribed: true, email: 'e***@codeqlick.test' });
    await request(server)
      .put('/v1/email/preferences')
      .send({ token, subscribed: false })
      .expect(200, { kind: 'cloud-builds', subscribed: false, email: 'e***@codeqlick.test' });
    expect(await optOuts('mate')).toEqual(['cloudBuilds']);
    await request(server)
      .get('/v1/email/preferences')
      .query({ token })
      .expect(200, { kind: 'cloud-builds', subscribed: false, email: 'e***@codeqlick.test' });
    const mine = await request(server).get('/v1/auth/preferences').set(auth.mate).expect(200);
    expect(mine.body.emails.cloudBuilds).toBe(false);
    // The same answer when it already was, and the one-click POST of the mail provider.
    await request(server).post('/v1/email/unsubscribe').query({ token }).expect(204);
    expect(await optOuts('mate')).toEqual(['cloudBuilds']);
    await request(server)
      .put('/v1/email/preferences')
      .send({ token, subscribed: true })
      .expect(200, { kind: 'cloud-builds', subscribed: true, email: 'e***@codeqlick.test' });
    expect(await optOuts('mate')).toEqual([]);
    // A browser opening the link only gets the website's page.
    const page = await request(server).get('/v1/email/unsubscribe').query({ token }).expect(302);
    expect(page.headers.location).toContain('/en/email/unsubscribe?token=');
    expect(await optOuts('mate')).toEqual([]);
    // Every new token kind is accepted.
    for (const kind of [
      'cloud-usage',
      'cloud-production-checks',
      'cloud-surface',
      'cloud-mentions',
      'cloud-monitors',
      'cloud-forms',
    ] as const) {
      await request(server)
        .get('/v1/email/preferences')
        .query({ token: makeUnsubscribeToken({ userId: ids.mate, kind }, secret) })
        .expect(200);
    }
  });

  it('shows what members turned off to admins and owners only', async () => {
    const server = app.getHttpServer();
    await prisma.userEmailOptOut.createMany({
      data: [
        { userId: ids.mate, kind: 'cloudMentions' },
        { userId: ids.mate, kind: 'cloudBuilds' },
      ],
    });
    const membersOf = (who: Who) =>
      request(server).get(`/v1/cloud/teams/${teamSlug}/members`).set(auth[who]).expect(200);
    for (const who of ['owner', 'ops'] as const) {
      const response = await membersOf(who);
      const byName = Object.fromEntries(
        response.body.items.map((item: { name: string }) => [item.name, item]),
      );
      expect(byName.mate.emailOff).toEqual(['cloudBuilds', 'cloudMentions']);
      expect(byName.owner.emailOff).toEqual([]);
    }
    const asMember = await membersOf('mate');
    expect(asMember.body.items).toHaveLength(4);
    for (const item of asMember.body.items) expect(item).not.toHaveProperty('emailOff');
  });

  it('only tells the active owners of a team', async () => {
    const repository = app.get(CloudRepository);
    const team = await prisma.cloudTeam.findUniqueOrThrow({ where: { slug: teamSlug } });
    expect((await repository.ownerEmails(team.id)).map((o) => o.email).sort()).toEqual(
      [people.owner.email, people.former.email].sort(),
    );
    await prisma.user.update({ where: { id: ids.former }, data: { isActive: false } });
    expect((await repository.ownerEmails(team.id)).map((o) => o.email)).toEqual([
      people.owner.email,
    ]);
  });

  it('stops the next email of a Cloud kind after the provider one-click POST, for that person only', async () => {
    const server = app.getHttpServer();
    const preferences = app.get(EmailPreferencesService);
    const everyone = [ids.owner, ids.ops, ids.mate];
    expect(await preferences.allows(everyone, 'cloudForms')).toEqual(everyone);
    const token = makeUnsubscribeToken({ userId: ids.ops, kind: 'cloud-forms' }, secret);
    await request(server).post('/v1/email/unsubscribe').query({ token }).expect(204);
    expect(await preferences.allows(everyone, 'cloudForms')).toEqual([ids.owner, ids.mate]);
    // Other kinds of the same person are untouched.
    expect(await preferences.allows(everyone, 'cloudMonitors')).toEqual(everyone);
    await prisma.userEmailOptOut.deleteMany({ where: { userId: ids.ops } });
  });

  it('deletes the opt-outs together with the user', async () => {
    const gone = await prisma.user.create({
      data: {
        email: `e2e-es-gone-${tag}@codeqlick.test`,
        name: 'gone',
        role: Role.CLIENT,
        passwordHash: 'x',
      },
    });
    await prisma.userEmailOptOut.createMany({
      data: EMAIL_KINDS.filter((kind) => kind.startsWith('cloud')).map((kind) => ({
        userId: gone.id,
        kind: kind as 'cloudUsage',
      })),
    });
    expect(await prisma.userEmailOptOut.count({ where: { userId: gone.id } })).toBe(7);
    await prisma.user.delete({ where: { id: gone.id } });
    expect(await prisma.userEmailOptOut.count({ where: { userId: gone.id } })).toBe(0);
  });
});
