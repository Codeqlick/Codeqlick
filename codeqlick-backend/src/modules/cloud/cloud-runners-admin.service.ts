import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { isUniqueViolation } from '../../common/prisma-errors.js';
import type { CloudInstance } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import type { RunnerCreateInput, RunnerUpdateInput } from './cloud.schemas.js';
import type { RunnerState } from './cloud-runner-watch.js';
import { CloudRunnerDirectory } from './cloud-runner-directory.js';
import { CloudRunnerWatchService } from './cloud-runner-watch.service.js';
import { CloudRunnersRepository, type RunnerWithInstances } from './cloud-runners.repository.js';
import { TEST_APP_DEFINITION } from './cloud-test-app.js';

/** The runner holds eight containers, one of them always kept for a release (architecture 8.5). */
export const MACHINE_MAX_INSTANCES = 7;
export const MACHINE_MAX_MEMORY_MB = 4096;

export interface RunnerInstanceView {
  id: string;
  testApp: boolean;
  /** Lowercase, as the runner says it; null until it has reported. */
  state: 'preparing' | 'starting' | 'running' | 'crashed' | 'failed' | 'stopping' | null;
  restarts: number | null;
  startedAt: string | null;
  memoryBytes: number | null;
  exitCode: number | null;
  error: string | null;
  output: string | null;
  reportedAt: string | null;
}

export interface RunnerView {
  id: string;
  name: string;
  machine: 'OWNER' | 'USERS';
  address: string;
  trusted: boolean;
  state: RunnerState;
  lastSeenAt: string | null;
  version: string | null;
  memoryFreeMb: number | null;
  diskFreeMb: number | null;
  error: string | null;
  strayInstances: number;
  /** How many more apps of the test app's size fit. */
  places: number;
  instances: RunnerInstanceView[];
  createdAt: string;
}

function instanceView(instance: CloudInstance): RunnerInstanceView {
  return {
    id: instance.id,
    testApp: instance.kind === 'TEST_APP',
    state: instance.state ? (instance.state.toLowerCase() as RunnerInstanceView['state']) : null,
    restarts: instance.restarts,
    startedAt: instance.startedAt?.toISOString() ?? null,
    memoryBytes: instance.memoryBytes === null ? null : Number(instance.memoryBytes),
    exitCode: instance.exitCode,
    error: instance.error,
    output: instance.output,
    reportedAt: instance.reportedAt?.toISOString() ?? null,
  };
}

/** How many more apps fit: seven (the eighth place is for releases) and 4096 MB between them. */
export function placesLeft(instances: unknown[]): number {
  const used = instances.length;
  const byCount = MACHINE_MAX_INSTANCES - used;
  const byMemory = Math.floor(
    (MACHINE_MAX_MEMORY_MB - used * TEST_APP_DEFINITION.memoryMb) / TEST_APP_DEFINITION.memoryMb,
  );
  return Math.max(0, Math.min(byCount, byMemory));
}

/** Admin → Cloud → "Apps' machines" (architecture 8.5, slice 2). */
@Injectable()
export class CloudRunnersAdminService {
  constructor(
    private readonly repository: CloudRunnersRepository,
    private readonly watch: CloudRunnerWatchService,
    private readonly activity: ActivityService,
    private readonly directory: CloudRunnerDirectory,
  ) {}

  private view(runner: RunnerWithInstances): RunnerView {
    return {
      id: runner.id,
      name: runner.name,
      machine: runner.machine,
      address: runner.address,
      trusted: runner.tokenHash !== null,
      state: this.watch.state(runner),
      lastSeenAt: runner.lastSeenAt?.toISOString() ?? null,
      version: runner.version,
      memoryFreeMb: runner.memoryFreeMb,
      diskFreeMb: runner.diskFreeMb,
      error: runner.error,
      strayInstances: runner.strayInstances,
      places: placesLeft(runner.instances),
      instances: runner.instances.map(instanceView),
      createdAt: runner.createdAt.toISOString(),
    };
  }

  private async get(id: string): Promise<RunnerWithInstances> {
    const runner = await this.repository.find(id);
    if (!runner) throw new NotFoundException('Machine not found');
    return runner;
  }

