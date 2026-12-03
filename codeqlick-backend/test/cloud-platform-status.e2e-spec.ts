import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const { AppModule } = await import('../src/app.module.js');
const { configureApp } = await import('../src/app.setup.js');
const { AppConfigService } = await import('../src/config/app-config.service.js');
const { Role } = await import('../src/generated/prisma/client.js');
const { CLOUD_TERMS_VERSION } = await import('../src/modules/cloud/cloud-plans.js');
const { MailService } = await import('../src/modules/mail/mail.service.js');
const { PrismaService } = await import('../src/prisma/prisma.service.js');

const tag = randomUUID().slice(0, 8);
const password = 'cloud-platform-password-1';
const owner = { email: `e2e-cp-owner-${tag}@codeqlick.test`, password };
let ipCount = 0;
const ip = () => `203.0.113.${(ipCount++ % 250) + 1}`;

describe('Platform status page alias (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let platformId: string | undefined;
  let teamOn: ReturnType<typeof team>;
  let teamOther: ReturnType<typeof team>;
  const sent: Array<{ to: string; text: string }> = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    vi.spyOn(app.get(MailService), 'send').mockImplementation((message) => {
      sent.push(message as { to: string; text: string });
      return Promise.resolve();
    });
    vi.spyOn(app.get(AppConfigService), 'cloudPlatformTeamId', 'get').mockImplementation(
      () => platformId,
    );
    await prisma.user.create({
      data: {
        email: owner.email,
        name: 'Ada',
        role: Role.CLIENT,
        passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
        registeredAt: new Date(),
      },
    });
  });

  // A free account owns few teams: two enabled ones are made once, the disabled one in its test.
  beforeAll(async () => {
    teamOn = team('on', true);
    await teamOn;
    teamOther = team('other', true);
    await teamOther;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.cloudTeam.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@` } } });
    }
    await app?.close();
  });

  const server = () => app.getHttpServer();
  const get = (path: string) => request(server()).get(`/v1/cloud${path}`);
  const subscribe = (path: string) =>
    request(server())
      .post(`/v1/cloud${path}`)
      .set('X-Forwarded-For', ip())
      .send({ email: `reader-${tag}@example.com`, locale: 'en', acceptPrivacy: true });

  async function team(slug: string, enabled: boolean) {
    const login = await request(server()).post('/v1/auth/login').send(owner).expect(200);
    const auth = { Authorization: `Bearer ${login.body.accessToken as string}` };
    const name = `${slug}-${tag}`;
    const created = await request(server())
      .post('/v1/cloud/teams')
      .set(auth)
      .send({ name: 'Acme', slug: name, acceptTerms: true, termsVersion: CLOUD_TERMS_VERSION })
      .expect(201);
    const ownerRow = await prisma.user.findUniqueOrThrow({ where: { email: owner.email } });
    const monitor = await request(server())
      .post(`/v1/cloud/teams/${name}/monitors`)
      .set(auth)
      .send({
        kind: 'HEARTBEAT',
        name: 'API',
        periodMinutes: 60,
        graceMinutes: 10,
        alertIds: [ownerRow.id],
      })
      .expect(201);
    await request(server())
      .put(`/v1/cloud/teams/${name}/status-page`)
      .set(auth)
      .send({
        enabled,
        title: `${slug} status`,
        subscriptions: true,
        items: [{ monitorId: monitor.body.id as string, label: 'Public API' }],
      })
      .expect(200);
    return { slug: name, id: created.body.id as string };
  }

  it('answers 404 on all three routes while the variable is empty', async () => {
    platformId = undefined;
    const slugged = await teamOther;
    expect((await get('/platform/status')).status).toBe(404);
    expect((await get('/platform/status/badge.svg')).status).toBe(404);
    expect((await subscribe('/platform/status/subscribers')).status).toBe(404);
    // The slug is never a fallback: the team's own page still works under its slug.
    expect((await get(`/status/${slugged.slug}`)).status).toBe(200);
  });

  it('answers 404 for an unknown team id and for a disabled page', async () => {
    platformId = randomUUID();
    expect((await get('/platform/status')).status).toBe(404);
    const off = await team('off', false);
    platformId = off.id;
    expect((await get('/platform/status')).status).toBe(404);
    expect((await get('/platform/status/badge.svg')).status).toBe(404);
    expect((await subscribe('/platform/status/subscribers')).status).toBe(404);
  });

  it('mirrors the routes by slug for the platform team and flags it', async () => {
    const platform = await teamOn;
    const other = await teamOther;
    platformId = platform.id;

    const alias = await get('/platform/status').expect(200);
    expect(alias.headers['cache-control']).toBe('public, max-age=60');
    expect(alias.body).toMatchObject({ platform: true, title: 'on status', subscribe: true });
    expect(JSON.stringify(alias.body)).not.toContain(platform.id);
    const bySlug = await get(`/status/${platform.slug}`).expect(200);
    expect(bySlug.body).toEqual(alias.body);
    const otherPage = await get(`/status/${other.slug}`).expect(200);
    expect(otherPage.body.platform).toBe(false);

    const badge = await get('/platform/status/badge.svg').expect(200);
    expect(badge.headers['content-type']).toContain('image/svg+xml');
    expect(badge.headers['cache-control']).toBe('public, max-age=60');
    expect(badge.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(Buffer.from(badge.body as Buffer).toString()).toContain('<svg');

    // A sign-up answers like the one by slug: 202, and a confirmation by email.
    expect((await subscribe('/platform/status/subscribers')).status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const mail = sent.findLast((m) => m.to === `reader-${tag}@example.com`);
    expect(mail?.text).toContain('/status-updates/confirm?token=');
    await request(server())
      .post(`/v1/cloud/status/${platform.slug}/subscribers`)
      .set('X-Forwarded-For', ip())
      .send({ email: `reader2-${tag}@example.com`, locale: 'en', acceptPrivacy: true })
      .expect(202);
    await request(server())
      .post('/v1/cloud/platform/status/subscribers')
      .set('X-Forwarded-For', ip())
      .send({ email: 'not-an-email' })
      .expect(400);
  });

  it('keeps the platform path out of the :team routes', async () => {
    platformId = undefined;
    // "platform" is not parsed as a team slug of /status/:team, nor is a slug a platform path.
    expect((await get('/status/platform')).status).toBe(404);
    expect((await get('/platform/status/other')).status).toBe(404);
  });
});
