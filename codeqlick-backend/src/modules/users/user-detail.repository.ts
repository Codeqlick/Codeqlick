import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { liveSessionsWhere } from '../auth/auth.repository.js';

/** How many rows of each list the detail carries. */
export const DETAIL_LIST_LIMIT = 20;
export const DETAIL_ACTIVITY_LIMIT = 10;

const newest = { createdAt: 'desc' } as const;
const take = DETAIL_LIST_LIMIT;

/** A project of a team, as the detail shows it. */
export type TeamProjectRow = {
  id: string;
  slug: string;
  name: string;
  suspendedAt: Date | null;
  lastDeployedAt: Date | null;
};

/**
 * Everything the admin's page of a person reads, one query per list, run together. Every select
 * is explicit: no password, secret, token hash, address or browser, no menu content.
 */
@Injectable()
export class UserDetailRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The account's own facts; null when there is no such person. */
  findAccount(id: string) {
    return this.prisma.user.findUnique({
      where: { id },
      select: {
        createdAt: true,
        registeredAt: true,
        signupApp: true,
        locale: true,
        totpEnabledAt: true,
        memberOf: { select: { id: true, name: true } },
        _count: {
          select: {
            passkeys: true,
            meetingRooms: true,
            bookingPages: true,
            cloudMemberships: true,
            menus: true,
          },
        },
      },
    });
  }

  /**
   * How many sign-ins are open (as the account's own sessions list counts them) and the newest
   * activity of any kept session, revoked ones too.
   */
  async sessions(userId: string, now: Date): Promise<{ count: number; lastActiveAt: Date | null }> {
    const [open, latest] = await Promise.all([
      this.prisma.session.count({ where: liveSessionsWhere(userId, now) }),
      this.prisma.session.aggregate({ where: { userId }, _max: { createdAt: true } }),
    ]);
    return { count: open, lastActiveAt: latest._max.createdAt };
  }

  /**
   * The teams they belong to, newest membership first, with their projects.
   */
  async teams(userId: string) {
    const where: Prisma.CloudMemberWhereInput = { userId };
    const [total, rows] = await Promise.all([
      this.prisma.cloudMember.count({ where }),
      this.prisma.cloudMember.findMany({
        where,
        orderBy: newest,
        take,
        select: {
          role: true,
          team: {
            select: {
              id: true,
              slug: true,
              name: true,
              plan: true,
              subscriptionStatus: true,
              currentPeriodEnd: true,
              cancelAtPeriodEnd: true,
              subscriptionAmountCents: true,
              _count: {
                select: { members: true, projects: { where: { deletedAt: null } } },
              },
            },
          },
        },
      }),
    ]);
    const ids = rows.map((row) => row.team.id);
    const projects = await this.teamProjects(ids);
    return { total, rows, projects };
  }

  /**
   * The newest 20 projects (not deleted) of each team, in one ranked query: a relation `take`
   * would load one list per team, or all of them. `lastDeployedAt` is when production last moved.
   */
  private async teamProjects(teamIds: string[]): Promise<Map<string, TeamProjectRow[]>> {
    const byTeam = new Map<string, TeamProjectRow[]>();
    if (teamIds.length === 0) return byTeam;
    const rows = await this.prisma.$queryRaw<Array<TeamProjectRow & { teamId: string }>>`
      SELECT ranked.id, ranked.slug, ranked.name, ranked.team_id AS "teamId",
             ranked.suspended_at AS "suspendedAt", ranked.deployed_at AS "lastDeployedAt"
      FROM (
        SELECT p.id, p.slug, p.name, p.team_id, p.suspended_at, d.created_at AS deployed_at,
               ROW_NUMBER() OVER (PARTITION BY p.team_id ORDER BY p.created_at DESC, p.id) AS rank
        FROM cloud_projects p
        LEFT JOIN cloud_deployments d ON d.id = p.production_deployment_id
        WHERE p.team_id = ANY(${teamIds}::uuid[]) AND p.deleted_at IS NULL
      ) ranked
      WHERE ranked.rank <= ${DETAIL_LIST_LIMIT}
      ORDER BY ranked.team_id, ranked.rank`;
    for (const { teamId, ...row } of rows) {
      byTeam.set(teamId, [...(byTeam.get(teamId) ?? []), row]);
    }
    return byTeam;
  }

  async projects(clientId: string) {
    const where: Prisma.ClientProjectWhereInput = { clientId };
    const [total, rows] = await Promise.all([
      this.prisma.clientProject.count({ where }),
      this.prisma.clientProject.findMany({
        where,
        orderBy: newest,
        take,
        select: {
          id: true,
          name: true,
          phase: true,
          progress: true,
          productionUrl: true,
          maintenanceStatus: true,
          createdAt: true,
        },
      }),
    ]);
    return { total, rows };
  }

  async proposals(clientId: string) {
    const where: Prisma.ProposalWhereInput = { clientId };
    const [total, rows] = await Promise.all([
      this.prisma.proposal.count({ where }),
      this.prisma.proposal.findMany({
        where,
        orderBy: newest,
        take,
        select: {
          id: true,
          number: true,
          title: true,
          status: true,
          currency: true,
          validUntil: true,
          createdAt: true,
          items: { select: { quantity: true, unitPrice: true } },
        },
      }),
    ]);
    return { total, rows };
  }

  async tickets(clientId: string) {
    const where: Prisma.SupportTicketWhereInput = { clientId };
    const [total, rows] = await Promise.all([
      this.prisma.supportTicket.count({ where }),
      this.prisma.supportTicket.findMany({
        where,
        orderBy: newest,
        take,
        select: { id: true, number: true, title: true, status: true, createdAt: true },
      }),
    ]);
    return { total, rows };
  }

  /** The Menu plan's state (never Stripe's ids). */
  menuPlan(userId: string) {
    return this.prisma.menuSubscription.findUnique({
      where: { userId },
      select: {
        status: true,
        currentPeriodEnd: true,
        cancelAtPeriodEnd: true,
        amountCents: true,
      },
    });
  }

  async menus(ownerId: string) {
    const where: Prisma.MenuWhereInput = { ownerId };
    const [total, rows] = await Promise.all([
      this.prisma.menu.count({ where }),
      this.prisma.menu.findMany({
        where,
        orderBy: newest,
        take,
        // Not its content.
        select: {
          id: true,
          slug: true,
          businessName: true,
          enabled: true,
          suspendedAt: true,
          createdAt: true,
        },
      }),
    ]);
    return { total, rows };
  }

  async meetingRooms(ownerId: string) {
    const where: Prisma.MeetingRoomWhereInput = { ownerId };
    const [total, rows] = await Promise.all([
      this.prisma.meetingRoom.count({ where }),
      this.prisma.meetingRoom.findMany({
        where,
        orderBy: newest,
        take,
        select: { id: true, title: true, lastUsedAt: true, createdAt: true },
      }),
    ]);
    return { total, rows };
  }

  async bookingPages(ownerId: string) {
    const where: Prisma.BookingPageWhereInput = { ownerId };
    const [total, rows] = await Promise.all([
      this.prisma.bookingPage.count({ where }),
      this.prisma.bookingPage.findMany({
        where,
        orderBy: newest,
        take,
        select: { id: true, title: true, slug: true, enabled: true, createdAt: true },
      }),
    ]);
    return { total, rows };
  }

  /** What they did, or was done to their account: never the details. */
  activity(userId: string) {
    return this.prisma.activityLog.findMany({
      where: {
        OR: [
          { actorId: userId },
          // Entries that store the person's id as their target: the team's changes to the
          // account, the account's own, and the Menu plan's (which has no actor).
          { targetType: { in: ['user', 'account'] }, targetId: userId },
          { targetType: 'menu', action: 'menu.plan_changed', targetId: userId },
        ],
      },
      orderBy: newest,
      take: DETAIL_ACTIVITY_LIMIT,
      select: {
        id: true,
        action: true,
        actorName: true,
        targetType: true,
        targetLabel: true,
        createdAt: true,
      },
    });
  }
}
