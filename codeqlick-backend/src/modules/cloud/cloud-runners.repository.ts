import { Injectable } from '@nestjs/common';
import type {
  CloudInstance,
  CloudInstanceKind,
  CloudRunner,
  CloudRunnerMachine,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export type RunnerWithInstances = CloudRunner & { instances: CloudInstance[] };

const withInstances = { instances: { orderBy: { createdAt: 'asc' as const } } };

export interface InstanceUpdate {
  id: string;
  data: Prisma.CloudInstanceUpdateManyMutationInput;
}

@Injectable()
export class CloudRunnersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The trusted machines: their id, token's SHA-256 and address. */
  async trusted(): Promise<Array<{ id: string; tokenHash: string; address: string }>> {
    const rows = await this.prisma.cloudRunner.findMany({
      where: { tokenHash: { not: null } },
      select: { id: true, tokenHash: true, address: true },
    });
    return rows.flatMap((row) =>
      row.tokenHash === null
        ? []
        : [{ id: row.id, tokenHash: row.tokenHash, address: row.address }],
    );
  }

  /** What a sync needs of a machine, or null when it is gone. */
  syncState(id: string): Promise<{ lastSeenAt: Date | null; instances: CloudInstance[] } | null> {
    return this.prisma.cloudRunner.findUnique({
      where: { id },
      select: {
        lastSeenAt: true,
        instances: { orderBy: { createdAt: 'asc' } },
      },
    });
  }

  list(): Promise<RunnerWithInstances[]> {
    return this.prisma.cloudRunner.findMany({
      orderBy: { createdAt: 'asc' },
      include: withInstances,
    });
  }

  find(id: string): Promise<RunnerWithInstances | null> {
    return this.prisma.cloudRunner.findUnique({ where: { id }, include: withInstances });
  }

  create(data: {
    name: string;
    machine: CloudRunnerMachine;
    address: string;
    tokenHash: string;
    now: Date;
  }): Promise<RunnerWithInstances> {
    return this.prisma.cloudRunner.create({
      data: {
        name: data.name,
        machine: data.machine,
        address: data.address,
        tokenHash: data.tokenHash,
        trustedAt: data.now,
      },
      include: withInstances,
    });
  }

  update(id: string, data: Prisma.CloudRunnerUpdateInput): Promise<RunnerWithInstances> {
    return this.prisma.cloudRunner.update({ where: { id }, data, include: withInstances });
  }

  delete(id: string): Promise<unknown> {
    return this.prisma.cloudRunner.delete({ where: { id } });
  }

  /**
   * An instance of the machine's list, looked up with the token and address the machine was
   * authenticated with: `revoked` when it has changed or is gone since.
   */
  async instanceFor(
    runner: { id: string; tokenHash: string; address: string },
    id: string,
  ): Promise<{ revoked: boolean; instance: CloudInstance | null }> {
    const found = await this.prisma.cloudRunner.findFirst({
      where: { id: runner.id, tokenHash: runner.tokenHash, address: runner.address },
      select: { instances: { where: { id } } },
    });
    return { revoked: found === null, instance: found?.instances[0] ?? null };
  }

  /**
   * Adds an instance if `decide` allows it for the machine's current ones, with the machine's row
   * locked so that two requests can't both take the last place.
   */
  addInstance(
    runnerId: string,
    kind: CloudInstanceKind,
    now: Date,
    decide: (existing: CloudInstance[]) => 'ok' | 'exists' | 'full',
  ): Promise<'created' | 'exists' | 'full'> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM cloud_runners WHERE id = ${runnerId}::uuid FOR UPDATE`;
      const existing = await tx.cloudInstance.findMany({ where: { runnerId } });
      const verdict = decide(existing);
      if (verdict !== 'ok') return verdict;
      await tx.cloudInstance.create({ data: { runnerId, kind, notRunningSince: now } });
      return 'created';
    });
  }

  deleteInstances(runnerId: string, kind: CloudInstanceKind): Promise<{ count: number }> {
    return this.prisma.cloudInstance.deleteMany({ where: { runnerId, kind } });
  }

  /**
   * Stores one sync, in one transaction, only while the machine still has the token and address
   * it was authenticated with. False (and nothing stored) when it has not, or is gone.
   */
  storeSync(
    runner: { id: string; tokenHash: string; address: string },
    machine: Prisma.CloudRunnerUncheckedUpdateManyInput,
    updates: InstanceUpdate[],
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.cloudRunner.updateMany({
        where: { id: runner.id, tokenHash: runner.tokenHash, address: runner.address },
        data: machine,
      });
      if (count === 0) return false;
      for (const update of updates) {
        // Also filtered by the machine: a row of another machine is never touched.
        await tx.cloudInstance.updateMany({
          where: { id: update.id, runnerId: runner.id },
          data: update.data,
        });
      }
      return true;
    });
  }

  /** What the team has been told. `emailedAt` only when an email went out. */
  setAnnounced(id: string, announced: string | null, emailedAt?: Date): Promise<unknown> {
    return this.prisma.cloudRunner.update({
      where: { id },
      data: { announced, ...(emailedAt ? { lastEmailAt: emailedAt } : {}) },
    });
  }
}
