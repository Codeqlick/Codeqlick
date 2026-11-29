import {
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { ActivityService, type ActivityActor } from '../activity/activity.service.js';
import { renderEmail } from '../mail/email-layout.js';
import { MailService } from '../mail/mail.service.js';
import { ManagedSitesRepository, type SiteRow } from './managed-sites.repository.js';
import { ManagedSitesService } from './managed-sites.service.js';
import { issueNote, planMenuMigration, slugCandidates } from './menu-migration.js';

/** The answer of `POST /admin/projects/:id/site/menu/migrate` (architecture 4.20). */
export interface MenuMigrationResult {
  result: 'MIGRATED' | 'SKIPPED' | 'NEEDS_ATTENTION';
  menuId?: string;
  issues: Array<{ path: string; message: string }>;
}

/** First run some minutes after start-up, once. */
const FIRST_RUN_DELAY_MS = 2 * 60_000;

/** The migration is nobody's action: it is logged under this system actor. */
const SYSTEM_ACTOR: ActivityActor = { id: null, name: 'Menu migration' };

/**
 * The one-off move of the sites' old `content.menu` into a menu of the Menu app (architecture
 * 4.20, part 2b). Idempotent: a site with `menuMigratedAt` or a link is skipped, and the menu, the
 * link and the due build are written in one transaction. The old JSON is never touched.
 */
@Injectable()
export class MenuMigrationService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(MenuMigrationService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly repository: ManagedSitesRepository,
    private readonly sites: ManagedSitesService,
    private readonly activity: ActivityService,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.nodeEnv === 'test') return;
    this.timer = setTimeout(() => void this.run(), FIRST_RUN_DELAY_MS).unref();
  }

  onApplicationShutdown(): void {
    clearTimeout(this.timer);
  }

  /**
   * Moves every site that has an old menu, one after the other, and emails the team inbox once
   * with the sites that need attention. Never throws.
   */
  async run(now = new Date()): Promise<{ migrated: number; attention: number }> {
    let migrated = 0;
    const attention: Array<{ site: SiteRow; issues: MenuMigrationResult['issues'] }> = [];
    try {
      const candidates = (await this.repository.unmigratedSites()).filter(
        (site) => (site.content as { menu?: unknown }).menu !== undefined,
      );
      for (const site of candidates) {
        try {
          // Each site is read again: the list is old by the time its turn comes.
          const outcome = await this.migrateSite(site.projectId, now);
          if (outcome.result === 'MIGRATED') migrated += 1;
          if (outcome.result === 'NEEDS_ATTENTION')
            attention.push({ site, issues: outcome.issues });
        } catch (error) {
          this.logger.error(`Menu migration of ${site.slug} failed: ${String(error)}`);
        }
      }
      if (attention.length > 0) await this.emailTeam(attention);
    } catch (error) {
      this.logger.error(`Menu migration failed: ${String(error)}`);
    }
    if (migrated + attention.length > 0) {
      this.logger.log(`Menu migration: ${migrated} moved, ${attention.length} need attention`);
    }
    return { migrated, attention: attention.length };
  }

  /** The admin's "Move the old menu" (404 without a managed site). */
  async migrate(projectId: string, now = new Date()): Promise<MenuMigrationResult> {
    if (!(await this.repository.findByProject(projectId))) {
      throw new NotFoundException('The project has no managed site');
    }
    return this.migrateSite(projectId, now);
  }

  /**
   * Moves one site. The site is read here, planned from what was read and written only if it is
   * still exactly that under the locks of the transaction (see `migrateMenu`); when it changed
   * meanwhile it is read and planned again (a few tries), and when it was migrated or linked by
   * someone else it is `SKIPPED`.
   */
  async migrateSite(projectId: string, now: Date): Promise<MenuMigrationResult> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const site = await this.repository.findByProject(projectId);
      const old = (site?.content as { menu?: unknown } | undefined)?.menu;
      // Migrated or linked: done. The extra off: nothing is created (the old JSON stays).
      if (!site || site.menuMigratedAt || site.menuId || !site.menuEnabled || old === undefined) {
        return { result: 'SKIPPED', issues: [] };
      }
      const plan = planMenuMigration(site, site.project.client.id);
      if (!plan.ok) return this.needsAttention(site, plan.issues);
      const moved = await this.move(site, plan, now);
      if (moved !== 'STALE') return moved;
    }
    return { result: 'SKIPPED', issues: [] };
  }

  private async move(
    site: SiteRow,
    plan: Extract<ReturnType<typeof planMenuMigration>, { ok: true }>,
    now: Date,
  ): Promise<MenuMigrationResult | 'STALE'> {
    const lease = this.sites.lease();
    const note =
      plan.normalized.length > 0
        ? `Control characters were turned into spaces in: ${plan.normalized.join(', ')}`.slice(
            0,
            2000,
          )
        : null;
    for (const slug of slugCandidates(site.slug)) {
      let moved;
      try {
        moved = await this.repository.migrateMenu(
          site.id,
          site.projectId,
          { content: site.content, draftContent: site.draftContent },
          {
            ownerId: site.project.client.id,
            slug,
            kind: 'MENU',
            businessName: plan.menu.businessName,
            language: 'ES',
            currency: 'EUR',
            title: plan.menu.title,
            intro: plan.menu.intro,
            note: plan.menu.note,
            content: plan.menu.content as unknown as Prisma.InputJsonValue,
          },
          now,
          lease,
          note,
        );
      } catch (error) {
        // A unique violation of the slug (somebody took it since it was checked): the next one.
        // Anything else, including another unique violation, is a real failure.
        if (
          (error as { code?: unknown } | null)?.code === 'P2002' &&
          (await this.repository.menuSlugTaken(slug, now))
        ) {
          continue;
        }
        throw error;
      }
      if (!moved.ok) {
        if (moved.reason === 'SLUG_TAKEN') continue;
        return 'STALE';
      }
      await this.activity.record(SYSTEM_ACTOR, {
        action: 'project.site_menu_migrated',
        targetId: site.projectId,
        targetLabel: site.project.name,
        details: { menuId: moved.menuId, slug, normalized: plan.normalized.length > 0 },
      });
      // The site is rebuilt from the menu at once; a failure is retried by the job.
      await this.sites.buildHolding(site.projectId, { lease, seq: moved.site.menuDirtySeq });
      return { result: 'MIGRATED', menuId: moved.menuId, issues: [] };
    }
    return this.needsAttention(site, [{ path: 'slug', message: 'No free link for the menu' }]);
  }

  /** The site keeps its old menu: the note, the log and the answer. */
  private async needsAttention(
    site: SiteRow,
    issues: MenuMigrationResult['issues'],
  ): Promise<MenuMigrationResult> {
    await this.repository.setMigrationNote(site.id, issueNote(issues));
    await this.activity.record(SYSTEM_ACTOR, {
      action: 'project.site_menu_migration_issues',
      targetId: site.projectId,
      targetLabel: site.project.name,
      details: { issues: issues.slice(0, 10) },
    });
    return { result: 'NEEDS_ATTENTION', issues };
  }

  /** One plain-text email per run to the team inbox listing the sites that need attention. */
  private async emailTeam(
    attention: Array<{ site: SiteRow; issues: MenuMigrationResult['issues'] }>,
  ): Promise<void> {
    const lines = attention.flatMap(({ site, issues }) => [
      `${site.project.name} (${site.slug})`,
      ...issues.map((issue) => `  ${issue.path}: ${issue.message}`),
      `  ${this.config.siteUrl}/es/admin/projects/${site.projectId}#site`,
    ]);
    try {
      await this.mail.send({
        to: this.config.leadsNotifyTo,
        subject: `[codeqlick] ${attention.length} website menu${attention.length === 1 ? '' : 's'} could not be moved`,
        ...renderEmail(
          {
            locale: 'en',
            preheader: 'Their old menu stays online until it is fixed.',
            title: 'Some website menus need attention',
            intro: [
              'These websites keep showing their old menu because it does not fit the Menu app. Fix the text (Admin, content, or the client in the old form) and press "Move the old menu" in Admin, project, website.',
            ],
            quote: { body: lines.join('\n') },
            signoff: [],
          },
          this.config.siteUrl,
        ),
      });
    } catch (error) {
      this.logger.error(`Menu migration email failed: ${String(error)}`);
    }
  }
}
