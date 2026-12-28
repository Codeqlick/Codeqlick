import { createHmac, timingSafeEqual } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { posix } from 'node:path';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { toApiLocale } from '../../common/schemas/common.schemas.js';
import { pageToSkipTake, paginate, type Paginated } from '../../common/types/paginated.js';
import type { CloudBuild, CloudBuildTrigger } from '../../generated/prisma/client.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { SecretBox } from '../auth/secret-box.js';
import { MailService } from '../mail/mail.service.js';
import type { CloudCtx } from './cloud-caller.js';
import { cloudRebuildOffEmail } from './cloud-emails.js';
import { buildEnvRows } from './cloud-env.js';
import { madridMonth } from './cloud-form-fields.js';
import { CLOUD_PLANS } from './cloud-plans.js';
import { commentBody, shouldCheckPreview, type PreviewCheck } from './cloud-preview-check.js';
import { CloudProjectsService, type ProjectView } from './cloud-projects.service.js';
import { BundleError } from './cloud.storage.js';
import { parseDotenv, type DotenvError } from './cloud-dotenv.js';
import { keptAsPreview, LOCKED_BUILD_LOG_LINE } from './cloud-production-lock.js';
import { nextRebuild, REBUILD_MAX_FAILURES } from './cloud-rebuild-schedule.js';
import type {
  EnvImportInput,
  DetectQuery,
  EnvVarInput,
  FinishInput,
  GitSettingsInput,
  LinkInstallationInput,
  RebuildScheduleInput,
} from './cloud.schemas.js';
import { cacheKey } from './cloud-build-cache.js';
import { CloudDiskService } from './cloud-disk.service.js';
import {
  detectSettings,
  frameworkOf,
  MAX_DETECT_FILE_BYTES,
  nextConfigFile,
  type DetectedSettings,
} from './cloud-detect.js';
import { CloudBuilderWatchService } from './cloud-builder-watch.service.js';
import {
  CloudBuildsRepository,
  type BuildWithProject,
  type EnvImportOutcome,
  REBUILD_OFF,
} from './cloud-builds.repository.js';
import { CloudAuditsService } from './cloud-audits.service.js';
import { CloudNotificationsService } from './cloud-notifications.service.js';
import { CloudTeamsService } from './cloud-teams.service.js';
import { GithubClient, GithubError } from './github.client.js';
import { changesRoot, pushChangedFiles } from './cloud-changes.js';

/** The most line errors an import answers with. */
const IMPORT_ERRORS_MAX = 100;

/**
 * A refused import: `400` with each line's problem (never a value). The problem details filter
 * answers any error list with the detail "Validation failed", so that is the message here too.
 */
function importRefused(errors: DotenvError[]): BadRequestException {
  return new BadRequestException({
    message: 'Validation failed',
    errors: errors.slice(0, IMPORT_ERRORS_MAX).map((e) => ({ path: 'content', ...e })),
  });
}

function overLimit(entry: { line: number; key: string }, limit: number): DotenvError {
  return { line: entry.line, key: entry.key, message: `A project has at most ${limit} variables` };
}

export interface BuildView {
  id: string;
  number: number;
  trigger: 'push' | 'pull_request' | 'manual' | 'hook' | 'schedule';
  /** The deploy hook's name, for builds it started (kept after the hook is deleted). */
  hookName: string | null;
  target: 'preview' | 'production';
  branch: string;
  commit: string;
  commitMessage: string | null;
  author: string | null;
  pullRequest: number | null;
  status: CloudBuild['status'];
  error: string | null;
  deploymentId: string | null;
  noCache: boolean;
  /** The preview's website check (decision 69). */
  audit: { id: string; score: number } | null;
  /** A production build deployed while production was locked after a rollback (architecture 4.13). */
  keptAsPreview: boolean;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
}

/** What a build needs to know of its project to be queued. */
export interface BuildProject {
  id: string;
  teamId: string;
  slug: string;
  gitBranch: string;
  gitInstallationId: bigint | null;
  gitRepoId: bigint | null;
  gitRepo: string | null;
  team: { slug: string; plan: 'FREE' | 'PRO' };
}

/** Who asked for a build of a branch's latest commit: a person ("Deploy again") or a deploy hook. */
export type BuildOrigin =
  | { trigger: 'MANUAL'; createdById: string; noCache?: boolean }
  | { trigger: 'HOOK'; hookName: string };

export interface BuildDetail extends BuildView {
  log: string;
  /** Where the log continues from (the next `after`). */
  logOffset: number;
}

export interface GitView {
  installationId: number | null;
  repoId: number | null;
  repo: string | null;
  branch: string;
  rootDir: string;
  installCommand: string;
  buildCommand: string;
  outputDir: string;
  nodeVersion: string;
  buildBranches: boolean;
  buildPullRequests: boolean;
  previewChecks: boolean;
  onlyRootChanges: boolean;
}

export interface ClaimedBuild {
  id: string;
  cloneUrl: string;
  commit: string;
  rootDir: string;
  installCommand: string;
  buildCommand: string;
  outputDir: string;
  nodeVersion: string;
  env: Record<string, string>;
  timeoutSeconds: number;
  /** Values the agent hides from the log. */
  secrets: string[];
  /** The dependency cache the agent mounts (4.13): `fresh` to empty it first, null for none. */
  cache: { key: string; fresh?: true } | null;
}

/** The project fields the GitHub report needs. */
interface ReportProject {
  id: string;
  slug: string;
  gitInstallationId: bigint | null;
  gitRepoId: bigint | null;
  gitRepo: string | null;
  team: { slug: string };
}

interface TeamRef {
  slug: string;
  plan: 'FREE' | 'PRO';
}

/** A variable in the activity log: `site: API_URL`, or `site: API_URL (staging)` for a branch's. */
const envLabel = (slug: string, key: string, branch: string) =>
  `${slug}: ${key}${branch ? ` (${branch})` : ''}`;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const STATE_MINUTES = 30;
/** Scheduled rebuilds queued per minute, at most. */
const REBUILDS_PER_RUN = 20;

