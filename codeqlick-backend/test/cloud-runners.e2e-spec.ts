import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { tokenFingerprint } from '../src/modules/cloud/cloud-runner-report.js';
import { CloudRunnerWatchService } from '../src/modules/cloud/cloud-runner-watch.service.js';
import { CloudRunnersRepository } from '../src/modules/cloud/cloud-runners.repository.js';
import { CloudRunnersService } from '../src/modules/cloud/cloud-runners.service.js';
import { testAppArtifact } from '../src/modules/cloud/cloud-test-app.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const password = 'cloud-runners-password-1';
const admin = { email: `e2e-cr-admin-${tag}@codeqlick.test`, password };
const client = { email: `e2e-cr-client-${tag}@codeqlick.test`, password };
const token = () => `cqr_${randomBytes(32).toString('base64url')}`;
const OWNER_TOKEN = token();
const USERS_TOKEN = token();
const OWNER_ADDRESS = '10.77.0.2';
const USERS_ADDRESS = '10.77.1.2';
const MINUTE = 60_000;

describe("The apps' runner (e2e)", () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let adminAuth: { Authorization: string };
  let ownerId: string;
  let usersId: string;
  let ownerInstance: string;
  const sent: Array<{ subject: string; text?: string; html?: string }> = [];

  const owner = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${OWNER_TOKEN}`,
    'X-Forwarded-For': OWNER_ADDRESS,
    ...extra,
  });
  const users = () => ({
    Authorization: `Bearer ${USERS_TOKEN}`,
    'X-Forwarded-For': USERS_ADDRESS,
  });
  const sync = (body: object | string, headers = owner()) =>
    request(server)
      .post('/v1/cloud/runner/sync')
      .set(headers)
      .set('Content-Type', 'application/json')
      .send(typeof body === 'string' ? body : JSON.stringify(body));
  const view = async (id: string) => {
    const list = await request(server).get('/v1/admin/cloud/runners').set(adminAuth).expect(200);
    return (list.body as Array<{ id: string }>).find((item) => item.id === id) as Record<
      string,
      any
    >;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    server = app.getHttpServer();
    prisma = app.get(PrismaService);
    vi.spyOn(app.get(MailService), 'send').mockImplementation((message) => {
      sent.push(message as never);
      return Promise.resolve();
    });
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const registeredAt = new Date();
    await prisma.user.create({
      data: { email: admin.email, name: 'Luis', role: Role.ADMIN, passwordHash, registeredAt },
    });
    await prisma.user.create({
      data: { email: client.email, name: 'Ada', role: Role.CLIENT, passwordHash, registeredAt },
    });
    const login = await request(server).post('/v1/auth/login').send(admin).expect(200);
    adminAuth = { Authorization: `Bearer ${login.body.accessToken as string}` };
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.cloudInstance.deleteMany({
        where: { runner: { address: { in: [OWNER_ADDRESS, USERS_ADDRESS] } } },
      });
      await prisma.cloudRunner.deleteMany({
        where: { address: { in: [OWNER_ADDRESS, USERS_ADDRESS] } },
      });
      await prisma.activityLog.deleteMany({
        where: { actor: { email: { contains: `-${tag}@` } } },
      });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@` } } });
    }
    await app?.close();
  });

  it('is for administrators only', async () => {
    const anonymous = await request(server).get('/v1/admin/cloud/runners');
    expect(anonymous.status).toBe(401);
    const login = await request(server).post('/v1/auth/login').send(client).expect(200);
    await request(server)
      .get('/v1/admin/cloud/runners')
      .set('Authorization', `Bearer ${login.body.accessToken as string}`)
      .expect(403);
  });

  it('adds machines, refuses duplicates and bad input, and logs it', async () => {
    const body = {
      name: 'Owner apps',
      machine: 'OWNER',
      address: OWNER_ADDRESS,
      fingerprint: tokenFingerprint(OWNER_TOKEN),
    };
    const post = (data: object) =>
      request(server).post('/v1/admin/cloud/runners').set(adminAuth).send(data);
    await post({ ...body, fingerprint: 'abc' }).expect(400);
    await post({ ...body, address: 'not an address' }).expect(400);
    await post({ ...body, machine: 'OTHER' }).expect(400);
    const created = await post(body).expect(201);
    ownerId = created.body.id as string;
    expect(created.body).toEqual({
      id: ownerId,
      name: 'Owner apps',
      machine: 'OWNER',
      address: OWNER_ADDRESS,
      trusted: true,
      state: 'never',
      lastSeenAt: null,
      version: null,
      memoryFreeMb: null,
      diskFreeMb: null,
      error: null,
      strayInstances: 0,
      places: 7,
      instances: [],
      createdAt: expect.any(String),
    });
    // That machine, address or fingerprint exists.
    await post({
      ...body,
      address: USERS_ADDRESS,
      fingerprint: tokenFingerprint(USERS_TOKEN),
    }).expect(409);
    await post({ ...body, machine: 'USERS', fingerprint: tokenFingerprint(USERS_TOKEN) }).expect(
      409,
    );
    await post({ ...body, machine: 'USERS', address: USERS_ADDRESS }).expect(409);
    const second = await post({
      name: 'Users apps',
      machine: 'USERS',
      address: USERS_ADDRESS,
      fingerprint: tokenFingerprint(USERS_TOKEN).toUpperCase(),
    }).expect(201);
    usersId = second.body.id as string;
    const log = await prisma.activityLog.findMany({
      where: { action: 'cloud.runner_added', targetId: { in: [ownerId, usersId] } },
    });
    expect(log).toHaveLength(2);
    expect(JSON.stringify(log)).not.toContain(tokenFingerprint(OWNER_TOKEN));
  });

  it('gives the same 401 for an unknown token, a right token from another address, and none', async () => {
    const bodies: string[] = [];
    for (const headers of [
      { Authorization: `Bearer ${token()}`, 'X-Forwarded-For': OWNER_ADDRESS },
      { Authorization: `Bearer ${OWNER_TOKEN}`, 'X-Forwarded-For': '10.99.99.99' },
      { Authorization: `Bearer ${OWNER_TOKEN}`, 'X-Forwarded-For': USERS_ADDRESS },
      { Authorization: `Bearer ${USERS_TOKEN}`, 'X-Forwarded-For': OWNER_ADDRESS },
      { 'X-Forwarded-For': OWNER_ADDRESS },
    ]) {
      const response = await sync({ instances: [] }, headers as never).expect(401);
      bodies.push(JSON.stringify(response.body));
      await request(server)
        .get(`/v1/cloud/runner/instances/${randomUUID()}/artifact`)
        .set(headers)
        .expect(401);
    }
    expect(new Set(bodies.map((text) => text.replace(/"(requestId|id)":"[^"]*"/g, ''))).size).toBe(
      1,
    );
    // The runner's token works on no other route.
    await request(server).get('/v1/admin/cloud/runners').set(owner()).expect(401);
    await request(server)
      .post('/v1/cloud/builder/claim')
      .set(owner())
      .send({ builder: 'x' })
      .expect((res) => expect([401, 503]).toContain(res.status));
  });

  it('answers a sync with the whole list and stores the last state of the machine', async () => {
    const started = await request(server)
      .post(`/v1/admin/cloud/runners/${ownerId}/test-app`)
      .set(adminAuth)
      .expect(201);
    expect(started.body.places).toBe(6);
    expect(started.body.instances).toEqual([
      expect.objectContaining({ testApp: true, state: null, reportedAt: null }),
    ]);
    ownerInstance = started.body.instances[0].id as string;
    await request(server)
      .post(`/v1/admin/cloud/runners/${ownerId}/test-app`)
      .set(adminAuth)
      .expect(409);

    const artifact = testAppArtifact();
    const answer = await sync({
      version: '0.1.0',
      startedAt: new Date(Date.now() - MINUTE).toISOString(),
      memoryFreeMb: 3000,
      diskFreeMb: 12_000,
      error: null,
      instances: [
        {
          id: ownerInstance,
          state: 'starting',
          restarts: 0,
          startedAt: new Date(Date.now() - 5_000).toISOString(),
          memoryBytes: 1_000_000,
          exitCode: null,
          error: null,
          output: null,
        },
      ],
    }).expect(200);
    // The exact answer the runner's program is built against.
    expect(answer.body).toEqual({
      instances: [
        {
          id: ownerInstance,
          host: 'test-app.internal',
          nodeVersion: '24',
          startCommand: 'node server.js',
          healthPath: '/',
          memoryMb: 512,
          cpus: 1,
          pids: 256,
          env: {},
          artifact: { sha256: artifact.sha256, bytes: artifact.bytes.length },
        },
      ],
    });
    const seen = await view(ownerId);
    expect(seen).toMatchObject({
      state: 'ok',
      version: '0.1.0',
      memoryFreeMb: 3000,
      diskFreeMb: 12_000,
      strayInstances: 0,
    });
    expect(seen.instances[0]).toMatchObject({
      id: ownerInstance,
      state: 'starting',
      restarts: 0,
      memoryBytes: 1_000_000,
    });
    // The other machine's list holds nothing of this one.
    const other = await sync({ instances: [] }, users()).expect(200);
    expect(other.body).toEqual({ instances: [] });
  });

  it('takes hostile reports without refusing them: cut, cleaned, counted, ranged', async () => {
    const stray = randomUUID();
    const response = await sync({
      version: 'x'.repeat(100),
      startedAt: '2999-01-01T00:00:00Z',
      memoryFreeMb: -5,
      diskFreeMb: 1e300,
      error: `Docker\u202E is\u0000 down\u200B${'e'.repeat(2000)}`,
      instances: [
        {
          id: ownerInstance,
          state: 'crashed',
          restarts: 1e12,
          startedAt: '2999-01-01T00:00:00Z',
          memoryBytes: -1,
          exitCode: 9999,
          error: 'a\uD800b\uDC00c',
          output: `\u001b[31mred\u001b[0m \u2066bidi\u2069 ${'o'.repeat(9000)}END`,
        },
        { id: ownerInstance, state: 'running', restarts: 77 },
        { id: stray, state: 'running' },
        { id: stray, state: 'running' },
        { id: 'not-a-uuid', state: 'running' },
        'junk',
        null,
      ],
    }).expect(200);
    expect(response.body.instances).toHaveLength(1);
    const seen = await view(ownerId);
    expect(seen.version).toBeNull();
    expect(seen.memoryFreeMb).toBeNull();
    expect(seen.diskFreeMb).toBeNull();
    expect(seen.error).toHaveLength(500);
    expect(seen.error.startsWith('Docker is down')).toBe(true);
    expect(seen.strayInstances).toBe(4); // the stray (once), the invalid id, junk and null
    const instance = seen.instances[0];
    expect(instance).toMatchObject({
      state: 'crashed',
      restarts: null,
      startedAt: null,
      memoryBytes: null,
      exitCode: null,
      error: 'abc',
    });
    expect(instance.output).toHaveLength(4000);
    expect(instance.output.endsWith('END')).toBe(true);
    expect(instance.output).not.toContain('\u001b');
    expect(instance.output).not.toContain('\u2066');
    // No row exists for the stray one.
    expect(await prisma.cloudInstance.count({ where: { id: stray } })).toBe(0);
    // A body that is not an object is the only thing refused.
    await sync('[1,2,3]').expect(400);
    // Nothing of the runner's text went in an email.
    expect(JSON.stringify(sent)).not.toContain('Docker');
  });

  it('accepts a body of 256 KB and refuses a larger one', async () => {
    const filler = (bytes: number) => 'z'.repeat(bytes);
    const base = { instances: [{ id: ownerInstance, state: 'crashed', output: '' }], error: '' };
    const sizeOf = (error: string) => Buffer.byteLength(JSON.stringify({ ...base, error }));
    const exact = 256 * 1024;
    const fits = filler(exact - sizeOf(''));
    expect(sizeOf(fits)).toBe(exact);
    await sync({ ...base, error: fits }).expect(200);
    await sync({ ...base, error: `${fits}z` }).expect(413);
    // A caller without a token of the runner's kind doesn't get the larger limit.
    await request(server)
      .post('/v1/cloud/runner/sync')
      .set('Authorization', 'Bearer something-else')
      .send({ ...base, error: filler(150 * 1024) })
      .expect(413);
  });

  it('is not slowed down by an app flooding the route without a token', async () => {
    const flood = await Promise.all(
      Array.from({ length: 200 }, () =>
        sync({ instances: [] }, {
          Authorization: `Bearer ${token()}`,
          'X-Forwarded-For': OWNER_ADDRESS,
        } as never),
      ),
    );
    const statuses = new Set(flood.map((res) => res.status));
    expect([...statuses].every((status) => status === 401 || status === 429)).toBe(true);
    expect(statuses.has(429)).toBe(true);
    // The runner, from the same address, still has its whole allowance.
    for (let i = 0; i < 25; i += 1) await sync({ instances: [] }).expect(200);
  });

  describe('the artifact', () => {
    const listening = async () => {
      await app.listen(0, '127.0.0.1');
      return (app.getHttpServer().address() as AddressInfo).port;
    };

    it('streams the file with its length and no buffering, and refuses what is not in the list', async () => {
      const artifact = testAppArtifact();
      const response = await request(server)
        .get(`/v1/cloud/runner/instances/${ownerInstance}/artifact`)
        .set(owner())
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(response.headers['content-type']).toBe('application/gzip');
      expect(response.headers['content-length']).toBe(String(artifact.bytes.length));
      expect(response.headers['x-accel-buffering']).toBe('no');
      expect(Buffer.compare(response.body as Buffer, artifact.bytes)).toBe(0);
      // An instance that is not in this machine's list, an invalid id, and another machine's.
      await request(server)
        .get(`/v1/cloud/runner/instances/${randomUUID()}/artifact`)
        .set(owner())
        .expect(404);
      await request(server)
        .get('/v1/cloud/runner/instances/nope/artifact')
        .set(owner())
        .expect(404);
      await request(server)
        .get(`/v1/cloud/runner/instances/${ownerInstance}/artifact`)
        .set(users())
        .expect(404);
    });

    it('gives one download at a time per machine and frees the place when the connection is cut', async () => {
      const port = await listening();
      const runners = app.get(CloudRunnersService);
      const real = runners.artifactStream.bind(runners);
      // A download that never finishes: one chunk, then silence.
      const slow = vi.spyOn(runners, 'artifactStream').mockImplementation(() => {
        const stream = new Readable({ read() {} });
        stream.push(Buffer.alloc(10));
        return { size: 1_000_000, sha256: 'x', stream };
      });
      const get = (headers: Record<string, string>) =>
        new Promise<{ status: number; res: IncomingMessage; abort: () => void }>(
          (resolve, reject) => {
            const req = httpRequest(
              {
                port,
                host: '127.0.0.1',
                path: `/v1/cloud/runner/instances/${ownerInstance}/artifact`,
                headers,
              },
              (res) => resolve({ status: res.statusCode ?? 0, res, abort: () => req.destroy() }),
            );
            req.on('error', (error) => {
              if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error);
            });
            req.end();
          },
        );
      const first = await get(owner());
      expect(first.status).toBe(200);
      first.res.on('error', () => undefined);
      first.res.resume();
      // Another download while the first is open: 429. The other machine isn't affected.
      expect((await get(owner())).status).toBe(429);
      const elsewhere = await get(users());
      expect(elsewhere.status).toBe(404);
      // The connection ends without finishing: the place is free again.
      first.abort();
      let status = 429;
      for (let i = 0; i < 50 && status === 429; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        slow.mockRestore();
        vi.spyOn(runners, 'artifactStream').mockImplementation(real);
        const again = await get(owner());
        status = again.status;
        again.res.resume();
        again.abort();
      }
      expect(status).toBe(200);
      vi.restoreAllMocks();
      vi.spyOn(app.get(MailService), 'send').mockImplementation((message) => {
        sent.push(message as never);
        return Promise.resolve();
      });
    });
  });

  describe('the artifact, in awkward moments', () => {
    const open = (port: number, headers: Record<string, string>) =>
      new Promise<{ status: number; res: IncomingMessage; abort: () => void }>(
        (resolve, reject) => {
          const req = httpRequest(
            {
              port,
              host: '127.0.0.1',
              path: `/v1/cloud/runner/instances/${ownerInstance}/artifact`,
              headers,
            },
            (res) => resolve({ status: res.statusCode ?? 0, res, abort: () => req.destroy() }),
          );
          req.on('error', (error) => {
            if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error);
          });
          req.end();
        },
      );
    const portOf = async () => {
      if (!app.getHttpServer().listening) await app.listen(0, '127.0.0.1');
      return (app.getHttpServer().address() as AddressInfo).port;
    };

    it('frees the place when the client leaves while the instance is being looked up', async () => {
      const port = await portOf();
      const repository = app.get(CloudRunnersRepository);
      const real = repository.instanceFor.bind(repository);
      const delayed = vi.spyOn(repository, 'instanceFor').mockImplementation(async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return real(...args);
      });
      await new Promise<void>((resolve) => {
        const req = httpRequest({
          port,
          host: '127.0.0.1',
          path: `/v1/cloud/runner/instances/${ownerInstance}/artifact`,
          headers: owner(),
        });
        req.on('error', () => resolve());
        req.end();
        setTimeout(() => req.destroy(), 50);
      });
      await new Promise((resolve) => setTimeout(resolve, 600));
      delayed.mockRestore();
      const next = await open(port, owner());
      expect(next.status).toBe(200);
      next.res.resume();
    });

    it('ends a download that takes too long and frees the place', async () => {
      const port = await portOf();
      const runners = app.get(CloudRunnersService);
      runners.downloadMaxMs = 200;
      const slow = vi.spyOn(runners, 'artifactStream').mockImplementation(() => {
        const stream = new Readable({ read() {} });
        stream.push(Buffer.alloc(10));
        return { size: 1_000_000, stream };
      });
      try {
        const first = await open(port, owner());
        expect(first.status).toBe(200);
        const ended = new Promise<void>((resolve) => {
          first.res.on('close', () => resolve());
          first.res.on('error', () => resolve());
        });
        first.res.resume();
        expect((await open(port, owner())).status).toBe(429);
        await ended; // the API cut it after 200 ms
        slow.mockRestore();
        const next = await open(port, owner());
        expect(next.status).toBe(200);
        next.res.resume();
      } finally {
        runners.downloadMaxMs = 10 * 60_000;
        slow.mockRestore();
      }
    });
  });

  it('takes dates the database would refuse, and 17 entries', async () => {
    const entries = Array.from({ length: 17 }, () => ({ id: randomUUID(), state: 'running' }));
    await sync({
      startedAt: '0000-01-01T00:00:00Z',
      instances: [
        {
          id: ownerInstance,
          state: 'running',
          startedAt: '-000001-01-01T00:00:00Z',
        },
        ...entries,
      ],
    }).expect(200);
    const seen = await view(ownerId);
    expect(seen.instances[0].startedAt).toBeNull();
    expect(seen.strayInstances).toBe(15); // 16 looked at, one of them the real one
  });

  describe('stopping trust', () => {
    it('refuses a revoked token at once, and works again with a new one', async () => {
      await request(server)
        .patch(`/v1/admin/cloud/runners/${usersId}`)
        .set(adminAuth)
        .send({})
        .expect(400);
      const revoked = await request(server)
        .patch(`/v1/admin/cloud/runners/${usersId}`)
        .set(adminAuth)
        .send({ fingerprint: null })
        .expect(200);
      expect(revoked.body).toMatchObject({ trusted: false, state: 'untrusted' });
      await sync({ instances: [] }, users()).expect(401);
      const fresh = token();
      const back = await request(server)
        .patch(`/v1/admin/cloud/runners/${usersId}`)
        .set(adminAuth)
        .send({ fingerprint: tokenFingerprint(fresh), name: 'Users machine' })
        .expect(200);
      expect(back.body).toMatchObject({ trusted: true, state: 'never', name: 'Users machine' });
      await sync({ instances: [] }, users()).expect(401); // the old token is gone for good
      await sync({ instances: [] }, {
        Authorization: `Bearer ${fresh}`,
        'X-Forwarded-For': USERS_ADDRESS,
      } as never).expect(200);
      // An address that is taken is a 409.
      await request(server)
        .patch(`/v1/admin/cloud/runners/${usersId}`)
        .set(adminAuth)
        .send({ address: OWNER_ADDRESS })
        .expect(409);
      const actions = await prisma.activityLog.findMany({
        where: { targetId: usersId },
        select: { action: true },
      });
      expect(actions.map((entry) => entry.action)).toEqual(
        expect.arrayContaining(['cloud.runner_untrusted', 'cloud.runner_updated']),
      );
    });
  });

  describe('watching it', () => {
    it('emails a silent machine once, hides its apps, keeps the problem across a restart of the API', async () => {
      const watch = app.get(CloudRunnerWatchService);
      sent.length = 0;
      const old = new Date(Date.now() - 20 * MINUTE);
      await prisma.cloudRunner.update({
        where: { id: ownerId },
        data: { lastSeenAt: old, trustedAt: old, announced: null },
      });
      await prisma.cloudInstance.updateMany({
        where: { runnerId: ownerId },
        data: { state: 'CRASHED', notRunningSince: old },
      });
      // Just started: the time without the API doesn't count.
      watch.onApplicationBootstrap();
      await watch.check();
      expect(sent).toHaveLength(0);
      // The API has been up for 6 minutes and nothing has called.
      (watch as unknown as { startedAt: Date }).startedAt = new Date(Date.now() - 6 * MINUTE);
      await watch.check();
      await watch.check();
      const silent = sent.filter((message) => message.subject.includes('no responde'));
      expect(silent).toHaveLength(1); // one email, not one for the machine and one per app
      expect(sent).toHaveLength(1);
      expect(
        (await prisma.cloudRunner.findUniqueOrThrow({ where: { id: ownerId } })).announced,
      ).toBe('silent');
      // The API restarts: what was announced stays, and nothing is repeated or called over.
      watch.onApplicationBootstrap();
      await watch.check();
      expect(sent).toHaveLength(1);
      // The machine calls again: one email that it is over, once the 30 minutes since the last
      // email have passed (the row is aged here instead of waiting).
      await prisma.cloudRunner.update({
        where: { id: ownerId },
        data: { lastEmailAt: new Date(Date.now() - 31 * MINUTE) },
      });
      await sync({ instances: [{ id: ownerInstance, state: 'running' }] }).expect(200);
      await watch.check();
      expect(sent.map((message) => message.subject)).toEqual([
        '[codeqlick] La máquina de apps no responde',
        '[codeqlick] La máquina de apps vuelve a funcionar',
      ]);
      expect(JSON.stringify(sent)).not.toContain(OWNER_TOKEN);
    });
  });

  it('stops the test app by deleting its row, and a machine with apps cannot be deleted', async () => {
    await request(server).delete(`/v1/admin/cloud/runners/${ownerId}`).set(adminAuth).expect(409);
    await request(server)
      .delete(`/v1/admin/cloud/runners/${ownerId}/test-app`)
      .set(adminAuth)
      .expect(204);
    await request(server)
      .delete(`/v1/admin/cloud/runners/${ownerId}/test-app`)
      .set(adminAuth)
      .expect(404);
    // The runner's next sync says it: the list is empty, and what it reports of it is a stray.
    const answer = await sync({ instances: [{ id: ownerInstance, state: 'running' }] }).expect(200);
    expect(answer.body).toEqual({ instances: [] });
    expect((await view(ownerId)).strayInstances).toBe(1);
    // A new start is a new instance with a new id.
    const again = await request(server)
      .post(`/v1/admin/cloud/runners/${ownerId}/test-app`)
      .set(adminAuth)
      .expect(201);
    expect(again.body.instances[0].id).not.toBe(ownerInstance);
    await request(server)
      .delete(`/v1/admin/cloud/runners/${ownerId}/test-app`)
      .set(adminAuth)
      .expect(204);
    await request(server).delete(`/v1/admin/cloud/runners/${usersId}`).set(adminAuth).expect(204);
    await request(server).delete(`/v1/admin/cloud/runners/${usersId}`).set(adminAuth).expect(404);
    // A call that was authenticated just before the machine was changed or deleted stores nothing.
    const runners = app.get(CloudRunnersService);
    const before = await prisma.cloudRunner.findUniqueOrThrow({ where: { id: ownerId } });
    await expect(
      runners.sync(
        { id: ownerId, tokenHash: 'b'.repeat(64), address: OWNER_ADDRESS },
        { version: '9.9.9' },
      ),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      runners.sync({ id: usersId, tokenHash: 'b'.repeat(64), address: USERS_ADDRESS }, {}),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      runners.openArtifact(
        { id: ownerId, tokenHash: 'b'.repeat(64), address: OWNER_ADDRESS },
        ownerInstance,
      ),
    ).rejects.toMatchObject({ status: 401 });
    const after = await prisma.cloudRunner.findUniqueOrThrow({ where: { id: ownerId } });
    expect(after.version).toBe(before.version);
    expect(after.lastSeenAt).toEqual(before.lastSeenAt);
    const log = await prisma.activityLog.findMany({
      where: { targetId: { in: [ownerId, usersId] } },
      select: { action: true },
    });
    expect(log.map((entry) => entry.action)).toEqual(
      expect.arrayContaining([
        'cloud.test_app_started',
        'cloud.test_app_stopped',
        'cloud.runner_deleted',
      ]),
    );
  });
});
