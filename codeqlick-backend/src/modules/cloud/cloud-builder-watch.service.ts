import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { MailService } from '../mail/mail.service.js';
import {
  builderProblem,
  builderState,
  type BuilderProblem,
  type BuilderReading,
  type BuilderState,
  WAITING_MS,
} from './cloud-builder-watch.js';
import { CloudBuildsRepository } from './cloud-builds.repository.js';
import { cloudBuilderEmail } from './cloud-emails.js';

export interface BuilderReport {
  state: BuilderState;
  lastSeenAt: string | null;
  queued: number;
  running: number;
  oldestWaitingAt: string | null;
}

const CHECK_MS = 60_000;

/** Tells the team when Cloud's build server stops (architecture 4.13, decision 167). */
@Injectable()
export class CloudBuilderWatchService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CloudBuilderWatchService.name);
  private startedAt = new Date();
  private lastSeenAt: Date | null = null;
  /** The problem the team knows of; null while all is well. */
  private alerted: BuilderProblem | null = null;
  private timer?: NodeJS.Timeout;
  private checking = false;

  constructor(
    private readonly builds: CloudBuildsRepository,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    this.startedAt = new Date();
    if (this.config.isTest || !this.config.cloudBuilderToken) return;
    this.timer = setInterval(() => void this.check(), CHECK_MS).unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** An agent made an authenticated call. */
  seen(now = new Date()): void {
    this.lastSeenAt = now;
  }

  private async read(now: Date): Promise<BuilderReading & { queued: number; running: number }> {
    const queue = await this.builds.queue(new Date(now.getTime() - WAITING_MS));
    return { ...queue, now, startedAt: this.startedAt, lastSeenAt: this.lastSeenAt };
  }

  async report(now = new Date()): Promise<BuilderReport> {
    const reading = await this.read(now);
    return {
      state: this.config.cloudBuilderToken ? builderState(reading) : 'off',
      lastSeenAt: reading.lastSeenAt?.toISOString() ?? null,
      queued: reading.queued,
      running: reading.running,
      oldestWaitingAt: reading.oldestWaitingAt?.toISOString() ?? null,
    };
  }

  /** Emails a problem once, and once more when none is left. Never throws. */
  async check(now = new Date()): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const reading = await this.read(now);
      const problem = builderProblem(reading);
      if (problem === this.alerted) return;
      if (problem === 'waiting' && this.alerted === 'silent') {
        // The agent is back with a long queue: not news, and a new silence will be.
        this.alerted = problem;
        return;
      }
      if (problem) this.logger.error(`Cloud's build server: ${problem}`);
      await this.mail.send(
        cloudBuilderEmail({
          to: this.config.leadsNotifyTo,
          problem,
          lastSeenAt: reading.lastSeenAt,
          queued: reading.queued,
          oldestWaitingAt: reading.oldestWaitingAt,
          adminUrl: `${this.config.siteUrl}/es/admin/cloud`,
          siteUrl: this.config.siteUrl,
        }),
      );
      // Only once it is sent: a failed email is tried again the next minute.
      this.alerted = problem;
    } catch (error) {
      this.logger.error(`The build server's check failed: ${String(error)}`);
    } finally {
      this.checking = false;
    }
  }
}
