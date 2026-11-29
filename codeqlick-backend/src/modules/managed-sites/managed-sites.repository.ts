import { isDeepStrictEqual } from 'node:util';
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
   * Links a menu to the site (or switches it from another one). Locks are always taken in this
   * order, here and in the transfer, the menu's deletion and the migration: **project, then menu,
   * then site**. With the project locked its client is the one the menu's owner must match (a
   * transfer cannot slip in between), and the menu's row is locked while the checks and the link
   * are made, so a change to English (which takes the same lock) cannot leave an English menu
   * linked. The site is due a build now (the job makes it; the request does not wait for it).
   * `menuBuiltAt` is left alone: it says what the online site still has until it is rebuilt.
   */
  linkMenu(siteId: string, projectId: string, menuId: string, now: Date): Promise<LinkOutcome> {
    return this.prisma.$transaction(async (tx): Promise<LinkOutcome> => {
      const projects = await tx.$queryRaw<
        Array<{ clientId: string }>
      >`SELECT client_id AS "clientId" FROM client_projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      const rows = await tx.$queryRaw<
        Array<{ ownerId: string; language: string }>
      >`SELECT owner_id AS "ownerId", language::text AS language FROM menus WHERE id = ${menuId}::uuid FOR UPDATE`;
      const menu = rows[0];
      if (!projects[0] || !menu || menu.ownerId !== projects[0].clientId) {
        return { ok: false, reason: 'NOT_FOUND' };
      }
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
          // Taken here, after the locks, on the clock builds use for `startedAt`: a build that
          // started before this commit is not taken as made after the link (and `menuDirtySeq`
          // below forces another build anyway).
          ...(same ? {} : { menuLinkedAt: new Date() }),
          // A site linked by hand never reads its old `content.menu` again.
          menuMigratedAt: current.menuMigratedAt ?? now,
          menuMigrationNote: null,
          menuDirtyAt: now,
          menuDirtySeq: { increment: 1 },
        },
        include,
      });
      return { ok: true, site, previous };
    });
  }

  /**
   * Unlinks the site's menu; it is due a build now. `menuBuiltAt` stays: `/carta` is online until
   * the rebuild, and the rebuild clears it.
   */
  unlinkMenu(siteId: string, now: Date): Promise<SiteRow> {
    return this.prisma.managedSite.update({
      where: { id: siteId },
      data: { menuId: null, menuLinkedAt: null, menuDirtyAt: now, menuDirtySeq: { increment: 1 } },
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
   * and the due build. Project, then site are locked (the lock order of `linkMenu`) and what was
   * planned is checked again under the locks: the site is still unlinked, unmigrated, with the
   * extra on, the project still the planned client's and the content and draft the ones the plan
   * was made from. Anything else answers `STALE` and writes nothing, so a double click, a client's
   * edit, a manual link or a transfer in the meantime are never overwritten.
   */
  migrateMenu(
    siteId: string,
    projectId: string,
    planned: { content: unknown; draftContent: unknown },
    menu: MigratedMenu,
    now: Date,
    note: string | null,
  ): Promise<
    { ok: true; menuId: string; site: SiteRow } | { ok: false; reason: 'STALE' | 'SLUG_TAKEN' }
  > {
    return this.prisma.$transaction(async (tx) => {
      const projects = await tx.$queryRaw<
        Array<{ clientId: string }>
      >`SELECT client_id AS "clientId" FROM client_projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM managed_sites WHERE id = ${siteId}::uuid FOR UPDATE`;
      const current = await tx.managedSite.findUnique({ where: { id: siteId } });
      if (
        !projects[0] ||
        projects[0].clientId !== menu.ownerId ||
        !current ||
        current.projectId !== projectId ||
        current.menuId !== null ||
        current.menuMigratedAt !== null ||
        !current.menuEnabled ||
        !isDeepStrictEqual(current.content, planned.content) ||
        !isDeepStrictEqual(current.draftContent ?? null, planned.draftContent ?? null)
      ) {
        return { ok: false as const, reason: 'STALE' as const };
      }
      if (await this.menuSlugTakenIn(tx, menu.slug, now)) {
        return { ok: false as const, reason: 'SLUG_TAKEN' as const };
      }
      await tx.menuSlugRedirect.deleteMany({ where: { slug: menu.slug, expiresAt: { lte: now } } });
      const created = await tx.menu.create({ data: menu });
      const site = await tx.managedSite.update({
        where: { id: siteId },
        data: {
          menuId: created.id,
          menuLinkedAt: new Date(),
          menuMigratedAt: now,
          menuMigrationNote: note,
          menuDirtyAt: now,
          menuDirtySeq: { increment: 1 },
        },
        include,
      });
      return { ok: true as const, menuId: created.id, site };
    });
  }

  private async menuSlugTakenIn(
    tx: Prisma.TransactionClient,
    slug: string,
    now: Date,
  ): Promise<boolean> {
    if (await tx.menu.findUnique({ where: { slug }, select: { id: true } })) return true;
    const redirect = await tx.menuSlugRedirect.findUnique({ where: { slug } });
    return !!redirect && redirect.expiresAt > now;
  }

  /** Records why the old menu could not be moved (the site keeps building it). */
  async setMigrationNote(siteId: string, note: string | null): Promise<void> {
    // Not over a site that was migrated meanwhile.
    await this.prisma.managedSite.updateMany({
      where: { id: siteId, menuId: null, menuMigratedAt: null },
      data: { menuMigrationNote: note },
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

  /**
   * Takes the due time of a site as the lease; returns the save counter the build starts from, or
   * null when another run (or a save) moved the due time first. Atomic: one UPDATE on the value
   * that was seen. (A site being built by this process is skipped by the job before this; the
   * `status` column is not used, since nothing resets it after a crash.)
   */
  async claimMenuBuild(siteId: string, seen: Date, lease: Date): Promise<number | null> {
    const rows = await this.prisma.$queryRaw<Array<{ seq: number }>>`
      UPDATE managed_sites
      SET menu_dirty_at = ${lease}::timestamptz
      WHERE id = ${siteId}::uuid AND menu_dirty_at = ${seen}::timestamptz
      RETURNING menu_dirty_seq AS seq
    `;
    return rows[0]?.seq ?? null;
  }

  /**
   * After a successful build: clears the due time only while it still holds the lease's value and
   * no save has counted since (`seq`), so a save made during the build is never settled away,
   * whatever the clocks say.
   */
  async settleMenuBuild(projectId: string, lease: Date, seq: number): Promise<void> {
    await this.prisma.managedSite.updateMany({
      where: { projectId, menuDirtyAt: lease, menuDirtySeq: seq },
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
    // Lock order everywhere: project, then menu, then site.
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM client_projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      await tx.managedSite.delete({ where: { id: siteId } });
      await tx.clientProject.update({
        where: { id: projectId },
        data: { stagingUrl: null, productionUrl: null },
      });
      await tx.siteMonitor.updateMany({ where: { projectId }, data: { enabled: false } });
    });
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
