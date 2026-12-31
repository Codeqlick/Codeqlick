import { Injectable } from '@nestjs/common';
import type {
  CloudDeployment,
  CloudDomain,
  CloudDomainState,
  CloudEvent,
  CloudInvite,
  CloudMember,
  CloudProject,
  CloudReportReason,
  CloudReportStatus,
  CloudRole,
  CloudTeam,
  Locale,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { CloudConfig } from './cloud-config.js';
import type { DeployBadgeFacts } from './cloud-badge.js';
import type { EventCursor, EventsFilter } from './cloud-events.js';
import type { LockChange } from './cloud-production-lock.js';

/** The member's account comes with its two-step verification state (architecture 4.13). */
const membershipInclude = {
  team: true,
  user: { select: { totpEnabledAt: true } },
} as const;
export type MembershipRow = CloudMember & {
  team: CloudTeam;
  user: { totpEnabledAt: Date | null };
};
export type MemberRow = CloudMember & {
  user: { id: string; name: string; email: string; totpEnabledAt: Date | null };
};
export type InviteRow = CloudInvite & {
  team: CloudTeam;
  invitedBy: { name: string } | null;
};

const deploymentInclude = {
  createdBy: { select: { id: true, name: true } },
  token: { select: { name: true } },
} as const;
export type DeploymentRow = CloudDeployment & {
  createdBy: { id: string; name: string } | null;
  token: { name: string } | null;
};

const projectInclude = {
  team: true,
  production: { include: deploymentInclude },
  productionLockedBy: { select: { id: true, name: true } },
  domains: { orderBy: { createdAt: 'asc' } },
} as const;
export type ProjectRow = CloudProject & {
  team: CloudTeam;
  production: DeploymentRow | null;
  productionLockedBy: { id: string; name: string } | null;
  domains: CloudDomain[];
};

export type DomainRow = CloudDomain & {
  project: CloudProject & { team: CloudTeam };
};

/** The app's client, or an interactive transaction's (both have the models). */
type Db = Prisma.TransactionClient;

export interface EventInput {
  teamId: string;
  actorId: string | null;
  actorName: string;
  tokenName: string | null;
  action: string;
  targetLabel?: string | null;
  details?: Prisma.InputJsonValue;
  ip?: string | null;
}

/** The only code that touches Codeqlick's tables (architecture 4.13). */
@Injectable()
export class CloudRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ── Teams and members ──────────────────────────────────────────────────────────────────────

  /** Every membership of the person now has `termsVersion` (decision 105). */
  async acceptTerms(userId: string, termsVersion: string, now: Date): Promise<void> {
    await this.prisma.cloudMember.updateMany({
      where: { userId, termsVersion: { not: termsVersion } },
      data: { termsVersion, termsAcceptedAt: now },
    });
  }

  memberships(userId: string): Promise<MembershipRow[]> {
    return this.prisma.cloudMember.findMany({
      where: { userId },
      include: membershipInclude,
      orderBy: { createdAt: 'asc' },
    });
  }

  membership(teamSlug: string, userId: string): Promise<MembershipRow | null> {
    return this.prisma.cloudMember.findFirst({
      where: { userId, team: { slug: teamSlug } },
      include: membershipInclude,
    });
  }

  membershipByTeamId(teamId: string, userId: string): Promise<MembershipRow | null> {
    return this.prisma.cloudMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
      include: membershipInclude,
    });
  }

  countMemberships(userId: string, role?: CloudRole): Promise<number> {
    return this.prisma.cloudMember.count({ where: { userId, ...(role ? { role } : {}) } });
  }

  teamSlugTaken(slug: string): Promise<boolean> {
    return this.prisma.cloudTeam.count({ where: { slug } }).then((n) => n > 0);
  }

  findTeamBySlug(slug: string): Promise<CloudTeam | null> {
    return this.prisma.cloudTeam.findUnique({ where: { slug } });
  }

  createTeam(input: {
    name: string;
    slug: string;
    userId: string;
    termsVersion: string;
  }): Promise<CloudTeam> {
    return this.prisma.cloudTeam.create({
      data: {
        name: input.name,
        slug: input.slug,
        members: {
          create: {
            userId: input.userId,
            role: 'OWNER',
            termsVersion: input.termsVersion,
            termsAcceptedAt: new Date(),
          },
        },
      },
    });
  }

  updateTeam(id: string, data: { name?: string; requireTwoFactor?: boolean }): Promise<CloudTeam> {
    return this.prisma.cloudTeam.update({ where: { id }, data });
  }

  /** The deleted row, for its Stripe customer. */
  deleteTeam(id: string): Promise<{ stripeCustomerId: string | null }> {
    return this.prisma.cloudTeam.delete({ where: { id }, select: { stripeCustomerId: true } });
  }

  members(teamId: string): Promise<MemberRow[]> {
    return this.prisma.cloudMember.findMany({
      where: { teamId },
      include: { user: { select: { id: true, name: true, email: true, totpEnabledAt: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  countMembers(teamId: string): Promise<number> {
    return this.prisma.cloudMember.count({ where: { teamId } });
  }

  countOwners(teamId: string): Promise<number> {
    return this.prisma.cloudMember.count({ where: { teamId, role: 'OWNER' } });
  }

  async ownerEmails(
    teamId: string,
  ): Promise<Array<{ id: string; email: string; name: string; locale: Locale }>> {
    const rows = await this.prisma.cloudMember.findMany({
      where: { teamId, role: 'OWNER', user: { isActive: true } },
      select: { user: { select: { id: true, email: true, name: true, locale: true } } },
    });
    return rows.map((row) => row.user);
  }

  async setRole(teamId: string, userId: string, role: CloudRole): Promise<void> {
    await this.prisma.cloudMember.update({
      where: { teamId_userId: { teamId, userId } },
      data: { role },
    });
  }

  async removeMember(teamId: string, userId: string): Promise<void> {
    await this.prisma.cloudMember.delete({ where: { teamId_userId: { teamId, userId } } });
    // A token restricted to a team its person left is useless: drop it.
    await this.prisma.cloudToken.deleteMany({ where: { userId, teamId } });
  }

  /** Teams the person is the only member of, and teams they are the last owner of with others. */
  async soleTeams(userId: string): Promise<{ alone: string[]; lastOwner: string[] }> {
    const rows = await this.prisma.cloudMember.findMany({
      where: { userId, role: 'OWNER' },
      select: {
        teamId: true,
        team: { select: { slug: true, members: { select: { userId: true, role: true } } } },
      },
    });
    const alone: string[] = [];
    const lastOwner: string[] = [];
    for (const row of rows) {
      const others = row.team.members.filter((m) => m.userId !== userId);
      if (others.length === 0) alone.push(row.teamId);
      else if (!others.some((m) => m.role === 'OWNER')) lastOwner.push(row.team.slug);
    }
    return { alone, lastOwner };
  }

  /** A person who can still sign in, or null. */
  activeUser(id: string): Promise<{ id: string; name: string; email: string } | null> {
    return this.prisma.user.findFirst({
      where: { id, isActive: true, registeredAt: { not: null } },
      select: { id: true, name: true, email: true },
    });
  }

  // ── Invitations ────────────────────────────────────────────────────────────────────────────

  pendingInvites(teamId: string, now: Date): Promise<CloudInvite[]> {
    return this.prisma.cloudInvite.findMany({
      where: { teamId, acceptedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'asc' },
    });
  }

  countPendingInvites(teamId: string, now: Date): Promise<number> {
    return this.prisma.cloudInvite.count({
      where: { teamId, acceptedAt: null, expiresAt: { gt: now } },
    });
  }

  pendingInviteFor(teamId: string, email: string, now: Date): Promise<CloudInvite | null> {
    return this.prisma.cloudInvite.findFirst({
      where: { teamId, email, acceptedAt: null, expiresAt: { gt: now } },
    });
  }

  async memberWithEmail(teamId: string, email: string): Promise<boolean> {
    const count = await this.prisma.cloudMember.count({
      where: { teamId, user: { email: { equals: email, mode: 'insensitive' } } },
    });
    return count > 0;
  }

  createInvite(data: Prisma.CloudInviteUncheckedCreateInput): Promise<CloudInvite> {
    return this.prisma.cloudInvite.create({ data });
  }

  findInviteByHash(tokenHash: string): Promise<InviteRow | null> {
    return this.prisma.cloudInvite.findUnique({
      where: { tokenHash },
      include: { team: true, invitedBy: { select: { name: true } } },
    });
  }

  async deleteInvite(teamId: string, id: string): Promise<boolean> {
    const { count } = await this.prisma.cloudInvite.deleteMany({ where: { id, teamId } });
    return count > 0;
  }

  /** Joins the invited person and spends the invitation, once (false when already used). */
  acceptInvite(
    invite: CloudInvite,
    userId: string,
    termsVersion: string,
    now: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.cloudInvite.updateMany({
        where: { id: invite.id, acceptedAt: null },
        data: { acceptedAt: now },
      });
      if (count === 0) return false;
      await tx.cloudMember.upsert({
        where: { teamId_userId: { teamId: invite.teamId, userId } },
        create: {
          teamId: invite.teamId,
          userId,
          role: invite.role,
          termsVersion,
          termsAcceptedAt: now,
        },
        update: {},
      });
      return true;
    });
  }

  // ── Events ─────────────────────────────────────────────────────────────────────────────────

  async event(input: EventInput): Promise<void> {
    await this.prisma.cloudEvent.create({
      data: {
        teamId: input.teamId,
        actorId: input.actorId,
        actorName: input.actorName.slice(0, 120),
        tokenName: input.tokenName,
        action: input.action,
        targetLabel: input.targetLabel?.slice(0, 300) ?? null,
        details: input.details,
        ip: input.ip ?? null,
      },
    });
  }

  events(teamId: string, filter: EventsFilter, skip: number, take: number) {
    const where = eventsWhere(teamId, filter);
    return this.prisma.$transaction([
      this.prisma.cloudEvent.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.cloudEvent.count({ where }),
    ]);
  }

  /** The team's events of one kind since a date (limits counted from the log, decision 60). */
  countEventsSince(teamId: string, action: string, since: Date): Promise<number> {
    return this.prisma.cloudEvent.count({
      where: { teamId, action, createdAt: { gte: since } },
    });
  }

  /** A page of the export, newest first, after `after` (keyset on `createdAt` desc, `id` desc). */
  eventsAfter(
    teamId: string,
    filter: EventsFilter,
    after: EventCursor | null,
    take: number,
  ): Promise<CloudEvent[]> {
    const where = eventsWhere(teamId, filter);
    return this.prisma.cloudEvent.findMany({
      where: after
        ? {
            AND: [
              where,
              {
                OR: [
                  { createdAt: { lt: after.createdAt } },
                  { createdAt: after.createdAt, id: { lt: after.id } },
                ],
              },
            ],
          }
        : where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    });
  }

  async deleteEventsBefore(date: Date): Promise<number> {
    const { count } = await this.prisma.cloudEvent.deleteMany({
      where: { createdAt: { lt: date } },
    });
    return count;
  }

  // ── Usage ──────────────────────────────────────────────────────────────────────────────────

  /** Every kept deployment's size, across Cloud (the disk guard's report). */
  async allDeploymentsBytes(): Promise<number> {
    const sum = await this.prisma.cloudDeployment.aggregate({ _sum: { sizeBytes: true } });
    return Number(sum._sum.sizeBytes ?? 0n);
  }

  /** `db` is a transaction's client when counted inside one (moving a project). */
  async storageBytes(teamId: string, db: Db = this.prisma): Promise<number> {
    const sum = await db.cloudDeployment.aggregate({
      where: { project: { teamId } },
      _sum: { sizeBytes: true },
    });
    return Number(sum._sum.sizeBytes ?? 0n);
  }

  countDeploymentsSince(teamId: string, since: Date): Promise<number> {
    return this.prisma.cloudDeployment.count({
      where: { project: { teamId }, createdAt: { gte: since } },
    });
  }

  // ── Projects ───────────────────────────────────────────────────────────────────────────────

  projects(teamId: string): Promise<ProjectRow[]> {
    return this.prisma.cloudProject.findMany({
      where: { teamId, deletedAt: null },
      include: projectInclude,
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Every live project of a team, with only what deleting the team needs. */
  teamProjects(teamId: string) {
    return this.prisma.cloudProject.findMany({
      where: { teamId },
      select: {
        id: true,
        slug: true,
        deletedAt: true,
        deployments: { select: { id: true, shortId: true, branch: true } },
        domains: { select: { name: true } },
      },
    });
  }

  /** The domains with the Surface monitor on in the team's live projects. */
  countSurfaceDomains(teamId: string): Promise<number> {
    return this.prisma.cloudDomain.count({
      where: { surfaceMonitor: true, project: { teamId, deletedAt: null } },
    });
  }

  countProjects(teamId: string, db: Db = this.prisma): Promise<number> {
    return db.cloudProject.count({ where: { teamId, deletedAt: null } });
  }

  projectSlugTaken(slug: string): Promise<boolean> {
    return this.prisma.cloudProject.count({ where: { slug } }).then((n) => n > 0);
  }

  createProject(teamId: string, name: string, slug: string): Promise<ProjectRow> {
    return this.prisma.cloudProject.create({
      data: { teamId, name, slug },
      include: projectInclude,
    });
  }

  findProject(id: string): Promise<ProjectRow | null> {
    return this.prisma.cloudProject.findFirst({
      where: { id, deletedAt: null },
      include: projectInclude,
    });
  }

  /** Every live project with password protection on (its markers, architecture 4.13). */
  protectedProjects(): Promise<Array<{ slug: string; protection: CloudProject['protection'] }>> {
    return this.prisma.cloudProject.findMany({
      where: { deletedAt: null, protection: { not: 'OFF' } },
      select: { slug: true, protection: true },
    });
  }

  findProjectBySlug(slug: string): Promise<{ id: string } | null> {
    return this.prisma.cloudProject.findFirst({ where: { slug }, select: { id: true } });
  }

  /**
   * What a project's README badge needs: when its production deployment was made and its latest
   * production build that wasn't canceled. Null for a deleted or suspended project.
   */
  async findBadgeFacts(slug: string): Promise<DeployBadgeFacts | null> {
    const row = await this.prisma.cloudProject.findFirst({
      where: { slug, deletedAt: null, suspendedAt: null },
      select: {
        production: { select: { createdAt: true } },
        builds: {
          where: { target: 'PRODUCTION', status: { not: 'CANCELED' } },
          orderBy: { queuedAt: 'desc' },
          take: 1,
          select: { status: true, queuedAt: true },
        },
      },
    });
    if (!row) return null;
    return { productionAt: row.production?.createdAt ?? null, latestBuild: row.builds[0] ?? null };
  }

  async findProjectByDomain(name: string): Promise<{ id: string } | null> {
    const row = await this.prisma.cloudDomain.findUnique({
      where: { name },
      select: { projectId: true },
    });
    return row ? { id: row.projectId } : null;
  }

  updateProject(id: string, data: Prisma.CloudProjectUncheckedUpdateInput): Promise<ProjectRow> {
    return this.prisma.cloudProject.update({ where: { id }, data, include: projectInclude });
  }

  /**
   * Makes a deployment production and applies the lock change in the same transaction
   * (architecture 4.13 "Production lock after a rollback"), the project's row locked meanwhile so
   * `wasLocked` is exact. A lock keeps an existing one (its date and person); an unlock clears it.
   */
  setProduction(
    id: string,
    deploymentId: string,
    change: LockChange,
    by: string | null,
    now: Date,
  ): Promise<{ wasLocked: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ production_locked_at: Date | null }>>`
        SELECT production_locked_at FROM cloud_projects WHERE id = ${id}::uuid FOR UPDATE`;
      const wasLocked = (rows[0]?.production_locked_at ?? null) !== null;
      await tx.cloudProject.update({
        where: { id },
        data: {
          productionDeploymentId: deploymentId,
          ...(change === 'lock' && !wasLocked
            ? { productionLockedAt: now, productionLockedById: by }
            : {}),
          ...(change === 'unlock' && wasLocked
            ? { productionLockedAt: null, productionLockedById: null }
            : {}),
        },
      });
      return { wasLocked };
    });
  }

  /** A build's deployment becomes production only while production isn't locked; whether it did. */
  async publishUnlessLocked(id: string, deploymentId: string): Promise<boolean> {
    const { count } = await this.prisma.cloudProject.updateMany({
      where: { id, productionLockedAt: null },
      data: { productionDeploymentId: deploymentId },
    });
    return count > 0;
  }

  /** Unlocks production without publishing anything; false when it wasn't locked. */
  async unlockProduction(id: string): Promise<boolean> {
    const { count } = await this.prisma.cloudProject.updateMany({
      where: { id, productionLockedAt: { not: null } },
      data: { productionLockedAt: null, productionLockedById: null },
    });
    return count > 0;
  }

  /** Marks the project deleted (its address stays taken) and drops its deployments and domains. */
  async softDeleteProject(id: string, now: Date): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.cloudProject.update({
        where: { id },
        // Scheduled rebuilds switch off with it (decision 65).
        data: {
          deletedAt: now,
          productionDeploymentId: null,
          rebuildFrequency: 'OFF',
          rebuildNextAt: null,
        },
      }),
      this.prisma.cloudDeployment.deleteMany({ where: { projectId: id } }),
      this.prisma.cloudDomain.deleteMany({ where: { projectId: id } }),
      this.prisma.cloudForm.deleteMany({ where: { projectId: id } }),
      this.prisma.cloudDeployHook.deleteMany({ where: { projectId: id } }),
      // Preview comments go with the project (decision 111).
      this.prisma.cloudCommentThread.deleteMany({ where: { projectId: id } }),
      // So do its statistics: the terms say so.
      this.prisma.cloudAnalyticsEvent.deleteMany({ where: { projectId: id } }),
    ]);
  }

  async purgeDeletedProjects(before: Date): Promise<number> {
    const { count } = await this.prisma.cloudProject.deleteMany({
      where: { deletedAt: { lt: before } },
    });
    return count;
  }

  // ── Deployments ────────────────────────────────────────────────────────────────────────────

  deployments(projectId: string, skip: number, take: number) {
    return this.prisma.$transaction([
      this.prisma.cloudDeployment.findMany({
        where: { projectId },
        include: deploymentInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.cloudDeployment.count({ where: { projectId } }),
    ]);
  }

  shortIdTaken(projectId: string, shortId: string): Promise<boolean> {
    return this.prisma.cloudDeployment.count({ where: { projectId, shortId } }).then((n) => n > 0);
  }

  createDeployment(data: Prisma.CloudDeploymentUncheckedCreateInput): Promise<DeploymentRow> {
    return this.prisma.cloudDeployment.create({ data, include: deploymentInclude });
  }

  findDeployment(projectId: string, id: string): Promise<DeploymentRow | null> {
    return this.prisma.cloudDeployment.findFirst({
      where: { id, projectId },
      include: deploymentInclude,
    });
  }

  /** The ids and branches of a project's preview deployments with a branch, newest first. */
  previewHeads(projectId: string): Promise<Array<{ id: string; branch: string | null }>> {
    return this.prisma.cloudDeployment.findMany({
      where: { projectId, target: 'PREVIEW', branch: { not: null } },
      select: { id: true, branch: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async deleteDeployment(id: string): Promise<void> {
    await this.prisma.cloudDeployment.delete({ where: { id } });
  }

  /** Deployments with `codeqlick.json` rules (their `.cq-rules` markers are put right hourly). */
  deploymentsWithRules() {
    return this.prisma.$queryRaw<Array<{ id: string; config: CloudConfig | null }>>`
      SELECT id, config FROM cloud_deployments WHERE config IS NOT NULL
    `;
  }

  /**
   * Keeps a deployment out of the cleanup unless the project already keeps `max`. The project's
   * row is locked for the count and the update, so concurrent calls can't go past `max`.
   */
  keepDeployment(
    projectId: string,
    id: string,
    max: number,
  ): Promise<'kept' | 'already' | 'full' | 'missing'> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM cloud_projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      const current = await tx.cloudDeployment.findFirst({
        where: { id, projectId },
        select: { keptAt: true },
      });
      if (!current) return 'missing';
      if (current.keptAt) return 'already';
      if (
        (await tx.cloudDeployment.count({ where: { projectId, keptAt: { not: null } } })) >= max
      ) {
        return 'full';
      }
      await tx.cloudDeployment.update({ where: { id }, data: { keptAt: new Date() } });
      return 'kept';
    });
  }

  /**
   * Deletes a deployment only if it is still neither kept nor production (the cleanup's list may
   * be stale by now); true when it was deleted.
   */
  async deleteStaleDeployment(id: string): Promise<boolean> {
    const result = await this.prisma.cloudDeployment.deleteMany({
      where: { id, keptAt: null, productionOf: { is: null } },
    });
    return result.count === 1;
  }

  /** Puts a kept deployment back in the normal window; false when it was not kept. */
  async unkeepDeployment(projectId: string, id: string): Promise<boolean> {
    const result = await this.prisma.cloudDeployment.updateMany({
      where: { id, projectId, keptAt: { not: null } },
      data: { keptAt: null },
    });
    return result.count > 0;
  }

  /**
   * Deployments past the newest `keep` of each project not kept by hand, production left out.
   * Kept ones are neither counted nor returned.
   */
  oldDeployments(keep: number) {
    return this.prisma.$queryRaw<
      Array<{
        id: string;
        short_id: string;
        slug: string;
        project_id: string;
        branch: string | null;
        git_branch: string;
        suspended_at: Date | null;
      }>
    >`
      SELECT d.id, d.short_id, d.project_id, d.branch, p.slug, p.git_branch, p.suspended_at
      FROM (
        SELECT id, short_id, project_id, branch,
               row_number() OVER (PARTITION BY project_id ORDER BY created_at DESC, id DESC) AS n
        FROM cloud_deployments
        WHERE kept_at IS NULL
      ) d
      JOIN cloud_projects p ON p.id = d.project_id
      WHERE d.n > ${keep}
        AND (p.production_deployment_id IS NULL OR p.production_deployment_id <> d.id)
    `;
  }

  // ── Domains ────────────────────────────────────────────────────────────────────────────────

  domains(projectId: string): Promise<CloudDomain[]> {
    return this.prisma.cloudDomain.findMany({
      where: { projectId },
      orderBy: { createdAt: 'asc' },
    });
  }

  countDomains(projectId: string): Promise<number> {
    return this.prisma.cloudDomain.count({ where: { projectId } });
  }

  async domainTaken(name: string): Promise<boolean> {
    const [cloud, managed] = await Promise.all([
      this.prisma.cloudDomain.count({ where: { name } }),
      this.prisma.managedSite.count({
        where: { domain: { in: [name, name.replace(/^www\./, '')] } },
      }),
    ]);
    return cloud + managed > 0;
  }

  createDomain(data: Prisma.CloudDomainUncheckedCreateInput): Promise<CloudDomain> {
    return this.prisma.cloudDomain.create({ data });
  }

  findDomain(projectId: string, id: string): Promise<DomainRow | null> {
    return this.prisma.cloudDomain.findFirst({
      where: { id, projectId },
      include: { project: { include: { team: true } } },
    });
  }

  updateDomain(
    id: string,
    data: {
      state: CloudDomainState;
      verifiedAt?: Date | null;
      checkedAt: Date;
      lastError: string | null;
      /** A domain going back to PENDING stops being monitored (decision 147). */
      surfaceMonitor?: false;
      surfaceNextAt?: null;
    },
  ): Promise<CloudDomain> {
    return this.prisma.cloudDomain.update({ where: { id }, data });
  }

  async deleteDomain(id: string): Promise<void> {
    await this.prisma.cloudDomain.delete({ where: { id } });
  }

  /** Domains whose check is due: not LIVE ones every 10 minutes for a week, then daily; LIVE ones every 6 hours. */
  domainsDue(now: Date): Promise<DomainRow[]> {
    const minutes = (n: number) => new Date(now.getTime() - n * 60_000);
    return this.prisma.cloudDomain.findMany({
      where: {
        project: { deletedAt: null },
        OR: [
          { checkedAt: null },
          {
            state: { not: 'LIVE' },
            createdAt: { gt: minutes(7 * 24 * 60) },
            checkedAt: { lt: minutes(9) },
          },
          { state: { not: 'LIVE' }, checkedAt: { lt: minutes(24 * 60) } },
          { state: 'LIVE', checkedAt: { lt: minutes(6 * 60) } },
        ],
      },
      include: { project: { include: { team: true } } },
      take: 50,
    });
  }

  /** Every verified domain of a project, to republish after promoting or lifting a suspension. */
  liveDomains(projectId: string): Promise<CloudDomain[]> {
    return this.prisma.cloudDomain.findMany({
      where: { projectId, state: { in: ['VERIFIED', 'LIVE', 'ERROR'] } },
    });
  }

  // ── Reports and admin ──────────────────────────────────────────────────────────────────────

  async createReport(data: {
    url: string;
    projectId: string | null;
    reason: CloudReportReason;
    details: string;
    email: string;
  }): Promise<void> {
    await this.prisma.cloudReport.create({ data });
  }

  reports(status: CloudReportStatus, skip: number, take: number) {
    return this.prisma.$transaction([
      this.prisma.cloudReport.findMany({
        where: { status },
        include: { project: { select: { id: true, slug: true, name: true, suspendedAt: true } } },
        orderBy: { createdAt: status === 'OPEN' ? 'asc' : 'desc' },
        skip,
        take,
      }),
      this.prisma.cloudReport.count({ where: { status } }),
    ]);
  }

  async closeReport(id: string, note: string | null, now: Date): Promise<boolean> {
    const { count } = await this.prisma.cloudReport.updateMany({
      where: { id, status: 'OPEN' },
      data: { status: 'CLOSED', note, closedAt: now },
    });
    return count > 0;
  }

  adminTeams(q: string | undefined, skip: number, take: number) {
    const where: Prisma.CloudTeamWhereInput = q
      ? {
          OR: [
            { slug: { contains: q, mode: 'insensitive' } },
            { name: { contains: q, mode: 'insensitive' } },
            { members: { some: { user: { email: { contains: q, mode: 'insensitive' } } } } },
          ],
        }
      : {};
    return this.prisma.$transaction([
      this.prisma.cloudTeam.findMany({
        where,
        include: {
          members: {
            where: { role: 'OWNER' },
            select: { user: { select: { id: true, name: true, email: true } } },
          },
          _count: { select: { members: true, projects: { where: { deletedAt: null } } } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.cloudTeam.count({ where }),
    ]);
  }

  adminProjects(q: string | undefined, suspended: boolean | undefined, skip: number, take: number) {
    const where: Prisma.CloudProjectWhereInput = {
      deletedAt: null,
      ...(suspended === undefined ? {} : { suspendedAt: suspended ? { not: null } : null }),
      ...(q
        ? {
            OR: [
              { slug: { contains: q, mode: 'insensitive' } },
              { name: { contains: q, mode: 'insensitive' } },
              { team: { slug: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    return this.prisma.$transaction([
      this.prisma.cloudProject.findMany({
        where,
        include: { team: true, _count: { select: { deployments: true, domains: true } } },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.cloudProject.count({ where }),
    ]);
  }

  async projectStorage(projectIds: string[]): Promise<Map<string, number>> {
    if (projectIds.length === 0) return new Map();
    const rows = await this.prisma.cloudDeployment.groupBy({
      by: ['projectId'],
      where: { projectId: { in: projectIds } },
      _sum: { sizeBytes: true },
    });
    return new Map(rows.map((row) => [row.projectId, Number(row._sum.sizeBytes ?? 0n)]));
  }

  async teamStorage(teamIds: string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>(teamIds.map((id) => [id, 0]));
    if (teamIds.length === 0) return result;
    // One query for all the teams: the sum of their projects' deployments (as storageBytes does).
    const rows = await this.prisma.$queryRaw<Array<{ team_id: string; bytes: bigint | null }>>`
      SELECT p.team_id, SUM(d.size_bytes)::bigint AS bytes
      FROM cloud_deployments d
      JOIN cloud_projects p ON p.id = d.project_id
      WHERE p.team_id = ANY(${teamIds}::uuid[])
      GROUP BY p.team_id`;
    for (const row of rows) result.set(row.team_id, Number(row.bytes ?? 0n));
    return result;
  }
}

/** A team's events kept by the filters (period and action). */
function eventsWhere(teamId: string, filter: EventsFilter): Prisma.CloudEventWhereInput {
  return {
    teamId,
    ...(filter.since || filter.until
      ? {
          createdAt: {
            ...(filter.since ? { gte: filter.since } : {}),
            ...(filter.until ? { lt: filter.until } : {}),
          },
        }
      : {}),
    ...(filter.action ? { action: filter.action } : {}),
  };
}
