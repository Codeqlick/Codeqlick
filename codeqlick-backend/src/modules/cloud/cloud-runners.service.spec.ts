import { HttpException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CloudInstance } from '../../generated/prisma/client.js';
import { CloudRunnerDirectory, type RunnerIdentity } from './cloud-runner-directory.js';
import { CALLS_PER_MINUTE, FAILURES_PER_MINUTE } from './cloud-runner-limits.js';
import { tokenFingerprint } from './cloud-runner-report.js';
import type { CloudRunnersRepository, InstanceUpdate } from './cloud-runners.repository.js';
import { CloudRunnersService } from './cloud-runners.service.js';
import { testAppArtifact } from './cloud-test-app.js';

const newToken = () => `cqr_${randomBytes(32).toString('base64url')}`;
const TOKEN = newToken();
const OTHER_TOKEN = newToken();
const NOW = new Date('2026-12-31T12:00:00Z');
const ID = '3f2b8a6e-1c4d-4e5f-8a9b-0c1d2e3f4a5b';
const STRAY = '9f2b8a6e-1c4d-4e5f-8a9b-0c1d2e3f4a5b';

const status = (error: unknown) => (error as HttpException).getStatus();

describe('CloudRunnersService', () => {
  let runner: RunnerIdentity;
  let lastSeenAt: Date | null;
  let rows: CloudInstance[];
  let stored: { runner: Record<string, unknown>; updates: InstanceUpdate[] } | undefined;
  let accepted: boolean;
  let queries: number;
  let gone: boolean;
  let service: CloudRunnersService;

  beforeEach(() => {
    stored = undefined;
    queries = 0;
    accepted = true;
    gone = false;
    lastSeenAt = new Date(NOW.getTime() - 5_000);
    runner = { id: 'r1', tokenHash: tokenFingerprint(TOKEN), address: '10.0.0.2' };
    rows = [
      {
        id: ID,
        runnerId: 'r1',
        kind: 'TEST_APP',
        state: null,
        notRunningSince: new Date(NOW.getTime() - 3_600_000),
        createdAt: new Date(NOW.getTime() - 3_600_000),
      } as CloudInstance,
    ];
    const repository = {
      trusted: () => {
        queries += 1;
        return Promise.resolve([runner]);
      },
      syncState: () => Promise.resolve(gone ? null : { lastSeenAt, instances: rows }),
      instanceFor: (who: { id: string; tokenHash: string }, id: string) =>
        Promise.resolve({
          revoked: who.tokenHash !== runner.tokenHash,
          instance: rows.find((row) => row.id === id && row.runnerId === who.id) ?? null,
        }),
      storeSync: (_who: unknown, machine: Record<string, unknown>, updates: InstanceUpdate[]) => {
        stored = { runner: machine, updates };
        return Promise.resolve(accepted);
      },
    } as unknown as CloudRunnersRepository;
    service = new CloudRunnersService(repository, new CloudRunnerDirectory(repository));
  });

  describe('authenticate', () => {
    it('lets the right token in from the right address, in any spelling of it', async () => {
      await expect(service.authenticate(`Bearer ${TOKEN}`, '10.0.0.2')).resolves.toEqual(runner);
      await expect(service.authenticate(`Bearer ${TOKEN}`, '::ffff:10.0.0.2')).resolves.toBe(
        runner,
      );
    });

    it('gives the same 401 for every wrong call, and never says which part was wrong', async () => {
      const wrong = [
        [`Bearer ${OTHER_TOKEN}`, '10.0.0.2'], // unknown token
        [`Bearer ${TOKEN}`, '10.0.0.3'], // right token, another address
        [`Bearer ${TOKEN}`, undefined], // no address
        [`Bearer ${TOKEN}x`, '10.0.0.2'],
        [TOKEN, '10.0.0.2'], // no Bearer
        ['', '10.0.0.2'],
        [undefined, '10.0.0.2'],
        ['Bearer ', '10.0.0.2'],
      ] as const;
      const messages = new Set<string>();
      for (const [header, ip] of wrong) {
        const error = await service.authenticate(header, ip).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(UnauthorizedException);
        messages.add((error as Error).message);
      }
      expect(messages.size).toBe(1);
    });

    it('is the same 401 for a token of the wrong shape, without asking the database', async () => {
      for (const header of [
        'Bearer cqr_short',
        `Bearer ${TOKEN}\u0000`,
        'Bearer ' + 'x'.repeat(300),
      ]) {
        await expect(service.authenticate(header, '10.0.0.2')).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      }
      expect(queries).toBe(0);
    });

    it('makes no more than one query however many refused calls come', async () => {
      for (let i = 0; i < 40; i += 1) {
        await service.authenticate(`Bearer ${newToken()}`, '10.0.0.2').catch(() => undefined);
      }
      expect(queries).toBe(1);
      // The right token still gets in, from the list in memory.
      await service.authenticate(`Bearer ${TOKEN}`, '10.0.0.2');
      expect(queries).toBe(1);
    });

    it('knows a change at once when the directory is told, and not before', async () => {
      await service.authenticate(`Bearer ${TOKEN}`, '10.0.0.2');
      runner = { ...runner, tokenHash: tokenFingerprint(OTHER_TOKEN) };
      await service.authenticate(`Bearer ${TOKEN}`, '10.0.0.2'); // still the list in memory
      const directory = (service as unknown as { directory: CloudRunnerDirectory }).directory;
      directory.invalidate();
      await expect(service.authenticate(`Bearer ${TOKEN}`, '10.0.0.2')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(service.authenticate(`Bearer ${OTHER_TOKEN}`, '10.0.0.2')).resolves.toBeTruthy();
    });

    it('counts failures of an IPv6 address by its /64', async () => {
      for (let i = 0; i < FAILURES_PER_MINUTE * 2; i += 1) {
        await service
          .authenticate(`Bearer ${newToken()}`, `2001:db8:1:2:${i.toString(16)}::1`)
          .catch(() => undefined);
      }
      const error = await service
        .authenticate(`Bearer ${newToken()}`, '2001:db8:1:2:ffff::9')
        .catch((e: unknown) => e);
      expect(status(error)).toBe(429);
    });

    it('logs the right token from another address, once a minute, never the token', async () => {
      const lines: string[] = [];
      (service as unknown as { logger: { warn: (m: string) => void } }).logger = {
        warn: (message: string) => lines.push(message),
      };
      for (let i = 0; i < 5; i += 1) {
        const error = await service
          .authenticate(`Bearer ${TOKEN}`, '10.0.0.77')
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(UnauthorizedException);
      }
      const own = lines.filter((line) => line.includes('runner r1'));
      expect(own).toHaveLength(1);
      expect(own[0]).toContain('10.0.0.77');
      expect(lines.join('\n')).not.toContain(TOKEN);
    });

    it("counts a machine's calls only once it is authenticated: 120 a minute, then 429", async () => {
      for (let i = 0; i < CALLS_PER_MINUTE; i += 1) {
        await service.authenticate(`Bearer ${TOKEN}`, '10.0.0.2');
      }
      const error = await service
        .authenticate(`Bearer ${TOKEN}`, '10.0.0.2')
        .catch((e: unknown) => e);
      expect(status(error)).toBe(429);
    });

    it("keeps the failures of an address apart: an app's guesses never use up the runner's allowance", async () => {
      // The apps leave through the machine's own address, so the flood comes from it too.
      for (let i = 0; i < FAILURES_PER_MINUTE * 3; i += 1) {
        await service.authenticate(`Bearer ${OTHER_TOKEN}`, '10.0.0.2').catch(() => undefined);
      }
      // The flood is now told to slow down (429), whatever it sends...
      const flood = await service
        .authenticate(`Bearer ${OTHER_TOKEN}`, '10.0.0.2')
        .catch((e: unknown) => e);
      expect(status(flood)).toBe(429);
      // ...but the runner, whose token is right, still gets in, with its full allowance.
      for (let i = 0; i < CALLS_PER_MINUTE; i += 1) {
        await expect(service.authenticate(`Bearer ${TOKEN}`, '10.0.0.2')).resolves.toEqual(runner);
      }
    });

    it('does not count failures of one address against another', async () => {
      for (let i = 0; i < FAILURES_PER_MINUTE * 2; i += 1) {
        await service.authenticate(`Bearer ${OTHER_TOKEN}`, '10.0.0.9').catch(() => undefined);
      }
      const error = await service
        .authenticate(`Bearer ${OTHER_TOKEN}`, '10.0.0.8')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('sync', () => {
    it('answers with the whole list that should exist, the test app as the spec defines it', async () => {
      const answer = await service.sync(runner, { instances: [] }, NOW);
      const artifact = testAppArtifact();
      expect(answer).toEqual({
        instances: [
          {
            id: ID,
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
    });

    it('stores the machine and only the last state of its own instances', async () => {
      await service.sync(
        runner,
        {
          version: '1.0.0',
          memoryFreeMb: 1000,
          diskFreeMb: 5000,
          error: 'Caddy is down',
          instances: [{ id: ID, state: 'running', restarts: 1, memoryBytes: 5_000_000 }],
        },
        NOW,
      );
      expect(stored?.runner).toMatchObject({
        lastSeenAt: NOW,
        version: '1.0.0',
        memoryFreeMb: 1000,
        diskFreeMb: 5000,
        error: 'Caddy is down',
        strayInstances: 0,
      });
      expect(stored?.updates).toHaveLength(1);
      expect(stored?.updates[0]).toMatchObject({
        id: ID,
        data: { state: 'RUNNING', restarts: 1, memoryBytes: 5_000_000n, notRunningSince: null },
      });
    });

    it('counts instances that are not in its list and stores nothing of them', async () => {
      await service.sync(
        runner,
        {
          instances: [
            { id: STRAY, state: 'running', output: 'x' },
            { id: STRAY, state: 'running' },
            { id: 'nope', state: 'running' },
          ],
        },
        NOW,
      );
      expect(stored?.runner.strayInstances).toBe(2); // the repeated one once, and the invalid one
      expect(stored?.updates).toEqual([]);
    });

    it('never refuses a sync for what the machine says of itself', async () => {
      await expect(
        service.sync(
          runner,
          {
            error: `bad\u0000${'\u202E'.repeat(10_000)}`,
            version: { evil: true },
            memoryFreeMb: 'lots',
            instances: [{ id: ID, state: 'crashed', output: '\uD800'.repeat(50_000), error: 7 }],
          },
          NOW,
        ),
      ).resolves.toHaveProperty('instances');
      expect(stored?.runner.error).toBe('bad');
      expect(stored?.updates[0]?.data.output).toBeNull();
    });

    it('stores nothing and answers 401 when the machine changed or was deleted meanwhile', async () => {
      accepted = false;
      await expect(service.sync(runner, { instances: [] }, NOW)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      gone = true;
      await expect(service.sync(runner, { instances: [] }, NOW)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('refuses only a body that is not an object', async () => {
      await expect(service.sync(runner, [1, 2], NOW)).rejects.toMatchObject({ status: 400 });
    });

    it('starts the clock again for an app that is not running when the machine comes back from a silence', async () => {
      lastSeenAt = new Date(NOW.getTime() - 3_600_000);
      await service.sync(runner, { instances: [{ id: ID, state: 'starting' }] }, NOW);
      expect(stored?.updates[0]?.data.notRunningSince).toEqual(NOW);
      // Without a silence the clock keeps its start.
      lastSeenAt = new Date(NOW.getTime() - 5_000);
      await service.sync(runner, { instances: [{ id: ID, state: 'starting' }] }, NOW);
      expect(stored?.updates[0]?.data.notRunningSince).toEqual(rows[0]?.notRunningSince);
    });

    it('no longer counts an app as running when the machine stops saying so', async () => {
      rows[0] = { ...rows[0]!, state: 'RUNNING', notRunningSince: null };
      await service.sync(runner, { instances: [] }, NOW);
      expect(stored?.updates).toEqual([
        {
          id: ID,
          data: { state: null, startedAt: null, memoryBytes: null, notRunningSince: NOW },
        },
      ]);
      // The next report without it leaves the clock where it started.
      rows[0] = { ...rows[0]!, state: null, notRunningSince: new Date(NOW.getTime() - 60_000) };
      await service.sync(runner, { instances: [] }, NOW);
      expect(stored?.updates).toEqual([]);
    });
  });

  describe('openArtifact', () => {
    it('is a 404 for an instance that is not in the machine list, and takes no place', async () => {
      await expect(service.openArtifact(runner, STRAY)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.openArtifact(runner, 'not-an-id')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(service.openArtifact({ ...runner, id: 'r2' }, ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      const file = await service.openArtifact(runner, ID);
      file.release();
    });

    it('is a 401, not a download, for a key revoked after the guard let the call pass', async () => {
      const stale = { ...runner };
      runner = { ...runner, tokenHash: tokenFingerprint(OTHER_TOKEN) };
      await expect(service.openArtifact(stale, ID)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('gives one download at a time per machine, and the place back when it is released', async () => {
      const first = await service.openArtifact(runner, ID);
      expect(first.size).toBe(testAppArtifact().bytes.length);
      const second = await service.openArtifact(runner, ID).catch((e: unknown) => e);
      expect(status(second)).toBe(429);
      first.release();
      const third = await service.openArtifact(runner, ID);
      third.release();
    });
  });
});
