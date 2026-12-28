import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { MailService } from '../mail/mail.service.js';
import {
  builderProblems,
  builderState,
  type BuilderProblem,
  type BuilderReading,
  type BuilderState,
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
  /** The problems already emailed; empty while all is well. */
  private readonly alerted = new Set<BuilderProblem>();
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
    const queue = await this.builds.queue();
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
      const problems = builderProblems(reading);
      const isNew = problems.some((problem) => !this.alerted.has(problem));
      if (!isNew && (problems.length > 0 || this.alerted.size === 0)) {
        // One of two is over: it is told again if it comes back, and the end once both are.
        for (const old of this.alerted) if (!problems.includes(old)) this.alerted.delete(old);
        return;
      }
      if (isNew) this.logger.error(`Cloud's build server: ${problems.join(', ')}`);
      await this.mail.send(
        cloudBuilderEmail({
          to: this.config.leadsNotifyTo,
          problems,
          lastSeenAt: reading.lastSeenAt,
          queued: reading.queued,
          oldestWaitingAt: reading.oldestWaitingAt,
          adminUrl: `${this.config.siteUrl}/es/admin/cloud`,
          siteUrl: this.config.siteUrl,
        }),
      );
      // Only once it is sent: a failed email is tried again the next minute.
      this.alerted.clear();
      for (const problem of problems) this.alerted.add(problem);
    } catch (error) {
      this.logger.error(`The build server's check failed: ${String(error)}`);
    } finally {
      this.checking = false;
    }
  }
}
