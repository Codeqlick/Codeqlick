import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { CloudInstance } from '../../generated/prisma/client.js';
import type { ActivityService } from '../activity/activity.service.js';
import { placesLeft, CloudRunnersAdminService } from './cloud-runners-admin.service.js';
import { CloudRunnerDirectory } from './cloud-runner-directory.js';
import type { CloudRunnerWatchService } from './cloud-runner-watch.service.js';
import type { CloudRunnersRepository } from './cloud-runners.repository.js';

const admin = { id: 'a', name: 'Admin', email: 'a@x.test' } as unknown as AuthUser;
const instance = (kind = 'TEST_APP') => ({ id: 'i', kind }) as unknown as CloudInstance;

describe('placesLeft', () => {
  it('leaves seven apps and 4096 MB between them, 512 MB each', () => {
    expect(placesLeft([])).toBe(7);
    expect(placesLeft([1])).toBe(6);
    expect(placesLeft([1, 2, 3])).toBe(4);
    expect(placesLeft(Array.from({ length: 7 }, () => 0))).toBe(0);
    expect(placesLeft(Array.from({ length: 8 }, () => 0))).toBe(0);
    expect(placesLeft(Array.from({ length: 12 }, () => 0))).toBe(0);
  });
});

describe('CloudRunnersAdminService', () => {
  const build = (runner: object | null, decide?: 'created' | 'exists' | 'full') => {
    const record = vi.fn(() => Promise.resolve());
    const repository = {
      find: () => Promise.resolve(runner),
      addInstance: vi.fn(
        (_id: string, _kind: string, _now: Date, check: (e: CloudInstance[]) => string) =>
          Promise.resolve(decide ?? check([])),
      ),
      deleteInstances: vi.fn(() => Promise.resolve({ count: 0 })),
      delete: vi.fn(() => Promise.resolve()),
    };
    const service = new CloudRunnersAdminService(
      repository as unknown as CloudRunnersRepository,
      { state: () => 'ok' } as unknown as CloudRunnerWatchService,
      { record } as unknown as ActivityService,
      { invalidate: vi.fn() } as unknown as CloudRunnerDirectory,
    );
    return { service, repository, record };
  };
  const runner = (instances: CloudInstance[] = []) => ({
    id: 'r1',
    name: 'Owner',
    machine: 'OWNER',
    address: '10.0.0.2',
    tokenHash: 'a'.repeat(64),
    createdAt: new Date(),
    instances,
  });

  it('is a 409 to start the test app when it is already there or no place is left', async () => {
    await expect(
      build(runner([instance()]), 'exists').service.startTestApp(admin, 'r1'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(build(runner(), 'full').service.startTestApp(admin, 'r1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('decides inside the lock: it exists, or there is no place, or it may be added', async () => {
    const { service, repository } = build(runner());
    await service.startTestApp(admin, 'r1');
    const decide = repository.addInstance.mock.calls[0]![3];
    expect(decide([instance()])).toBe('exists');
    expect(decide(Array.from({ length: 7 }, () => instance('OTHER')))).toBe('full');
    expect(decide([])).toBe('ok');
  });

  it('is a 404 for a machine or a test app that is not there', async () => {
    await expect(build(null).service.startTestApp(admin, 'x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(build(runner()).service.stopTestApp(admin, 'r1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('is a 409 to delete a machine that still has apps', async () => {
    const { service, repository } = build(runner([instance()]));
    await expect(service.remove(admin, 'r1')).rejects.toBeInstanceOf(ConflictException);
    expect(repository.delete).not.toHaveBeenCalled();
  });

  it('records what it does in the activity log, without the fingerprint', async () => {
    const { service, record } = build(runner());
    await service.remove(admin, 'r1');
    expect(record).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({ action: 'cloud.runner_deleted', targetLabel: 'Owner' }),
    );
    expect(JSON.stringify(record.mock.calls)).not.toContain('a'.repeat(64));
  });

  it('tells the directory only after the write, so a call in between never reloads the old rows', async () => {
    let rows = [{ id: 'r1', tokenHash: 'old', address: '10.0.0.2' }];
    let finishWrite: () => void = () => undefined;
    const repository = {
      find: () => Promise.resolve(runner()),
      trusted: () => Promise.resolve(rows),
      update: () =>
        new Promise((resolve) => {
          finishWrite = () => {
            rows = [{ id: 'r1', tokenHash: 'new', address: '10.0.0.2' }];
            resolve({ ...runner(), name: 'Owner' });
          };
        }),
    };
    const directory = new CloudRunnerDirectory(repository as unknown as CloudRunnersRepository);
    const service = new CloudRunnersAdminService(
      repository as unknown as CloudRunnersRepository,
      { state: () => 'ok' } as unknown as CloudRunnerWatchService,
      { record: vi.fn() } as unknown as ActivityService,
      directory,
    );
    expect((await directory.find('old'))?.id).toBe('r1');
    const change = service.update(admin, 'r1', { fingerprint: 'f'.repeat(64) });
    await Promise.resolve();
    // The change has started and the write has not ended: the list in memory is still the old
    // one, and it stays so (an invalidation here would have it read the old rows again).
    expect((await directory.find('old'))?.id).toBe('r1');
    expect(await directory.find('new')).toBeUndefined();
    finishWrite();
    await change;
    expect(await directory.find('old')).toBeUndefined();
    expect((await directory.find('new'))?.id).toBe('r1');
  });
});
