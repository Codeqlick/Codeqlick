import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { MailService } from '../mail/mail.service.js';
import { cloudRunnerEmail } from './cloud-emails.js';
import {
  instancesDown,
  isWell,
  MIN_EMAIL_GAP_MS,
  runnerProblem,
  runnerState,
  type RunnerProblem,
  type RunnerReading,
  type RunnerState,
} from './cloud-runner-watch.js';
import { CloudRunnersRepository, type RunnerWithInstances } from './cloud-runners.repository.js';

const CHECK_MS = 60_000;

/** Tells the team when an apps' machine stops or its apps don't run (architecture 8.5, slice 2). */
@Injectable()
export class CloudRunnerWatchService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CloudRunnerWatchService.name);
  private startedAt = new Date();
  private timer?: NodeJS.Timeout;
  private checking = false;

  constructor(
    private readonly runners: CloudRunnersRepository,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    this.startedAt = new Date();
    if (this.config.isTest) return;
    this.timer = setInterval(() => void this.check(), CHECK_MS).unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** What is read of a machine: the time without the API doesn't count (`startedAt`). */
  reading(runner: RunnerWithInstances, now: Date): RunnerReading {
    return {
      now,
      apiStartedAt: this.startedAt,
      trusted: runner.tokenHash !== null,
      trustedAt: runner.trustedAt ?? runner.createdAt,
      lastSeenAt: runner.lastSeenAt,
      instances: runner.instances.map((instance) => ({
        running: instance.state === 'RUNNING',
        notRunningSince: instance.notRunningSince ?? instance.createdAt,
      })),
    };
  }

  state(runner: RunnerWithInstances, now = new Date()): RunnerState {
    return runnerState(this.reading(runner, now));
  }

  /** Emails each machine's problem once, and once more when it is over. Never throws. */
  async check(now = new Date()): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      for (const runner of await this.runners.list()) {
        try {
          await this.checkOne(runner, now);
        } catch (error) {
          this.logger.error(`The check of an apps' machine failed: ${String(error)}`);
        }
      }
    } catch (error) {
      this.logger.error(`The check of the apps' machines failed: ${String(error)}`);
    } finally {
      this.checking = false;
    }
  }

  private async checkOne(runner: RunnerWithInstances, now: Date): Promise<void> {
    const reading = this.reading(runner, now);
    const problem: RunnerProblem | null = runnerProblem(reading);
    const announced = runner.announced as RunnerProblem | null;
    if (!reading.trusted) {
      // No longer trusted: nobody is waiting for it, so what was announced is dropped quietly.
      if (announced) await this.runners.setAnnounced(runner.id, null);
      return;
    }
    if (problem === announced) return;
    // "Solved" is said only when the machine has called, isn't silent and all its apps run: a
    // problem hidden by the API's start, a new key that hasn't been used or a new app that hasn't
    // started yet are not a solution.
    if (!problem && !isWell(reading)) return;
    // One email per machine in 30 minutes. What was announced stays, so the state that matters
    // is sent as soon as the gap is over.
    // A silence is worse than apps that don't run: it is never held back for that one.
    const worse = problem === 'silent' && announced === 'instances';
    if (
      !worse &&
      runner.lastEmailAt &&
      now.getTime() - runner.lastEmailAt.getTime() < MIN_EMAIL_GAP_MS
    ) {
      return;
    }
    if (problem) this.logger.error(`An apps' machine: ${problem}`);
    await this.mail.send(
      cloudRunnerEmail({
        to: this.config.leadsNotifyTo,
        problem,
        name: runner.name,
        lastSeenAt: runner.lastSeenAt,
        instancesDown: instancesDown(reading),
        adminUrl: `${this.config.siteUrl}/es/admin/cloud`,
        siteUrl: this.config.siteUrl,
      }),
    );
    // Only once it is sent: a failed email is tried again the next minute.
    await this.runners.setAnnounced(runner.id, problem, now);
  }
}
