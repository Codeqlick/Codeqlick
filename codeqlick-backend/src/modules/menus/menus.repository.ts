import { Injectable } from '@nestjs/common';
import type {
  Locale,
  Menu,
  MenuReport,
  MenuReportStatus,
  MenuSlugRedirect,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { TranslationLanguage } from './menu-content.js';
import type { LinkedSite } from './menu-link.js';

/** A menu of the owner's list, with the website that shows it. */
export type MenuWithSite = Menu & { site: { projectId: string; project: { name: string } } | null };
/** The website a deleted menu was shown on. */
export interface UnlinkedSite {
  projectId: string;
  projectName: string;
}
/** Raised inside the revision-guarded update when the menu is linked and would become English. */
export class LinkedMenuEnglishError extends Error {
  constructor() {
    super('A menu shown on a website cannot be in English');
  }
}
/** What a save does to the website that shows the menu. */
export interface DirtyRequest {
  /** When the website's next build is due. */
  at: Date;
}

export type MenuWithOwner = Menu & {
  owner: { id: string; name: string; email: string; locale: Locale };
};
export type AdminMenuRow = Menu & {
  owner: {
    id: string;
    name: string;
    email: string;
    menuSubscription: { status: string | null } | null;
  };
  _count: { reports: number };
};
export type ReportRow = MenuReport & {
  menu: { id: string; slug: string; suspendedAt: Date | null } | null;
};
export type RedirectRow = MenuSlugRedirect & { menu: { id: string; ownerId: string } };

/** What a slug change does to the redirect rows. */
export interface SlugMove {
  /** The new slug: its redirect rows (expired, or the owner's own) are deleted first. */
  claim?: string;
  /** The old slug: becomes a redirect until `expiresAt`. */
  leave?: { slug: string; expiresAt: Date };
}

@Injectable()
export class MenusRepository {
  constructor(private readonly prisma: PrismaService) {}

  listByOwner(ownerId: string): Promise<MenuWithSite[]> {
    return this.prisma.menu.findMany({
      where: { ownerId },
      orderBy: { createdAt: 'asc' },
      include: { site: { select: { projectId: true, project: { select: { name: true } } } } },
    });
  }

  /** The website that shows the menu, if any (architecture 4.20, part 2b). */
  async linkedSite(menuId: string): Promise<LinkedSite | null> {
    // One query; `english` is read from the content's JSON in SQL, so the content is not loaded.
    const rows = await this.prisma.$queryRaw<
      Array<Omit<LinkedSite, 'project'> & { projectName: string; clientId: string }>
    >`
      SELECT s.id, s.project_id AS "projectId", s.slug, s.domain,
        s.domain_state::text AS "domainState", s.status::text AS status,
        s.menu_enabled AS "menuEnabled", s.menu_linked_at AS "menuLinkedAt",
        s.menu_built_at AS "menuBuiltAt", s.menu_dirty_at AS "menuDirtyAt",
        COALESCE(s.content ->> 'english', '') = 'true' AS english,
        p.name AS "projectName", p.client_id AS "clientId"
      FROM managed_sites s
      JOIN client_projects p ON p.id = s.project_id
      WHERE s.menu_id = ${menuId}::uuid
    `;
    const row = rows[0];
    if (!row) return null;
    const { projectName, clientId, ...site } = row;
    return { ...site, project: { name: projectName, clientId } };
  }

  /** The role of a user: the owner's, when someone else edits a menu on their behalf. */
  async roleOf(userId: string): Promise<'ADMIN' | 'CLIENT'> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    return user?.role ?? 'CLIENT';
  }

  /**
   * Makes the linked, extra-on website's next build due at `at` unless it is due sooner (the
   * request's whole cost: one UPDATE). A lease further ahead is brought forward. The mark always
   * counts: `menu_dirty_seq` goes up whatever the clocks say, and a finished build clears the due
   * time only if the counter is the one it started with, so a save made during a build can never
   * be settled away.
   */
  async markSiteDirty(menuId: string, at: Date, tx?: Prisma.TransactionClient): Promise<void> {
    await (tx ?? this.prisma).$executeRaw`
      UPDATE managed_sites
      SET menu_dirty_at = LEAST(COALESCE(menu_dirty_at, ${at}::timestamptz), ${at}::timestamptz),
          menu_dirty_seq = menu_dirty_seq + 1
      WHERE menu_id = ${menuId}::uuid AND menu_enabled = true
    `;
  }

  /** The status of the account's Menu paid plan (3e); null without one. */
  async subscriptionStatus(userId: string): Promise<string | null> {
    const row = await this.prisma.menuSubscription.findUnique({
      where: { userId },
      select: { status: true },
    });
    return row?.status ?? null;
  }

  findById(id: string): Promise<Menu | null> {
    return this.prisma.menu.findUnique({ where: { id } });
  }

  /** What serving a photo needs: whether the menu exists and is suspended. */
  findSuspension(id: string): Promise<Pick<Menu, 'suspendedAt'> | null> {
    return this.prisma.menu.findUnique({ where: { id }, select: { suspendedAt: true } });
  }

  /** What refers to the menu's files, for the sweep; null once the menu is gone. */
  findImageRefs(id: string): Promise<Pick<Menu, 'content' | 'logo'> | null> {
    return this.prisma.menu.findUnique({ where: { id }, select: { content: true, logo: true } });
  }

  findBySlug(slug: string): Promise<Menu | null> {
    return this.prisma.menu.findUnique({ where: { slug } });
  }

  findRedirect(slug: string): Promise<RedirectRow | null> {
    return this.prisma.menuSlugRedirect.findUnique({
      where: { slug },
      include: { menu: { select: { id: true, ownerId: true } } },
    });
  }

  /** The redirects still working, newest first. */
  activeRedirects(menuId: string, now: Date): Promise<MenuSlugRedirect[]> {
    return this.prisma.menuSlugRedirect.findMany({
      where: { menuId, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Creates the menu unless the owner already has `max`, under a lock per owner so two requests
   * can't both pass the check. Null when the limit is reached.
   */
  async createWithinLimit(
    ownerId: string,
    max: number,
    data: Prisma.MenuUncheckedCreateInput,
    now: Date,
  ): Promise<Menu | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`menus:${ownerId}`}))`;
      if ((await tx.menu.count({ where: { ownerId } })) >= max) return null;
      await tx.menuSlugRedirect.deleteMany({
        where: { slug: data.slug, OR: [{ expiresAt: { lte: now } }, { menu: { ownerId } }] },
      });
      return tx.menu.create({ data });
    });
  }

  /**
   * Updates the menu if it is still at `revision` (then +1); null when someone saved first. A slug
   * change takes over the new slug's redirect rows and leaves the old one as a redirect.
   */
  async update(
    id: string,
    revision: number,
    data: Prisma.MenuUncheckedUpdateManyInput,
    move: SlugMove,
    now: Date,
    dirty?: DirtyRequest,
  ): Promise<Menu | null> {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.menu.findUnique({ where: { id }, select: { ownerId: true } });
      if (!current) return null;
      const { count } = await tx.menu.updateMany({
        where: { id, revision },
        data: { ...data, revision: { increment: 1 } },
      });
      // Stale revision: nothing else is touched (the transaction would commit it).
      if (count === 0) return null;
      // Checked while this transaction holds the menu's row, and the link is made under the same
      // lock: a race between `language: 'EN'` and linking cannot leave an English menu linked.
      if (data.language === 'EN' && (await tx.managedSite.count({ where: { menuId: id } })) > 0) {
        throw new LinkedMenuEnglishError();
      }
      if (dirty) await this.markSiteDirty(id, dirty.at, tx);
      if (move.claim !== undefined) {
        await tx.menuSlugRedirect.deleteMany({
          where: {
            slug: move.claim,
            OR: [{ expiresAt: { lte: now } }, { menu: { ownerId: current.ownerId } }],
          },
        });
      }
      if (move.leave) {
        // A redirect that exists for that slug is replaced: it always gets the full period.
        await tx.menuSlugRedirect.deleteMany({ where: { slug: move.leave.slug } });
        await tx.menuSlugRedirect.create({
          data: { menuId: id, slug: move.leave.slug, expiresAt: move.leave.expiresAt },
        });
      }
      return tx.menu.findUnique({ where: { id } });
    });
  }

  /**
   * Deletes the menu. A website that showed it loses the link (SetNull) and is due a build at
   * once; it is returned so the caller can log the unlink.
   */
  async delete(id: string, now: Date): Promise<UnlinkedSite | null> {
    // Lock order everywhere: project, then menu, then site. The project to lock is the linked
    // site's, found first without a lock and confirmed once the menu is locked.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const probe = await this.prisma.managedSite.findUnique({
        where: { menuId: id },
        select: { projectId: true },
      });
      const done = await this.prisma.$transaction(async (tx) => {
        if (probe) {
          await tx.$queryRaw`SELECT id FROM client_projects WHERE id = ${probe.projectId}::uuid FOR UPDATE`;
        }
        await tx.$queryRaw`SELECT id FROM menus WHERE id = ${id}::uuid FOR UPDATE`;
        const site = await tx.managedSite.findUnique({
          where: { menuId: id },
          select: { projectId: true, project: { select: { name: true } } },
        });
        // A link was made or moved meanwhile: start again with the right project.
        if ((site?.projectId ?? null) !== (probe?.projectId ?? null)) return undefined;
        if (site) await this.markSiteDirty(id, now, tx);
        await tx.menu.delete({ where: { id } });
        return {
          site: site ? { projectId: site.projectId, projectName: site.project.name } : null,
        };
      });
      if (done) return done.site;
    }
    throw new Error('The menu keeps being linked and unlinked');
  }

  // ---- Public ---------------------------------------------------------------------------------

  /**
   * Enabled, not suspended, indexable menus for the sitemap. `translations` is computed in SQL on
   * the jsonb, so no content is loaded: the same rule as `translationsOf()` of menu-content.ts (a
   * twin counts only on the visible part: not on a hidden item, nor on a category whose items are
   * all hidden, and never in the menu's own language). Stored twins are never empty (normalised on
   * save), so "an object, not {}" is "written".
   */
  sitemap(
    limit: number,
  ): Promise<
    Array<Pick<Menu, 'slug' | 'language' | 'updatedAt'> & { translations: TranslationLanguage[] }>
  > {
    return this.prisma.$queryRaw`
      SELECT m.slug, m.language, m.updated_at AS "updatedAt",
        ARRAY(
          SELECT upper(t.code)
          FROM (VALUES ('en', 1), ('fr', 2), ('de', 3)) AS t(code, position)
          WHERE t.code <> lower(m.language::text)
            AND (
              (jsonb_typeof(m.content -> t.code) = 'object' AND m.content -> t.code <> '{}'::jsonb)
              OR EXISTS (
                SELECT 1
                FROM jsonb_array_elements(
                  CASE WHEN jsonb_typeof(m.content -> 'categories') = 'array'
                    THEN m.content -> 'categories' ELSE '[]'::jsonb END
                ) AS c
                CROSS JOIN LATERAL jsonb_array_elements(
                  CASE WHEN jsonb_typeof(c -> 'items') = 'array'
                    THEN c -> 'items' ELSE '[]'::jsonb END
                ) AS i
                WHERE COALESCE(i ->> 'hidden', 'false') <> 'true'
                  AND (
                    (jsonb_typeof(i -> t.code) = 'object' AND i -> t.code <> '{}'::jsonb)
                    OR (jsonb_typeof(c -> t.code) = 'object' AND c -> t.code <> '{}'::jsonb)
                  )
              )
            )
          ORDER BY t.position
        ) AS translations
      FROM menus m
      WHERE m.enabled = true AND m.suspended_at IS NULL AND m.indexable = true
        AND NOT EXISTS (
          SELECT 1
          FROM managed_sites s
          WHERE s.menu_id = m.id
            AND s.menu_enabled = true
            AND s.domain_state = 'LIVE'
            AND s.menu_linked_at IS NOT NULL
            AND s.menu_built_at IS NOT NULL
            AND s.menu_built_at >= s.menu_linked_at
            AND EXISTS (
              SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(m.content -> 'categories') = 'array'
                  THEN m.content -> 'categories' ELSE '[]'::jsonb END
              ) AS vc
              CROSS JOIN LATERAL jsonb_array_elements(
                CASE WHEN jsonb_typeof(vc -> 'items') = 'array'
                  THEN vc -> 'items' ELSE '[]'::jsonb END
              ) AS vi
              WHERE COALESCE(vi ->> 'hidden', 'false') <> 'true'
            )
        )
      ORDER BY m.slug ASC
      LIMIT ${limit}
    `;
  }

  createReport(data: Prisma.MenuReportUncheckedCreateInput): Promise<MenuReport> {
    return this.prisma.menuReport.create({ data });
  }

  // ---- Admin ----------------------------------------------------------------------------------

  async adminMenus(
    q: string | undefined,
    suspended: boolean | undefined,
    skip: number,
    take: number,
  ): Promise<[AdminMenuRow[], number]> {
    const where: Prisma.MenuWhereInput = {
      ...(q
        ? {
            OR: [
              { slug: { contains: q, mode: 'insensitive' } },
              { businessName: { contains: q, mode: 'insensitive' } },
              { owner: { email: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
      ...(suspended === undefined ? {} : { suspendedAt: suspended ? { not: null } : null }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.menu.findMany({
        where,
        include: {
          owner: {
            select: {
              id: true,
              name: true,
              email: true,
              menuSubscription: { select: { status: true } },
            },
          },
          _count: { select: { reports: { where: { status: 'OPEN' } } } },
        },
        orderBy: { updatedAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.menu.count({ where }),
    ]);
    return [rows, total];
  }

  findWithOwner(id: string): Promise<MenuWithOwner | null> {
    return this.prisma.menu.findUnique({
      where: { id },
      include: { owner: { select: { id: true, name: true, email: true, locale: true } } },
    });
  }

  /** Suspends or lifts; a website that shows the menu is due a build at once. */
  async setSuspension(
    id: string,
    suspendedAt: Date | null,
    reason: string | null,
    now: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.menu.update({ where: { id }, data: { suspendedAt, suspendedReason: reason } });
      await this.markSiteDirty(id, now, tx);
    });
  }

  async reports(
    status: MenuReportStatus,
    skip: number,
    take: number,
  ): Promise<[ReportRow[], number]> {
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.menuReport.findMany({
        where: { status },
        include: { menu: { select: { id: true, slug: true, suspendedAt: true } } },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.menuReport.count({ where: { status } }),
    ]);
    return [rows, total];
  }

  /** Closes an open report; false when there is none (or it was closed already). */
  async closeReport(id: string, note: string | null, now: Date): Promise<boolean> {
    const { count } = await this.prisma.menuReport.updateMany({
      where: { id, status: 'OPEN' },
      data: { status: 'CLOSED', note, closedAt: now },
    });
    return count === 1;
  }

  // ---- Maintenance ----------------------------------------------------------------------------

  async purgeReportsBefore(before: Date): Promise<number> {
    return (await this.prisma.menuReport.deleteMany({ where: { createdAt: { lt: before } } }))
      .count;
  }

  async purgeExpiredRedirects(now: Date): Promise<number> {
    return (await this.prisma.menuSlugRedirect.deleteMany({ where: { expiresAt: { lte: now } } }))
      .count;
  }
}
