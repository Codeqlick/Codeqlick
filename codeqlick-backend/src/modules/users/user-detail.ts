import type {
  CloudPlan,
  CloudRole,
  MaintenanceStatus,
  ProjectPhase,
  ProposalStatus,
  TicketStatus,
} from '../../generated/prisma/client.js';
import { proposalExpired, proposalTotal } from '../proposals/proposal-total.js';
import { appsOf, signupAppOf } from './account-kind.js';
import type { UserDetailRepository } from './user-detail.repository.js';

/** At most 20 rows, newest first, with how many there are in all. */
export type Listed<T> = { total: number; items: T[] };

type Plan = {
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  amountCents: number | null;
};

/** `GET /admin/users/:id/detail` (architecture 4.21). */
export type AdminUserDetail = {
  account: {
    createdAt: string;
    registeredAt: string | null;
    signupApp: string | null;
    apps: string[];
    twoFactor: boolean;
    passkeys: number;
    sessions: number;
    lastActiveAt: string | null;
    memberOf: { id: string; name: string } | null;
  };
  teams: Listed<{
    id: string;
    slug: string;
    name: string;
    role: CloudRole;
    plan: CloudPlan;
    subscription: Plan | null;
    members: number;
    storageBytes: number;
    projects: Listed<{
      id: string;
      slug: string;
      name: string;
      url: string;
      suspendedAt: string | null;
      lastDeployedAt: string | null;
    }>;
  }>;
  projects: Listed<{
    id: string;
    name: string;
    phase: ProjectPhase;
    progress: number;
    siteUrl: string | null;
    maintenance: MaintenanceStatus;
    createdAt: string;
  }>;
  proposals: Listed<{
    id: string;
    number: number;
    title: string;
    status: ProposalStatus;
    total: number;
    currency: string;
    expired: boolean;
    createdAt: string;
  }>;
  tickets: Listed<{
    id: string;
    number: number;
    title: string;
    status: TicketStatus;
    createdAt: string;
  }>;
  menuPlan: Plan | null;
  menus: Listed<{
    id: string;
    slug: string;
    businessName: string;
    url: string;
    enabled: boolean;
    suspendedAt: string | null;
    createdAt: string;
  }>;
  meetingRooms: Listed<{
    id: string;
    title: string;
    lastUsedAt: string | null;
    createdAt: string;
  }>;
  bookingPages: Listed<{
    id: string;
    title: string;
    slug: string;
    url: string;
    enabled: boolean;
    createdAt: string;
  }>;
  activity: {
    id: string;
    action: string;
    actorName: string;
    targetType: string;
    targetLabel: string | null;
    createdAt: string;
  }[];
};

/** What the repository read, and the public addresses the service builds. */
export type DetailSource = {
  account: NonNullable<Awaited<ReturnType<UserDetailRepository['findAccount']>>>;
  sessions: Awaited<ReturnType<UserDetailRepository['sessions']>>;
  teams: Awaited<ReturnType<UserDetailRepository['teams']>> & { storage: Map<string, number> };
  projects: Awaited<ReturnType<UserDetailRepository['projects']>>;
  proposals: Awaited<ReturnType<UserDetailRepository['proposals']>>;
  tickets: Awaited<ReturnType<UserDetailRepository['tickets']>>;
  menuPlan: Awaited<ReturnType<UserDetailRepository['menuPlan']>>;
  menus: Awaited<ReturnType<UserDetailRepository['menus']>>;
  meetingRooms: Awaited<ReturnType<UserDetailRepository['meetingRooms']>>;
  bookingPages: Awaited<ReturnType<UserDetailRepository['bookingPages']>>;
  activity: Awaited<ReturnType<UserDetailRepository['activity']>>;
};

export type DetailUrls = {
  project: (slug: string) => string;
  menu: (slug: string) => string;
  bookingPage: (slug: string) => string;
};

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

