import { Injectable } from '@nestjs/common';
import type { ManagedSite, Menu, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { maintenanceOn } from './site-maintenance.js';

const KEEP_REVISIONS = 20;

/** The outcome of linking a menu to a site (architecture 4.20, part 2b). */
export type LinkOutcome =
  | { ok: true; site: SiteRow; previous: { id: string; slug: string } | null }
  | { ok: false; reason: 'NOT_FOUND' | 'ENGLISH' | 'LINKED' };

/** A menu the migration creates (everything but the content is the app's default). */
export type MigratedMenu = Pick<
  Prisma.MenuUncheckedCreateInput,
  'ownerId' | 'kind' | 'businessName' | 'language' | 'currency' | 'title' | 'intro' | 'note'
> & { slug: string; content: Prisma.InputJsonValue };

export type SiteRow = ManagedSite & {
  project: { id: string; name: string; client: { id: string; name: string; email: string } };
};

const include = {
  project: {
    select: { id: true, name: true, client: { select: { id: true, name: true, email: true } } },
  },
} as const;

@Injectable()
export class ManagedSitesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The Citas booking pages of the people of a client account: the owner and their members. */
  bookingPagesOf(clientId: string) {
    return this.prisma.bookingPage.findMany({
      where: { owner: { OR: [{ id: clientId }, { memberOfId: clientId }] } },
      select: { slug: true, title: true, enabled: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  findProject(id: string) {
    return this.prisma.clientProject.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        clientId: true,
        client: { select: { name: true, email: true } },
      },
    });
  }

  findByDraftKey(draftKey: string): Promise<SiteRow | null> {
    return this.prisma.managedSite.findUnique({ where: { draftKey }, include });
  }

  findByProject(projectId: string): Promise<SiteRow | null> {
    return this.prisma.managedSite.findUnique({ where: { projectId }, include });
  }

  findBySlugOrDomain(slug: string, domain: string | null) {
    return this.prisma.managedSite.findFirst({
      where: { OR: [{ slug }, ...(domain ? [{ domain }] : [])] },
      select: { id: true, slug: true, domain: true, projectId: true },
    });
  }

  findByDomain(domain: string) {
    return this.prisma.managedSite.findUnique({ where: { domain }, select: { id: true } });
  }

  // ---- The menu of the website (architecture 4.20, part 2b) -----------------------------------

  findMenu(id: string): Promise<Menu | null> {
    return this.prisma.menu.findUnique({ where: { id } });
  }

  /** The menus of an account that a website can show: in Spanish, not shown by any website. */
  availableMenus(ownerId: string) {
    return this.prisma.menu.findMany({
      where: { ownerId, language: 'ES', site: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true, slug: true, businessName: true, language: true },
    });
  }

  /** The site that shows a menu, if any. */
  siteOfMenu(menuId: string) {
    return this.prisma.managedSite.findUnique({
      where: { menuId },
      select: { id: true, projectId: true },
    });
  }

  /**
   * Links a menu to the site (or switches it from another one). The menu's row is locked while the
   * checks and the link are made, and a menu's change to English takes the same lock, so an
   * English menu is never left linked. The site is due a build, held by `lease`.
   */
  linkMenu(
    siteId: string,
    menuId: string,
    clientId: string,
    now: Date,
    lease: Date,
  ): Promise<LinkOutcome> {
    return this.prisma.$transaction(async (tx): Promise<LinkOutcome> => {
      const rows = await tx.$queryRaw<
        Array<{ ownerId: string; language: string }>
      >`SELECT owner_id AS "ownerId", language::text AS language FROM menus WHERE id = ${menuId}::uuid FOR UPDATE`;
      const menu = rows[0];
      if (!menu || menu.ownerId !== clientId) return { ok: false, reason: 'NOT_FOUND' };
      if (menu.language !== 'ES') return { ok: false, reason: 'ENGLISH' };
      const other = await tx.managedSite.findFirst({
        where: { menuId, NOT: { id: siteId } },
        select: { id: true },
      });
      if (other) return { ok: false, reason: 'LINKED' };
      const current = await tx.managedSite.findUniqueOrThrow({
        where: { id: siteId },
        select: { menuId: true, menuMigratedAt: true },
      });
      const same = current.menuId === menuId;
      const previous =
        current.menuId && !same
          ? await tx.menu.findUnique({
              where: { id: current.menuId },
              select: { id: true, slug: true },
            })
          : null;
      const site = await tx.managedSite.update({
        where: { id: siteId },
        data: {
          menuId,
          ...(same ? {} : { menuLinkedAt: now, menuBuiltAt: null }),
          // A site linked by hand never reads its old `content.menu` again.
          menuMigratedAt: current.menuMigratedAt ?? now,
          menuMigrationNote: null,
          menuDirtyAt: lease,
        },
        include,
      });
      return { ok: true, site, previous };
    });
  }

  /** Unlinks the site's menu; it is due a build, held by `lease`. */
  unlinkMenu(siteId: string, lease: Date): Promise<SiteRow> {
    return this.prisma.managedSite.update({
      where: { id: siteId },
      data: { menuId: null, menuLinkedAt: null, menuBuiltAt: null, menuDirtyAt: lease },
      include,
    });
  }

  /** The slug is a menu's, or an old slug of one still redirecting. */
  async menuSlugTaken(slug: string, now: Date): Promise<boolean> {
    if (await this.prisma.menu.findUnique({ where: { slug }, select: { id: true } })) return true;
    const redirect = await this.prisma.menuSlugRedirect.findUnique({ where: { slug } });
    return !!redirect && redirect.expiresAt > now;
  }

  /**
   * The migration of one site, in one transaction: the menu (above the free limit too), the link
   * and the due build. A crash leaves nothing or all of it.
   */
  migrateMenu(
    siteId: string,
    menu: MigratedMenu,
    now: Date,
    lease: Date,
    note: string | null,
  ): Promise<{ menuId: string; site: SiteRow }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.menuSlugRedirect.deleteMany({ where: { slug: menu.slug, expiresAt: { lte: now } } });
      const created = await tx.menu.create({ data: menu });
      const site = await tx.managedSite.update({
        where: { id: siteId },
        data: {
          menuId: created.id,
          menuLinkedAt: now,
          menuBuiltAt: null,
          menuMigratedAt: now,
          menuMigrationNote: note,
          menuDirtyAt: lease,
        },
        include,
      });
      return { menuId: created.id, site };
    });
  }

  /** Records why the old menu could not be moved (the site keeps building it). */
  setMigrationNote(siteId: string, note: string | null): Promise<SiteRow> {
    return this.prisma.managedSite.update({
      where: { id: siteId },
      data: { menuMigrationNote: note },
      include,
    });
  }

  /** Sites that still show the old menu: extra on, no link, never migrated. */
  unmigratedSites(): Promise<SiteRow[]> {
    return this.prisma.managedSite.findMany({
      where: { menuEnabled: true, menuId: null, menuMigratedAt: null },
      orderBy: { createdAt: 'asc' },
      include,
    });
  }

  /** Sites whose build for a menu change is due. */
  dueMenuBuilds(now: Date, take: number) {
    return this.prisma.managedSite.findMany({
      where: { menuDirtyAt: { lte: now } },
      orderBy: { menuDirtyAt: 'asc' },
      take,
      select: { id: true, projectId: true, menuDirtyAt: true },
    });
  }

  /** Takes the due time of a site as the lease; false when another run (or a save) moved it. */
  async claimMenuBuild(siteId: string, seen: Date, lease: Date): Promise<boolean> {
    const { count } = await this.prisma.managedSite.updateMany({
      where: { id: siteId, menuDirtyAt: seen },
      data: { menuDirtyAt: lease },
    });
    return count === 1;
  }

  /**
   * After a successful build: clears the due time only while it still holds the lease's value, so
   * a save made during the build keeps its own.
   */
  async settleMenuBuild(projectId: string, lease: Date): Promise<void> {
    await this.prisma.managedSite.updateMany({
      where: { projectId, menuDirtyAt: lease },
      data: { menuDirtyAt: null },
    });
  }

  /** Sites with a domain of their own, for the domain checks. */
  withDomain(): Promise<SiteRow[]> {
    return this.prisma.managedSite.findMany({ where: { domain: { not: null } }, include });
  }

  /** Sites live on their domain whose report for `month` (`yyyy-mm`) hasn't gone out. */
  reportsDue(month: string): Promise<SiteRow[]> {
    return this.prisma.managedSite.findMany({
      where: {
        domainState: 'LIVE',
        OR: [{ reportedMonth: null }, { reportedMonth: { lt: month } }],
      },
      include,
    });
  }

  /** The active people of a client account who want the monthly report. */
  reportRecipients(accountId: string) {
    return this.prisma.user.findMany({
      where: {
        OR: [{ id: accountId }, { memberOfId: accountId }],
        isActive: true,
        monthlyReport: true,
        registeredAt: { not: null },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, email: true, locale: true },
    });
  }

  /** The project's uptime checks in [from, to). */
  checksBetween(projectId: string, from: Date, to: Date) {
    return this.prisma.siteCheck.findMany({
      where: { monitor: { projectId }, checkedAt: { gte: from, lt: to } },
      select: { ok: true },
    });
  }

  /**
   * The maintenance plan's included change requests opened between two instants (decision 110);
   * null when the project's plan isn't on.
   */
  async maintenanceUsage(projectId: string, from: Date, to: Date): Promise<number | null> {
    const project = await this.prisma.clientProject.findUnique({
      where: { id: projectId },
      select: { maintenanceStatus: true, maintenanceIncludedReason: true },
    });
    if (!project || !maintenanceOn(project.maintenanceStatus, project.maintenanceIncludedReason)) {
      return null;
    }
    return this.prisma.supportTicket.count({
      where: { projectId, maintenanceIncluded: true, createdAt: { gte: from, lt: to } },
    });
  }

  /** Messages sent through the project's form between two `yyyy-mm-dd` days, both included. */
  async formMessagesBetween(projectId: string, first: string, last: string): Promise<number> {
    const days = await this.prisma.siteFormDay.findMany({
      where: {
        form: { projectId },
        day: { gte: new Date(`${first}T00:00:00Z`), lte: new Date(`${last}T00:00:00Z`) },
      },
      select: { count: true },
    });
    return days.reduce((sum, day) => sum + day.count, 0);
  }

  list(): Promise<SiteRow[]> {
    return this.prisma.managedSite.findMany({ include, orderBy: { createdAt: 'desc' } });
  }

  create(data: Prisma.ManagedSiteUncheckedCreateInput): Promise<SiteRow> {
    return this.prisma.managedSite.create({ data, include });
  }

  update(id: string, data: Prisma.ManagedSiteUncheckedUpdateInput): Promise<SiteRow> {
    return this.prisma.managedSite.update({ where: { id }, data, include });
  }

  /**
   * Deletes the site (its revisions go with it); the project loses its addresses and its monitor
   * is turned off.
   */
  async remove(siteId: string, projectId: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.managedSite.delete({ where: { id: siteId } }),
      this.prisma.clientProject.update({
        where: { id: projectId },
        data: { stagingUrl: null, productionUrl: null },
      }),
      this.prisma.siteMonitor.updateMany({ where: { projectId }, data: { enabled: false } }),
    ]);
  }

  /** The project's preview (staging) and live (production) addresses follow the site's. */
  async setProjectUrls(projectId: string, stagingUrl: string, productionUrl: string) {
    await this.prisma.clientProject.update({
      where: { id: projectId },
      data: { stagingUrl, productionUrl },
    });
  }

  /** Keeps the content before a change; only the latest revisions are kept. */
  async addRevision(siteId: string, content: Prisma.InputJsonValue, authorId: string | null) {
    await this.prisma.managedSiteRevision.create({ data: { siteId, content, authorId } });
    const old = await this.prisma.managedSiteRevision.findMany({
      where: { siteId },
      orderBy: { createdAt: 'desc' },
      skip: KEEP_REVISIONS,
      select: { id: true },
    });
    if (old.length > 0) {
      await this.prisma.managedSiteRevision.deleteMany({
        where: { id: { in: old.map((row) => row.id) } },
      });
    }
  }

  revisions(siteId: string) {
    return this.prisma.managedSiteRevision.findMany({
      where: { siteId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, author: { select: { name: true } } },
    });
  }

  findRevision(siteId: string, id: string) {
    return this.prisma.managedSiteRevision.findFirst({ where: { id, siteId } });
  }
}