/** Builds from Git (architecture 4.13, 8.4; decisions 40–42). */
@Injectable()
export class CloudBuildsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CloudBuildsService.name);
  private readonly box: SecretBox;
  private readonly stateKey: Buffer;
  private timer?: NodeJS.Timeout;
  private daily?: NodeJS.Timeout;
  private scheduler?: NodeJS.Timeout;

  constructor(
    private readonly repository: CloudBuildsRepository,
    private readonly projects: CloudProjectsService,
    private readonly teams: CloudTeamsService,
    private readonly github: GithubClient,
    private readonly config: AppConfigService,
    private readonly notifications: CloudNotificationsService,
    private readonly disk: CloudDiskService,
    private readonly audits: CloudAuditsService,
    private readonly mail: MailService,
    private readonly watch: CloudBuilderWatchService,
  ) {
    this.box = new SecretBox(config.credentialsSecret, 'cloud-env-v1');
    this.stateKey = createHmac('sha256', config.jwtAccessSecret)
      .update('cloud-github-state-v1')
      .digest();
  }

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.timer = setInterval(() => void this.failStale(), 30 * SECOND).unref();
    this.daily = setInterval(
      () => void this.repository.cleanup(new Date()).catch(() => undefined),
      24 * 60 * MINUTE,
    ).unref();
    this.scheduler = setInterval(() => void this.runScheduled(), MINUTE).unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.daily) clearInterval(this.daily);
    if (this.scheduler) clearInterval(this.scheduler);
  }

  // ── Linking GitHub (decision 40) ───────────────────────────────────────────────────────────

  private sign(payload: object): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${createHmac('sha256', this.stateKey).update(body).digest('base64url')}`;
  }

  private verify(state: string): { t: string; u: string; e: number; p?: string } | null {
    const [body, mac] = state.split('.');
    if (!body || !mac) return null;
    const expected = createHmac('sha256', this.stateKey).update(body).digest();
    const given = Buffer.from(mac, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
      const value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
        t: string;
        u: string;
        e: number;
        p?: string;
      };
      return value.e > Date.now() ? value : null;
    } catch {
      return null;
    }
  }

  async installUrl(
    ctx: CloudCtx,
    teamSlug: string,
    projectSlug?: string,
  ): Promise<{ url: string }> {
    const membership = await this.teams.access(ctx, teamSlug, 'ADMIN');
    const app = this.config.githubApp;
    if (!app) throw new ServiceUnavailableException('Builds from Git are not set up yet');
    const state = this.sign({
      t: membership.teamId,
      u: ctx.user.id,
      e: Date.now() + STATE_MINUTES * MINUTE,
      ...(projectSlug ? { p: projectSlug } : {}),
    });
    return {
      url: `https://github.com/apps/${app.slug}/installations/new?state=${encodeURIComponent(state)}`,
    };
  }

  async link(ctx: CloudCtx, input: LinkInstallationInput) {
    const state = this.verify(input.state);
    if (!state || state.u !== ctx.user.id)
      throw new ForbiddenException('This link has expired: connect GitHub again');
    await this.teams.accessById(ctx, state.t, 'ADMIN');
    let visible: number[];
    try {
      visible = await this.github.userInstallationIds(await this.github.userToken(input.code));
    } catch {
      throw new ForbiddenException("GitHub didn't confirm the installation: connect GitHub again");
    }
    if (!visible.includes(input.installationId)) {
      throw new ForbiddenException("Your GitHub account can't see that installation");
    }
    const existing = await this.repository.installation(BigInt(input.installationId));
    if (existing && existing.teamId !== state.t) {
      throw new ConflictException('That GitHub installation is linked to another team');
    }
    const account = await this.github.installation(input.installationId);
    const saved = await this.repository.saveInstallation({
      installationId: BigInt(input.installationId),
      teamId: state.t,
      accountLogin: account.login,
      accountType: account.type,
      createdById: ctx.user.id,
    });
    await this.teams.record(ctx, state.t, 'github.connected', account.login);
    const team = (await this.teams.me(ctx)).teams.find((t) => t.id === state.t);
    return {
      installation: { id: Number(saved.installationId), accountLogin: saved.accountLogin },
      team: team?.slug ?? null,
      project: state.p ?? null,
    };
  }

  async teamGithub(ctx: CloudCtx, teamSlug: string) {
    const membership = await this.teams.access(ctx, teamSlug);
    const installations = await this.repository.installations(membership.teamId);
    return {
      configured: this.github.configured,
      installations: installations.map((i) => ({
        id: Number(i.installationId),
        accountLogin: i.accountLogin,
        accountType: i.accountType,
        suspended: i.suspendedAt !== null,
      })),
    };
  }

  private async teamInstallation(teamId: string, installationId: number) {
    const installation = await this.repository.installation(BigInt(installationId));
    if (!installation || installation.teamId !== teamId)
      throw new NotFoundException('GitHub installation not found');
    return installation;
  }

  async repos(ctx: CloudCtx, teamSlug: string, installationId: number) {
    const membership = await this.teams.access(ctx, teamSlug);
    await this.teamInstallation(membership.teamId, installationId);
    return { items: await this.github.repositories(installationId) };
  }

  /**
   * Build settings suggested from a repository's root folder (architecture 4.13 "Suggested
   * settings", decision 75). At most 5 GitHub requests, counting the token, with one read-only
   * token for that repository (its answer names the repository): the token, the listing,
   * `package.json`, `.nvmrc` or `.node-version`, and the Next.js config. Files are only fetched
   * when the listing has them, and nothing is kept.
   */
  async detect(ctx: CloudCtx, teamSlug: string, query: DetectQuery): Promise<DetectedSettings> {
    const membership = await this.teams.access(ctx, teamSlug, 'ADMIN');
    if (!this.github.configured) {
      throw new ServiceUnavailableException('Builds from Git are not set up yet');
    }
    await this.teamInstallation(membership.teamId, query.installationId);
    try {
      const { token, fullName } = await this.github.repoAccess(query.installationId, query.repoId);
      const entries = await this.github.listFolder(token, fullName, query.rootDir, query.branch);
      const files = new Map<string, number>(
        entries
          .filter((entry) => entry.type === 'file')
          .map((entry): [string, number] => [entry.name, entry.size]),
      );
      const listing = [...files.keys()];
      const read = async (name: string | null): Promise<string | null> => {
        const size = name === null ? undefined : files.get(name);
        if (name === null || size === undefined || size > MAX_DETECT_FILE_BYTES) return null;
        try {
          return await this.github.fileText(
            token,
            fullName,
            posix.join(query.rootDir, name),
            query.branch,
            MAX_DETECT_FILE_BYTES,
          );
        } catch (error) {
          if (error instanceof GithubError && error.status === 413) return null;
          throw error;
        }
      };
      // `.node-version` is only read without an `.nvmrc`, to stay within 5 requests.
      const nodeFile = files.has('.nvmrc')
        ? '.nvmrc'
        : files.has('.node-version')
          ? '.node-version'
          : null;
      const [packageJson, nodeText] = await Promise.all([read('package.json'), read(nodeFile)]);
      const nextConfig =
        frameworkOf(packageJson) === 'next' ? await read(nextConfigFile(listing)) : null;
      return detectSettings({
        listing,
        packageJson,
        nvmrc: nodeFile === '.nvmrc' ? nodeText : null,
        nodeVersionFile: nodeFile === '.node-version' ? nodeText : null,
        nextConfig,
      });
    } catch (error) {
      // An installation that can't see the repository answers 422 when the token is made.
      if (error instanceof GithubError && (error.status === 404 || error.status === 422)) {
        throw new NotFoundException('Repository, branch or folder not found');
      }
      // GitHub's rate limit (403 or 429): a suggestion can wait, so "try again later".
      if (error instanceof GithubError && (error.status === 403 || error.status === 429)) {
        throw new ServiceUnavailableException('GitHub is busy: try again in a minute');
      }
      throw error;
    }
  }

  // ── A project's connection and settings ────────────────────────────────────────────────────

  gitView(project: {
    gitInstallationId: bigint | null;
    gitRepoId: bigint | null;
    gitRepo: string | null;
    gitBranch: string;
    rootDir: string;
    installCommand: string;
    buildCommand: string;
    outputDir: string;
    nodeVersion: string;
    buildBranches: boolean;
    buildPullRequests: boolean;
    previewChecks: boolean;
    onlyRootChanges: boolean;
  }): GitView {
    return {
      installationId: project.gitInstallationId === null ? null : Number(project.gitInstallationId),
      repoId: project.gitRepoId === null ? null : Number(project.gitRepoId),
      repo: project.gitRepo,
      branch: project.gitBranch,
      rootDir: project.rootDir,
      installCommand: project.installCommand,
      buildCommand: project.buildCommand,
      outputDir: project.outputDir,
      nodeVersion: project.nodeVersion,
      buildBranches: project.buildBranches,
      buildPullRequests: project.buildPullRequests,
      previewChecks: project.previewChecks,
      onlyRootChanges: project.onlyRootChanges,
    };
  }

  async git(ctx: CloudCtx, projectId: string): Promise<GitView> {
    const { project } = await this.projects.project(ctx, projectId);
    return this.gitView(project);
  }

  async setGit(ctx: CloudCtx, projectId: string, input: GitSettingsInput): Promise<GitView> {
    const { project } = await this.projects.project(ctx, projectId, 'ADMIN');
    await this.teamInstallation(project.teamId, input.installationId);
    const repo = (await this.github.repositories(input.installationId)).find(
      (r) => r.id === input.repoId,
    );
    if (!repo) throw new BadRequestException("That repository isn't in the GitHub installation");
    // Deploy hooks belong to one repository: connecting a different one deletes them (decision 51).
    const otherRepo = project.gitRepoId !== null && project.gitRepoId !== BigInt(repo.id);
    await this.repository.setGit(
      project.id,
      {
        gitInstallationId: BigInt(input.installationId),
        gitRepoId: BigInt(repo.id),
        gitRepo: repo.fullName,
        gitBranch: input.branch,
        ...(input.rootDir !== undefined ? { rootDir: input.rootDir } : {}),
        ...(input.installCommand !== undefined ? { installCommand: input.installCommand } : {}),
        ...(input.buildCommand !== undefined ? { buildCommand: input.buildCommand } : {}),
        ...(input.outputDir !== undefined ? { outputDir: input.outputDir } : {}),
        ...(input.nodeVersion !== undefined ? { nodeVersion: input.nodeVersion } : {}),
        ...(input.buildBranches !== undefined ? { buildBranches: input.buildBranches } : {}),
        ...(input.buildPullRequests !== undefined
          ? { buildPullRequests: input.buildPullRequests }
          : {}),
        ...(input.previewChecks !== undefined ? { previewChecks: input.previewChecks } : {}),
        ...(input.onlyRootChanges !== undefined ? { onlyRootChanges: input.onlyRootChanges } : {}),
      },
      otherRepo,
    );
    if (input.branch !== project.gitBranch) {
      // The old production branch can have a branch address now, the new one loses it.
      await this.projects.tryRelink({ ...project, gitBranch: input.branch }, [
        project.gitBranch,
        input.branch,
      ]);
    }
    await this.teams.record(
      ctx,
      project.teamId,
      'git.connected',
      `${project.slug}: ${repo.fullName}`,
      { branch: input.branch },
    );
    return this.git(ctx, projectId);
  }

  async disconnect(ctx: CloudCtx, projectId: string): Promise<void> {
    const { project } = await this.projects.project(ctx, projectId, 'ADMIN');
    // Deploy hooks go with the connection (decision 51).
    await this.repository.setGit(
      project.id,
      { gitInstallationId: null, gitRepoId: null, gitRepo: null, ...REBUILD_OFF },
      true,
    );
    await this.teams.record(ctx, project.teamId, 'git.disconnected', project.slug);
  }

  // ── Scheduled rebuilds (decision 65) ───────────────────────────────────────────────────────

  async setRebuildSchedule(
    ctx: CloudCtx,
    projectId: string,
    input: RebuildScheduleInput,
  ): Promise<ProjectView> {
    const { project } = await this.projects.project(ctx, projectId, 'ADMIN');
    if (!project.gitInstallationId || !project.gitRepoId || !project.gitRepo) {
      throw new ConflictException('Connect a GitHub repository first');
    }
    const schedule = {
      frequency: input.frequency.toUpperCase() as 'OFF' | 'HOURLY' | 'DAILY' | 'WEEKLY',
      minute: 'minute' in input ? input.minute : null,
      hour: 'hour' in input ? input.hour : null,
      weekday: 'weekday' in input ? input.weekday : null,
    };
    await this.repository.setGit(project.id, {
      rebuildFrequency: schedule.frequency,
      rebuildMinute: schedule.minute,
      rebuildHour: schedule.hour,
      rebuildWeekday: schedule.weekday,
      rebuildNextAt: nextRebuild(schedule, new Date()),
      rebuildFailures: 0,
    });
    await this.teams.record(ctx, project.teamId, 'rebuild.scheduled', project.slug, {
      frequency: input.frequency,
      minute: schedule.minute,
      hour: schedule.hour,
      weekday: schedule.weekday,
    });
    return this.projects.get(ctx, projectId);
  }

  /**
   * Every minute: queues the scheduled rebuilds that are due, each claimed first by moving its
   * next run on. Public so the tests can run it.
   */
  async runScheduled(now = new Date()): Promise<void> {
    const due = await this.repository.dueRebuilds(now, REBUILDS_PER_RUN).catch((error: unknown) => {
      this.logger.error(`Scheduled rebuilds check failed: ${String(error)}`);
      return [];
    });
    for (const project of due) {
      try {
        const next = nextRebuild(
          {
            frequency: project.rebuildFrequency,
            minute: project.rebuildMinute,
            hour: project.rebuildHour,
            weekday: project.rebuildWeekday,
          },
          now,
        );
        if (!project.rebuildNextAt) continue;
        if (!(await this.repository.claimRebuild(project.id, project.rebuildNextAt, next)))
          continue;
        if (
          project.deletedAt ||
          project.suspendedAt ||
          !project.gitInstallationId ||
          !project.gitRepoId ||
          !project.gitRepo
        )
          continue;
        // A build of the branch already waiting or running: this run is skipped.
        if (await this.repository.hasActiveBuild(project.id, project.gitBranch)) continue;
        let head;
        try {
          head = await this.github.branchHead(
            project.gitInstallationId,
            project.gitRepoId,
            project.gitRepo,
            project.gitBranch,
          );
        } catch (error) {
          // A deleted branch or repository, or a suspended installation: a failed run.
          if (!(error instanceof GithubError)) throw error;
          this.logger.warn(
            `Project ${project.id}: ${project.gitBranch} unreadable (${error.message})`,
          );
          await this.scheduledFailed(
            project.id,
            `The branch ${project.gitBranch} couldn't be read from GitHub`,
          );
          continue;
        }
        await this.queue(project, {
          trigger: 'SCHEDULE',
          branch: project.gitBranch,
          commit: head.sha,
          commitMessage: head.message,
          author: head.author,
          pullRequest: null,
          createdById: null,
        });
      } catch (error) {
        this.logger.error(`Project ${project.id}: scheduled rebuild failed: ${String(error)}`);
      }
    }
  }

  /**
   * A scheduled build ended: a success resets the failures, a failure counts, and the fifth in a
   * row switches the schedule off and emails the team's admins once. Logged, never thrown.
   */
  private async scheduledEnded(build: CloudBuild): Promise<void> {
    if (build.trigger !== 'SCHEDULE') return;
    if (build.status === 'SUCCEEDED') {
      await this.repository
        .rebuildSucceeded(build.projectId)
        .catch((error: unknown) => this.logger.error(`Build ${build.id}: ${String(error)}`));
      return;
    }
    if (build.status === 'FAILED') await this.scheduledFailed(build.projectId, build.error);
  }

  /**
   * A scheduled run failed (its build, or reading its branch from GitHub): it counts, and the
   * fifth in a row switches the schedule off and emails the team's admins once. Never throws.
   */
  private async scheduledFailed(projectId: string, error: string | null): Promise<void> {
    try {
      const failures = await this.repository.rebuildFailed(projectId);
      if (failures < REBUILD_MAX_FAILURES) return;
      if (!(await this.repository.switchOffRebuild(projectId))) return;
      const project = await this.projects.projectRow(projectId);
      if (!project) return;
      await this.teams.recordSystem(
        project.teamId,
        'Codeqlick Cloud',
        'rebuild.switched_off',
        project.slug,
        { failures },
      );
      for (const admin of await this.notifications.admins(project.teamId)) {
        const locale = toApiLocale(admin.locale);
        await this.mail
          .send(
            cloudRebuildOffEmail({
              to: admin.email,
              locale,
              project: project.name,
              error,
              url: `${this.config.cloudUrl}/${locale}/console/${project.team.slug}/${project.slug}?tab=git`,
              siteUrl: this.config.siteUrl,
            }),
          )
          .catch((e: unknown) => this.logger.warn(`Project ${project.id}: ${String(e)}`));
      }
    } catch (e) {
      this.logger.error(`Project ${projectId}: scheduled rebuild bookkeeping failed: ${String(e)}`);
    }
  }

  // ── Environment variables (decision 42) ────────────────────────────────────────────────────

  async envVars(ctx: CloudCtx, projectId: string) {
    const { project } = await this.projects.project(ctx, projectId);
    const rows = await this.repository.envVars(project.id);
    return {
      items: rows.map((row) => ({
        key: row.key,
        production: row.production,
        preview: row.preview,
        branch: row.branch || null,
        updatedAt: row.updatedAt.toISOString(),
      })),
    };
  }

  async setEnvVar(ctx: CloudCtx, projectId: string, input: EnvVarInput) {
    const { project, membership } = await this.projects.project(ctx, projectId, 'ADMIN');
    const branch = input.branch ?? '';
    const existing = (await this.repository.envVars(project.id)).some(
      (row) => row.key === input.key && row.branch === branch,
    );
    const limit = CLOUD_PLANS[membership.team.plan].envVarsPerProject;
    if (!existing && (await this.repository.countEnvVars(project.id)) >= limit) {
      throw new ConflictException(`A project has at most ${limit} variables`);
    }
    await this.repository.saveEnvVar(
      project.id,
      input.key,
      this.box.seal(input.value),
      input.production,
      input.preview,
      branch,
    );
    await this.teams.record(
      ctx,
      project.teamId,
      'env.saved',
      envLabel(project.slug, input.key, branch),
    );
    return this.envVars(ctx, projectId);
  }

  /** Imports a `.env` file, all or nothing (architecture 4.13). Values are never sent back. */
  async importEnvVars(
    ctx: CloudCtx,
    projectId: string,
    input: EnvImportInput,
  ): Promise<EnvImportOutcome> {
    const { project, membership } = await this.projects.project(ctx, projectId, 'ADMIN');
    const { entries, errors } = parseDotenv(input.content);
    if (errors.length > 0) throw importRefused(errors);
    if (entries.length === 0) {
      throw importRefused([{ line: 1, message: 'No variables in the file' }]);
    }
    const limit = CLOUD_PLANS[membership.team.plan].envVarsPerProject;
    // A file with more names than the limit can't fit whatever exists: refuse before sealing.
    const first = entries[limit];
    if (first) throw importRefused([overLimit(first, limit)]);
    const vars = entries.map((entry) => ({
      key: entry.key,
      valueSealed: this.box.seal(entry.value),
    }));
    const outcome = await this.repository.importEnvVars(project.id, vars, {
      production: input.production,
      preview: input.preview,
      overwrite: input.overwrite,
      limit,
    });
    if ('overLimit' in outcome) {
      const entry = entries.find((e) => e.key === outcome.overLimit)!;
      throw importRefused([overLimit(entry, limit)]);
    }
    await this.teams.record(ctx, project.teamId, 'env.imported', project.slug, {
      keys: { created: outcome.created, updated: outcome.updated, skipped: outcome.skipped },
      production: input.production,
      preview: input.preview,
    });
    return outcome;
  }

  /** Deletes a variable: the one of `branch`, or the general one without it. */
  async deleteEnvVar(
    ctx: CloudCtx,
    projectId: string,
    key: string,
    branch?: string,
  ): Promise<void> {
    const { project } = await this.projects.project(ctx, projectId, 'ADMIN');
    if (!(await this.repository.deleteEnvVar(project.id, key, branch ?? '')))
      throw new NotFoundException('Variable not found');
    await this.teams.record(
      ctx,
      project.teamId,
      'env.deleted',
      envLabel(project.slug, key, branch ?? ''),
    );
  }

  // ── Builds ─────────────────────────────────────────────────────────────────────────────────

  view(
    build: Omit<CloudBuild, 'log'> & { audit?: { id: string; score: number } | null },
  ): BuildView {
    const end = build.finishedAt ?? (build.status === 'RUNNING' ? new Date() : null);
    return {
      id: build.id,
      number: build.number,
      trigger:
        build.trigger === 'PULL_REQUEST'
          ? 'pull_request'
          : build.trigger === 'MANUAL'
            ? 'manual'
            : build.trigger === 'HOOK'
              ? 'hook'
              : build.trigger === 'SCHEDULE'
                ? 'schedule'
                : 'push',
      hookName: build.trigger === 'HOOK' ? build.hookName : null,
      target: build.target === 'PRODUCTION' ? 'production' : 'preview',
      branch: build.branch,
      commit: build.commit,
      commitMessage: build.commitMessage,
      author: build.author,
      pullRequest: build.pullRequest,
      status: build.status,
      error: build.error,
      deploymentId: build.deploymentId,
      noCache: build.noCache,
      audit: build.audit ? { id: build.audit.id, score: build.audit.score } : null,
      keptAsPreview: build.keptAsPreview,
      queuedAt: build.queuedAt.toISOString(),
      startedAt: build.startedAt?.toISOString() ?? null,
      finishedAt: build.finishedAt?.toISOString() ?? null,
      durationMs: build.startedAt && end ? end.getTime() - build.startedAt.getTime() : null,
    };
  }

  async list(
    ctx: CloudCtx,
    projectId: string,
    page: number,
    pageSize: number,
  ): Promise<Paginated<BuildView>> {
    const { project } = await this.projects.project(ctx, projectId);
    const { skip, take } = pageToSkipTake(page, pageSize);
    const [rows, total] = await this.repository.builds(project.id, skip, take);
    return paginate(
      rows.map((row) => this.view(row)),
      total,
      page,
      pageSize,
    );
  }

  async get(ctx: CloudCtx, projectId: string, number: number, after: number): Promise<BuildDetail> {
    const { project } = await this.projects.project(ctx, projectId);
    const build = await this.repository.findBuild(project.id, number);
    if (!build) throw new NotFoundException('Build not found');
    return { ...this.view(build), log: build.log.slice(after), logOffset: build.log.length };
  }

  /**
   * The whole kept log as a file (architecture 4.13): what is there so far while the build runs,
   * empty once the daily cleanup has cleared it. `404` as for `get`.
   */
  async logFile(
    ctx: CloudCtx,
    projectId: string,
    number: number,
  ): Promise<{ filename: string; text: string }> {
    const { project } = await this.projects.project(ctx, projectId);
    const build = await this.repository.findBuildLog(project.id, number);
    if (!build) throw new NotFoundException('Build not found');
    return { filename: `${project.slug}-build-${number}.log`, text: build.log };
  }

  /** "Deploy again": a build of the branch's latest commit. */
  async manual(
    ctx: CloudCtx,
    projectId: string,
    branch: string | undefined,
    noCache = false,
  ): Promise<BuildView> {
    const { project } = await this.projects.project(ctx, projectId);
    const build = await this.queueHead(
      { ...project, team: { slug: project.team.slug, plan: project.team.plan } },
      branch ?? project.gitBranch,
      { trigger: 'MANUAL', createdById: ctx.user.id, noCache },
    );
    return this.view(build);
  }

  /**
   * Queues a build of a branch's latest commit, read from GitHub: for "Deploy again" and for deploy
   * hooks (decision 51). `409` when the project has no repository, `404` when the branch is gone.
   */
  async queueHead(project: BuildProject, branch: string, origin: BuildOrigin): Promise<CloudBuild> {
    if (!project.gitInstallationId || !project.gitRepoId || !project.gitRepo) {
      throw new ConflictException('Connect a GitHub repository first');
    }
    let head;
    try {
      head = await this.github.branchHead(
        project.gitInstallationId,
        project.gitRepoId,
        project.gitRepo,
        branch,
      );
    } catch (error) {
      if (error instanceof GithubError && error.status === 404)
        throw new NotFoundException('That branch was not found');
      throw error;
    }
    return this.queue(project, {
      trigger: origin.trigger,
      branch,
      commit: head.sha,
      commitMessage: head.message,
      author: head.author,
      pullRequest: null,
      createdById: origin.trigger === 'MANUAL' ? origin.createdById : null,
      noCache: origin.trigger === 'MANUAL' && origin.noCache === true,
      hookName: origin.trigger === 'HOOK' ? origin.hookName : null,
    });
  }

  async cancel(ctx: CloudCtx, projectId: string, number: number): Promise<BuildView> {
    const { project } = await this.projects.project(ctx, projectId);
    const build = await this.repository.findBuild(project.id, number);
    if (!build) throw new NotFoundException('Build not found');
    if (build.status !== 'QUEUED' && build.status !== 'RUNNING')
      throw new ConflictException('The build has finished');
    const updated = await this.repository.update(build.id, {
      status: 'CANCELED',
      finishedAt: new Date(),
      error: `Canceled by ${ctx.user.name || ctx.user.email}`,
    });
    return this.view(updated);
  }

  /**
   * Queues a build of a commit for a project: production for its branch, a preview otherwise. Over
   * the month's builds it is recorded as failed. Older queued builds of the branch are canceled.
   */
  private async queue(
    project: BuildProject,
    input: {
      trigger: CloudBuildTrigger;
      branch: string;
      commit: string;
      commitMessage: string | null;
      author: string | null;
      pullRequest: number | null;
      createdById: string | null;
      hookName?: string | null;
      noCache?: boolean;
    },
    now = new Date(),
  ): Promise<CloudBuild> {
    const limit = CLOUD_PLANS[project.team.plan].buildsPerMonth;
    const over =
      (await this.repository.countBuildsSince(project.teamId, madridMonth(now).start)) >= limit;
    await this.repository.cancelSuperseded(project.id, input.branch, now);
    const build = await this.repository.createBuild({
      projectId: project.id,
      trigger: input.trigger,
      target:
        input.pullRequest === null && input.branch === project.gitBranch ? 'PRODUCTION' : 'PREVIEW',
      branch: input.branch,
      commit: input.commit,
      commitMessage: input.commitMessage?.slice(0, 500) ?? null,
      author: input.author?.slice(0, 100) ?? null,
      pullRequest: input.pullRequest,
      createdById: input.createdById,
      hookName: input.hookName ?? null,
      noCache: input.noCache ?? false,
      queuedAt: now,
      ...(over
        ? {
            status: 'FAILED' as const,
            finishedAt: now,
            error: `The team reached its ${limit} builds this month`,
          }
        : {}),
    });
    void this.report(project, build, over ? 'failure' : 'pending');
    if (over) {
      void this.notifications.buildEnded(build.id);
      await this.scheduledEnded(build);
    }
    return build;
  }

  // ── GitHub's webhook ───────────────────────────────────────────────────────────────────────

  /** Checks the signature of a delivery (`X-Hub-Signature-256: sha256=…`). */
  checkSignature(raw: Buffer | undefined, signature: string | undefined): void {
    const app = this.config.githubApp;
    if (!app) throw new ServiceUnavailableException('Builds from Git are not set up yet');
    if (!raw || !signature?.startsWith('sha256=')) throw new UnauthorizedException('Not signed');
    const expected = createHmac('sha256', app.webhookSecret).update(raw).digest();
    const given = Buffer.from(signature.slice(7), 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Bad signature');
    }
  }

  async webhook(
    event: string | undefined,
    delivery: string | undefined,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (delivery && !(await this.repository.firstDelivery(delivery.slice(0, 64)))) return;
    const installationId = (payload.installation as { id?: number } | undefined)?.id;
    if (!installationId) return;
    const installation = BigInt(installationId);
    switch (event) {
      case 'installation': {
        const action = payload.action as string;
        if (action === 'deleted') await this.repository.removeInstallation(installation);
        if (action === 'suspend')
          await this.repository.suspendInstallation(installation, new Date());
        if (action === 'unsuspend') await this.repository.suspendInstallation(installation, null);
        return;
      }
      case 'installation_repositories': {
        const removed = (payload.repositories_removed as Array<{ id: number }> | undefined) ?? [];
        if (removed.length > 0)
          await this.repository.unlinkRepos(
            installation,
            removed.map((r) => BigInt(r.id)),
          );
        return;
      }
      case 'push':
        return this.onPush(installation, payload);
      case 'pull_request':
        return this.onPullRequest(installation, payload);
      default:
        return;
    }
  }

  private async onPush(installation: bigint, payload: Record<string, unknown>): Promise<void> {
    const ref = String(payload.ref ?? '');
    if (!ref.startsWith('refs/heads/') || payload.deleted === true) return;
    const branch = ref.slice('refs/heads/'.length);
    const commit = String(payload.after ?? '');
    const head = payload.head_commit as { message?: string; author?: { name?: string } } | null;
    if (!/^[0-9a-f]{40}$/.test(commit) || head?.message?.includes('[skip cloud]')) return;
    const repoId = (payload.repository as { id?: number } | undefined)?.id;
    if (!repoId) return;
    const files = pushChangedFiles(payload);
    for (const project of await this.repository.projectsForRepo(installation, BigInt(repoId))) {
      if (branch !== project.gitBranch && !project.buildBranches) continue;
      if (!changesRoot(project, files)) continue;
      await this.queue(project, {
        trigger: 'PUSH',
        branch,
        commit,
        commitMessage: head?.message ?? null,
        author: head?.author?.name ?? null,
        pullRequest: null,
        createdById: null,
      });
    }
  }

  private async onPullRequest(
    installation: bigint,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!['opened', 'reopened', 'synchronize'].includes(String(payload.action))) return;
    const pr = payload.pull_request as {
      number: number;
      title?: string;
      user?: { login?: string };
      head: { sha: string; ref: string; repo: { id: number } | null };
      base: { sha?: string; repo: { id: number } };
    };
    // A fork's pull request is a stranger's code with the project's variables: never built (decision 41).
    if (!pr?.head?.repo || pr.head.repo.id !== pr.base.repo.id) return;
    // Asked of GitHub once, and only when a project skips changes outside its root folder.
    let files: Promise<string[] | null> | undefined;
    for (const project of await this.repository.projectsForRepo(
      installation,
      BigInt(pr.base.repo.id),
    )) {
      if (!project.buildPullRequests) continue;
      if (project.onlyRootChanges && project.rootDir) {
        files ??= this.pullRequestFiles(installation, project, pr.base.sha, pr.head.sha);
        if (!changesRoot(project, await files)) continue;
      }
      await this.queue(project, {
        trigger: 'PULL_REQUEST',
        branch: pr.head.ref,
        commit: pr.head.sha,
        commitMessage: pr.title ?? null,
        author: pr.user?.login ?? null,
        pullRequest: pr.number,
        createdById: null,
      });
    }
  }

  /** A pull request's changed files, or null when GitHub can't say for sure (then it builds). */
  private async pullRequestFiles(
    installation: bigint,
    project: { gitRepoId: bigint | null; gitRepo: string | null },
    base: string | undefined,
    head: string,
  ): Promise<string[] | null> {
    if (!base || !project.gitRepoId || !project.gitRepo) return null;
    try {
      return await this.github.compareFiles(
        installation,
        project.gitRepoId,
        project.gitRepo,
        base,
        head,
      );
    } catch (error) {
      this.logger.warn(`Couldn't compare ${project.gitRepo} ${base}...${head}: ${String(error)}`);
      return null;
    }
  }

  // ── The build server (decision 41) ─────────────────────────────────────────────────────────

  checkBuilder(authorization: string | undefined): void {
    const token = this.config.cloudBuilderToken;
    if (!token) throw new ServiceUnavailableException('The build server is not set up');
    const given = Buffer.from(authorization?.replace(/^Bearer /, '') ?? '');
    const expected = Buffer.from(token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Bad builder token');
    }
    this.watch.seen();
  }

  async claim(builder: string): Promise<ClaimedBuild | null> {
    const build = await this.repository.claim(builder, new Date());
    if (!build) return null;
    const project = build.project;
    try {
      if (!project.gitInstallationId || !project.gitRepoId || !project.gitRepo) {
        throw new Error('The project is no longer connected to a repository');
      }
      const token = await this.github.installationToken(
        project.gitInstallationId,
        project.gitRepoId,
      );
      // build.branch is the pushed branch, or a pull request's head branch.
      const env: Record<string, string> = {};
      const rows = await this.repository.envVars(project.id);
      for (const row of buildEnvRows(rows, build.target, build.branch)) {
        env[row.key] = this.box.open(row.valueSealed);
      }
      const plan = CLOUD_PLANS[project.team.plan];
      return {
        id: build.id,
        cloneUrl: `https://x-access-token:${token}@github.com/${project.gitRepo}.git`,
        commit: build.commit,
        rootDir: project.rootDir,
        installCommand: project.installCommand,
        buildCommand: project.buildCommand,
        outputDir: project.outputDir,
        nodeVersion: project.nodeVersion,
        env,
        timeoutSeconds: plan.buildMinutes * 60,
        secrets: [token, ...Object.values(env).filter((value) => value.length >= 4)],
        cache: this.disk.full
          ? null
          : {
              key: cacheKey(project.id, build.target, project.nodeVersion),
              ...(build.noCache ? { fresh: true as const } : {}),
            },
      };
    } catch (error) {
      await this.finishFailed(build, error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  private async running(id: string): Promise<BuildWithProject> {
    const build = await this.repository.findById(id);
    if (!build) throw new NotFoundException('Build not found');
    if (build.status === 'CANCELED') throw new ConflictException('The build was canceled');
    if (build.status !== 'RUNNING') throw new ConflictException('The build is not running');
    return build;
  }

  async log(id: string, chunk: string): Promise<void> {
    const status = await this.repository.appendLog(id, chunk.slice(-256 * 1024));
    if (status === null) throw new NotFoundException('Build not found');
    if (status === 'CANCELED') throw new ConflictException('The build was canceled');
  }

  async heartbeat(id: string): Promise<void> {
    await this.running(id);
    await this.repository.update(id, { heartbeatAt: new Date() });
  }

  async finish(id: string, input: FinishInput, bundle: string | undefined): Promise<void> {
    try {
      const build = await this.running(id);
      if (input.status === 'failed' || !bundle) {
        await this.finishFailed(build, input.error ?? 'The build failed');
        return;
      }
      const project = await this.projects.projectRow(build.project.id);
      if (!project) {
        await this.finishFailed(build, 'The project was deleted');
        return;
      }
      try {
        const deployment = await this.projects.deployBundle(
          project,
          build.project.team.plan,
          bundle,
          {
            target: build.target === 'PRODUCTION' ? 'production' : 'preview',
            message: (build.commitMessage ?? '').split('\n')[0]?.slice(0, 200) || undefined,
            commit: build.commit,
            branch: build.branch,
            config: input.config,
          },
          {
            source: 'build',
            actorName: `GitHub · ${build.author ?? build.branch}`,
            createdById: build.createdById,
            tokenId: null,
          },
        );
        // Production is locked after a rollback: the build is kept as a preview (architecture 4.13).
        const kept = keptAsPreview(build.target, deployment.isProduction);
        if (kept) {
          const separator = build.log === '' || build.log.endsWith('\n') ? '' : '\n';
          await this.repository.appendLog(build.id, `${separator}${LOCKED_BUILD_LOG_LINE}\n`);
        }
        const done = await this.repository.update(build.id, {
          status: 'SUCCEEDED',
          deploymentId: deployment.id,
          keptAsPreview: kept,
          finishedAt: new Date(),
          error: null,
        });
        // `deployment.url` is the deployment's own address: the preview while production is locked.
        void this.reportSuccess(build.project, done, deployment.url, deployment.branchUrl);
        void this.notifications.buildEnded(done.id, deployment.url);
        await this.scheduledEnded(done);
      } catch (error) {
        // An invalid `codeqlick.json` is also in the build's log, one problem a line.
        if (error instanceof BundleError && error.errors) {
          const lines = error.errors.map((item) => `codeqlick.json: ${item.path}: ${item.message}`);
          await this.repository.appendLog(build.id, `\n${lines.join('\n')}\n`).catch(() => null);
        }
        await this.finishFailed(
          build,
          error instanceof HttpException ? error.message : 'The output could not be deployed',
        );
      }
    } finally {
      if (bundle) await rm(bundle, { force: true });
    }
  }

  private async finishFailed(build: BuildWithProject | CloudBuild, error: string): Promise<void> {
    const done = await this.repository.update(build.id, {
      status: 'FAILED',
      finishedAt: new Date(),
      error: error.slice(0, 500),
    });
    const full = 'project' in build ? build : await this.repository.findById(build.id);
    if (full) void this.report(full.project, done, 'failure');
    void this.notifications.buildEnded(done.id);
    await this.scheduledEnded(done);
  }

  /** Every 30 s: running builds whose agent went quiet for 2 minutes fail. */
  async failStale(now = new Date()): Promise<void> {
    try {
      for (const build of await this.repository.stale(new Date(now.getTime() - 2 * MINUTE))) {
        await this.finishFailed(build, 'The build server stopped answering');
      }
    } catch (error) {
      this.logger.error(`Stale builds check failed: ${String(error)}`);
    }
  }

  // ── Back on GitHub ─────────────────────────────────────────────────────────────────────────

  buildUrl(project: { slug: string; team: { slug: string } }, build: CloudBuild): string {
    return `${this.config.cloudUrl}/en/console/${project.team.slug}/${project.slug}/builds/${build.number}`;
  }

  private auditUrl(project: { team: { slug: string } }): (id: string) => string {
    return (id) => `${this.config.cloudUrl}/en/console/${project.team.slug}/audits/${id}`;
  }

  /**
   * A successful build: the status and comment, then, for a pull request with "Check each preview"
   * on, the website check of its preview in the background (decision 69). Never throws.
   */
  private async reportSuccess(
    project: ReportProject & { teamId: string; previewChecks: boolean; team: TeamRef },
    build: CloudBuild,
    deploymentUrl: string,
    branchUrl?: string | null,
  ): Promise<void> {
    const wanted =
      shouldCheckPreview(build, project) &&
      this.github.configured &&
      !!project.gitInstallationId &&
      !!project.gitRepoId &&
      !!project.gitRepo;
    try {
      const latest =
        wanted && build.pullRequest !== null
          ? await this.repository.latestPullBuild(project.id, build.pullRequest)
          : null;
      const check = wanted && latest === build.number;
      await this.report(
        project,
        build,
        'success',
        deploymentUrl,
        check ? { state: 'running' } : undefined,
        branchUrl,
      );
      if (!check || build.pullRequest === null) return;
      const outcome = await this.audits.runPreview({
        teamId: project.teamId,
        plan: project.team.plan,
        url: deploymentUrl,
        projectId: project.id,
      });
      if (outcome.state === 'done') {
        await this.repository.update(build.id, { auditId: outcome.auditId });
      }
      const newest = await this.repository.latestPullBuild(project.id, build.pullRequest);
      if (newest !== build.number) return;
      const fresh = await this.repository.findById(build.id);
      if (fresh) {
        await this.comment(fresh.project, fresh, 'success', deploymentUrl, outcome, branchUrl);
      }
    } catch (error) {
      this.logger.warn(`Build ${build.id}: the preview check failed (${String(error)})`);
    }
  }

  /** The commit status and, for pull requests, the app's comment. Best effort: logged, never thrown. */
  private async report(
    project: ReportProject,
    build: CloudBuild,
    state: 'pending' | 'success' | 'failure',
    deploymentUrl?: string,
    check?: PreviewCheck,
    branchUrl?: string | null,
  ): Promise<void> {
    if (
      !this.github.configured ||
      !project.gitInstallationId ||
      !project.gitRepoId ||
      !project.gitRepo
    )
      return;
    const buildUrl = this.buildUrl(project, build);
    const description = {
      pending: 'Building…',
      success: build.keptAsPreview
        ? 'Preview ready (production is locked after a rollback)'
        : build.target === 'PRODUCTION'
          ? 'Published'
          : 'Preview ready',
      failure: build.error ?? 'The build failed',
    }[state];
    try {
      await this.github.setStatus(
        project.gitInstallationId,
        project.gitRepoId,
        project.gitRepo,
        build.commit,
        state,
        description,
        deploymentUrl ?? buildUrl,
      );
    } catch (error) {
      this.logger.warn(`Build ${build.id}: GitHub couldn't be told (${String(error)})`);
      return;
    }
    await this.comment(project, build, state, deploymentUrl, check, branchUrl);
  }

  /** The app's comment on the build's pull request, if it has one. Best effort. */
  private async comment(
    project: ReportProject,
    build: CloudBuild,
    state: 'pending' | 'success' | 'failure',
    deploymentUrl?: string,
    check?: PreviewCheck,
    branchUrl?: string | null,
  ): Promise<void> {
    if (
      !this.github.configured ||
      !project.gitInstallationId ||
      !project.gitRepoId ||
      !project.gitRepo ||
      build.pullRequest === null
    )
      return;
    try {
      const existing = await this.repository.pullComment(project.id, build.pullRequest);
      const body = commentBody({
        project: project.slug,
        commit: build.commit,
        state,
        buildUrl: this.buildUrl(project, build),
        ...(deploymentUrl ? { deploymentUrl } : {}),
        ...(branchUrl ? { branchUrl } : {}),
        ...(check ? { check } : {}),
        auditUrl: this.auditUrl(project),
      });
      const commentId = await this.github.upsertComment(
        project.gitInstallationId,
        project.gitRepoId,
        project.gitRepo,
        build.pullRequest,
        existing?.commentId ?? null,
        body,
      );
      if (!existing)
        await this.repository.savePullComment(project.id, build.pullRequest, commentId);
    } catch (error) {
      this.logger.warn(`Build ${build.id}: GitHub couldn't be told (${String(error)})`);
    }
  }
}