/** The plan of a subscription; none while it has no state (never subscribed). */
function planOf(
  row: {
    status: string | null;
    currentPeriodEnd: Date | null;
    cancelAtPeriodEnd: boolean;
    amountCents: number | null;
  } | null,
): Plan | null {
  if (!row?.status) return null;
  return {
    status: row.status,
    currentPeriodEnd: iso(row.currentPeriodEnd),
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    amountCents: row.amountCents,
  };
}

/** Builds the answer from what was read; no query, no secret. */
export function toUserDetail(
  source: DetailSource,
  urls: DetailUrls,
  today: string,
): AdminUserDetail {
  const { account } = source;
  return {
    account: {
      createdAt: account.createdAt.toISOString(),
      registeredAt: iso(account.registeredAt),
      signupApp: signupAppOf(account),
      apps: appsOf(account),
      twoFactor: account.totpEnabledAt !== null,
      passkeys: account._count.passkeys,
      sessions: source.sessions.count,
      lastActiveAt: iso(source.sessions.lastActiveAt),
      memberOf: account.memberOf,
    },
    teams: {
      total: source.teams.total,
      items: source.teams.rows.map(({ role, team }) => ({
        id: team.id,
        slug: team.slug,
        name: team.name,
        role,
        plan: team.plan,
        subscription: planOf({
          status: team.subscriptionStatus,
          currentPeriodEnd: team.currentPeriodEnd,
          cancelAtPeriodEnd: team.cancelAtPeriodEnd,
          amountCents: team.subscriptionAmountCents,
        }),
        members: team._count.members,
        storageBytes: source.teams.storage.get(team.id) ?? 0,
        projects: {
          total: team._count.projects,
          items: (source.teams.projects.get(team.id) ?? []).map((project) => ({
            id: project.id,
            slug: project.slug,
            name: project.name,
            url: urls.project(project.slug),
            suspendedAt: iso(project.suspendedAt),
            lastDeployedAt: iso(project.lastDeployedAt),
          })),
        },
      })),
    },
    projects: {
      total: source.projects.total,
      items: source.projects.rows.map((row) => ({
        id: row.id,
        name: row.name,
        phase: row.phase,
        progress: row.progress,
        siteUrl: row.productionUrl,
        maintenance: row.maintenanceStatus,
        createdAt: row.createdAt.toISOString(),
      })),
    },
    proposals: {
      total: source.proposals.total,
      items: source.proposals.rows.map((row) => ({
        id: row.id,
        number: row.number,
        title: row.title,
        status: row.status,
        total: proposalTotal(row.items),
        currency: row.currency,
        expired: proposalExpired(
          row.status,
          row.validUntil?.toISOString().slice(0, 10) ?? null,
          today,
        ),
        createdAt: row.createdAt.toISOString(),
      })),
    },
    tickets: {
      total: source.tickets.total,
      items: source.tickets.rows.map((row) => ({
        id: row.id,
        number: row.number,
        title: row.title,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
    },
    menuPlan: planOf(source.menuPlan),
    menus: {
      total: source.menus.total,
      items: source.menus.rows.map((row) => ({
        id: row.id,
        slug: row.slug,
        businessName: row.businessName,
        url: urls.menu(row.slug),
        enabled: row.enabled,
        suspendedAt: iso(row.suspendedAt),
        createdAt: row.createdAt.toISOString(),
      })),
    },
    meetingRooms: {
      total: source.meetingRooms.total,
      items: source.meetingRooms.rows.map((row) => ({
        id: row.id,
        title: row.title,
        lastUsedAt: iso(row.lastUsedAt),
        createdAt: row.createdAt.toISOString(),
      })),
    },
    bookingPages: {
      total: source.bookingPages.total,
      items: source.bookingPages.rows.map((row) => ({
        id: row.id,
        title: row.title,
        slug: row.slug,
        url: urls.bookingPage(row.slug),
        enabled: row.enabled,
        createdAt: row.createdAt.toISOString(),
      })),
    },
    activity: source.activity.map((row) => ({
      id: row.id,
      action: row.action,
      actorName: row.actorName,
      targetType: row.targetType,
      targetLabel: row.targetLabel,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
