import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Readable } from 'node:stream';
import type { CloudInstance, CloudInstanceState, Prisma } from '../../generated/prisma/client.js';
import {
  CALLS_PER_MINUTE,
  DOWNLOAD_MAX_MS,
  DownloadSlots,
  FAILURES_PER_MINUTE,
  WindowCounter,
} from './cloud-runner-limits.js';
import { CloudRunnerDirectory, type RunnerIdentity } from './cloud-runner-directory.js';
import {
  cleanReport,
  failureKey,
  normaliseAddress,
  tokenFingerprint,
} from './cloud-runner-report.js';
import { RUNNER_SILENT_MS } from './cloud-runner-watch.js';
import { CloudRunnersRepository, type InstanceUpdate } from './cloud-runners.repository.js';
import { TEST_APP_DEFINITION, testAppArtifact } from './cloud-test-app.js';

/** What the API tells a runner to run. */
export interface RunnerInstanceOrder {
  id: string;
  host: string;
  nodeVersion: string;
  startCommand: string;
  healthPath: string;
  memoryMb: number;
  cpus: number;
  pids: number;
  env: Record<string, string>;
  artifact: { sha256: string; bytes: number };
}

export interface RunnerSyncAnswer {
  instances: RunnerInstanceOrder[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The token's exact shape: `cqr_` and base64url or hex. Anything else costs no query. */
const BEARER = /^Bearer (cqr_[A-Za-z0-9_-]{32,128})$/;

/** What a runner is told to run for an instance of the API's own. */
export function orderFor(instance: Pick<CloudInstance, 'id' | 'kind'>): RunnerInstanceOrder {
  const artifact = testAppArtifact();
  return {
    id: instance.id,
    ...TEST_APP_DEFINITION,
    env: { ...TEST_APP_DEFINITION.env },
    artifact: { sha256: artifact.sha256, bytes: artifact.bytes.length },
  };
}

const STATE_OF = {
  preparing: 'PREPARING',
  starting: 'STARTING',
  running: 'RUNNING',
  crashed: 'CRASHED',
  failed: 'FAILED',
  stopping: 'STOPPING',
} as const satisfies Record<string, CloudInstanceState>;

/**
 * The runner's two routes (architecture 8.5, slice 2): who calls, what it reports and what it is
 * told to run. A runner's token is treated as something an attacker may have.
 */
@Injectable()
export class CloudRunnersService {
  private readonly logger = new Logger(CloudRunnersService.name);
  private readonly calls = new WindowCounter(CALLS_PER_MINUTE);
  private readonly failures = new WindowCounter(FAILURES_PER_MINUTE);
  private readonly downloads = new DownloadSlots();
  private readonly mismatches = new WindowCounter(1);
  private lastRefusalLog = 0;
  /** The longest a download may take; a test shortens it. */
  downloadMaxMs = DOWNLOAD_MAX_MS;

  constructor(
    private readonly repository: CloudRunnersRepository,
    private readonly directory: CloudRunnerDirectory,
  ) {}

  /**
   * The machine that calls, or the same `401` for anything wrong: an unknown token, a revoked one,
   * the right token from another address. Calls are counted only after this succeeds, per machine;
   * failures count apart, per address, so an app that floods the route with guesses can neither
   * use up the runner's allowance nor stop the runner (whose token is right) from getting in.
   */
  async authenticate(
    authorization: string | undefined,
    ip: string | undefined,
  ): Promise<RunnerIdentity> {
    const address = normaliseAddress(ip);
    const token = BEARER.exec(authorization ?? '')?.[1];
    const runner = token ? await this.directory.find(tokenFingerprint(token)) : undefined;
    if (!runner || !address) return this.refuse(address ?? 'unknown');
    if (runner.address !== address) {
      // The right token from another address: the key may have left the machine. Said once a
      // minute, with the machine's id and the address, never the token.
      if (this.mismatches.hit(runner.id)) {
        this.logger.warn(`The token of runner ${runner.id} was used from ${address}`);
      }
      return this.refuse(address);
    }
    if (!this.calls.hit(runner.id)) {
      throw new HttpException(
        'Too many calls: try again in a minute',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return runner;
  }

  private refuse(address: string): never {
    // Past the limit, a refused call is told to slow down; never says why it was refused.
    if (!this.failures.hit(failureKey(address))) {
      throw new HttpException(
        'Too many calls: try again in a minute',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const now = Date.now();
    if (now - this.lastRefusalLog >= 60_000) {
      this.lastRefusalLog = now;
      this.logger.warn('A call to the runner routes was refused');
    }
    throw new UnauthorizedException('Unauthorized');
  }

  /**
   * Stores what the runner reports and answers with the list that should exist. A sync is never
   * refused for what the machine says (only for a body that is not an object).
   */
  async sync(runner: RunnerIdentity, body: unknown, now = new Date()): Promise<RunnerSyncAnswer> {
    const report = cleanReport(body, now);
    if (!report) throw new BadRequestException('The report must be a JSON object');
    const state = await this.repository.syncState(runner.id);
    if (!state) throw new UnauthorizedException('Unauthorized');
    const rows = state.instances;
    const lastSeenAt = state.lastSeenAt;
    const byId = new Map(rows.map((row) => [row.id, row]));
    // After a silence the clocks start again: the time the machine couldn't be asked doesn't count.
    const resumed = !lastSeenAt || now.getTime() - lastSeenAt.getTime() >= RUNNER_SILENT_MS;
    const reported = new Map(report.instances.map((entry) => [entry.id, entry]));
    const stray =
      report.invalidEntries + report.instances.filter((entry) => !byId.has(entry.id)).length;

    const updates: InstanceUpdate[] = [];
    for (const row of rows) {
      const entry = reported.get(row.id);
      if (entry?.state) {
        const running = entry.state === 'running';
        updates.push({
          id: row.id,
          data: {
            state: STATE_OF[entry.state],
            restarts: entry.restarts,
            startedAt: entry.startedAt,
            memoryBytes: entry.memoryBytes === null ? null : BigInt(entry.memoryBytes),
            exitCode: entry.exitCode,
            error: entry.error,
            output: entry.output,
            reportedAt: now,
            notRunningSince: running ? null : resumed ? now : (row.notRunningSince ?? now),
          },
        });
      } else if (!row.notRunningSince) {
        // It was running and the machine no longer says so: not running until it does.
        updates.push({
          id: row.id,
          data: { state: null, startedAt: null, memoryBytes: null, notRunningSince: now },
        });
      } else if (resumed) {
        updates.push({ id: row.id, data: { notRunningSince: now } });
      }
    }
    const machine: Prisma.CloudRunnerUncheckedUpdateManyInput = {
      lastSeenAt: now,
      version: report.version,
      memoryFreeMb: report.memoryFreeMb,
      diskFreeMb: report.diskFreeMb,
      error: report.error,
      strayInstances: stray,
    };
    // The machine may have been changed or deleted since it was authenticated: then nothing is stored.
    if (!(await this.repository.storeSync(runner, machine, updates))) {
      throw new UnauthorizedException('Unauthorized');
    }
    return { instances: rows.map(orderFor) };
  }

  /**
   * An artifact of this machine's list, with the place taken for it: one download at a time per
   * machine. The caller frees the place when the connection ends.
   */
  async openArtifact(
    runner: RunnerIdentity,
    id: string,
  ): Promise<{ size: number; stream: Readable; release: () => void }> {
    if (!UUID.test(id)) throw new NotFoundException('Not found');
    // With the token and address it was authenticated with, as a sync is stored: a key revoked
    // after the guard let it pass gets nothing.
    const { revoked, instance } = await this.repository.instanceFor(runner, id.toLowerCase());
    if (revoked) throw new UnauthorizedException('Unauthorized');
    if (!instance) throw new NotFoundException('Not found');
    const release = this.downloads.acquire(runner.id);
    if (!release) {
      throw new HttpException('Another download is in progress', HttpStatus.TOO_MANY_REQUESTS);
    }
    try {
      return { ...this.artifactStream(instance), release };
    } catch (error) {
      release();
      throw error;
    }
  }

  /** The archive of an instance as a stream (the test app's, made by the API itself). */
  artifactStream(_instance: CloudInstance): { size: number; stream: Readable } {
    const artifact = testAppArtifact();
    return {
      size: artifact.bytes.length,
      stream: Readable.from([artifact.bytes], { objectMode: false }),
    };
  }
}