  async list(): Promise<RunnerView[]> {
    return (await this.repository.list()).map((runner) => this.view(runner));
  }

  async create(admin: AuthUser, input: RunnerCreateInput): Promise<RunnerView> {
    try {
      const runner = await this.repository.create({
        name: input.name,
        machine: input.machine,
        address: input.address,
        tokenHash: input.fingerprint,
        now: new Date(),
      });
      await this.activity.record(admin, {
        action: 'cloud.runner_added',
        targetId: runner.id,
        targetLabel: runner.name,
        details: { machine: runner.machine, address: runner.address },
      });
      return this.view(runner);
    } catch (error) {
      throw this.conflict(error);
    } finally {
      // After the write, never before: a call in between would read the old rows again.
      this.directory.invalidate();
    }
  }

  async update(admin: AuthUser, id: string, input: RunnerUpdateInput): Promise<RunnerView> {
    const before = await this.get(id);
    const data: Parameters<CloudRunnersRepository['update']>[1] = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.address !== undefined) data.address = input.address;
    if (input.fingerprint === null) {
      data.tokenHash = null;
      data.trustedAt = null;
      data.announced = null;
    } else if (input.fingerprint !== undefined) {
      data.tokenHash = input.fingerprint;
      data.trustedAt = new Date();
      // A new key: the machine has not called with it yet.
      data.lastSeenAt = null;
    }
    try {
      const runner = await this.repository.update(id, data);
      await this.activity.record(admin, {
        action: input.fingerprint === null ? 'cloud.runner_untrusted' : 'cloud.runner_updated',
        targetId: id,
        targetLabel: runner.name,
        details: {
          changed: Object.keys(input),
          ...(input.address !== undefined ? { address: runner.address } : {}),
          ...(input.name !== undefined ? { from: before.name } : {}),
        },
      });
      return this.view(runner);
    } catch (error) {
      throw this.conflict(error);
    } finally {
      // After the write, never before: a call in between would read the old rows again.
      this.directory.invalidate();
    }
  }

  async remove(admin: AuthUser, id: string): Promise<void> {
    const runner = await this.get(id);
    if (runner.instances.length > 0) {
      throw new ConflictException('The machine still has apps: stop them first');
    }
    try {
      await this.repository.delete(id);
    } catch (error) {
      // An app was added in between: the foreign key refuses.
      if (
        typeof error === 'object' &&
        error !== null &&
        (error as { code?: unknown }).code === 'P2003'
      ) {
        throw new ConflictException('The machine still has apps: stop them first');
      }
      throw error;
    } finally {
      this.directory.invalidate();
    }
    await this.activity.record(admin, {
      action: 'cloud.runner_deleted',
      targetId: id,
      targetLabel: runner.name,
    });
  }

  async startTestApp(admin: AuthUser, id: string): Promise<RunnerView> {
    const runner = await this.get(id);
    // Each start is a new instance with a new id.
    const outcome = await this.repository.addInstance(id, 'TEST_APP', new Date(), (existing) =>
      existing.some((instance) => instance.kind === 'TEST_APP')
        ? 'exists'
        : placesLeft(existing) < 1
          ? 'full'
          : 'ok',
    );
    if (outcome === 'exists') throw new ConflictException('The test app is already there');
    if (outcome === 'full') throw new ConflictException('The machine has no place left');
    await this.activity.record(admin, {
      action: 'cloud.test_app_started',
      targetId: id,
      targetLabel: runner.name,
    });
    return this.view(await this.get(id));
  }

  async stopTestApp(admin: AuthUser, id: string): Promise<void> {
    const runner = await this.get(id);
    const { count } = await this.repository.deleteInstances(id, 'TEST_APP');
    if (count === 0) throw new NotFoundException('The test app is not there');
    await this.activity.record(admin, {
      action: 'cloud.test_app_stopped',
      targetId: id,
      targetLabel: runner.name,
    });
  }

  private conflict(error: unknown): unknown {
    return isUniqueViolation(error)
      ? new ConflictException('That machine, address or fingerprint already exists')
      : error;
  }
}
