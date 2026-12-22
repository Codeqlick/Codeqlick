import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { hasEnglish, publicContent, readContent } from '../menus/menu-content.js';
import { menuShown } from '../menus/menu-link.js';
import { DomainsService } from '../domains/domains.service.js';
import { SiteFormsService } from '../site-forms/site-forms.service.js';
import { UmamiClient } from '../stats/umami.client.js';
import { SiteMaintenanceEndService } from './site-maintenance-end.service.js';
import { ManagedSitesRepository, type SiteRow } from './managed-sites.repository.js';
import {
  englishOn,
  presetContent,
  siteContentSchema,
  type CreateSiteInput,
  type SiteContent,
  type UpdateSiteInput,
} from './managed-sites.schemas.js';
import { buildMenu } from './menu-site-content.js';
import { SiteBuilderClient } from './site-builder.client.js';
import { toBuildPost, type BuildNewsPost } from './site-news.js';
import { SiteNewsRepository } from './site-news.repository.js';
import { contentFromRequest, type SiteRequest } from './site-request.js';

/** How long a site's due build is held by whoever is making it (and retried after). */
export const MENU_LEASE_MS = 15 * 60_000;

/**
 * The menu of a website (architecture 4.20, part 2b): the extra, whether `/carta` exists, the
 * linked menu and the account's menus that could be linked.
 */
/** A due time a build holds and the save counter it started from (see `settleMenuBuild`). */
export interface MenuHold {
  lease: Date;
  seq: number;
}

export interface SiteMenuBlock {
  enabled: boolean;
  /** The site's `/carta` exists. */
  published: boolean;
  /** The site still shows its old `menu` (never moved into the Menu app). */
  legacy: boolean;
  /** A build for a menu change is due or running. */
  updating: boolean;
  /** The last build of the site failed and a menu build is still due. */
  failed: boolean;
  /** The linked menu is shown: not paused or suspended, with a visible item (false: no link). */
  visible: boolean;
  link: {
    id: string;
    slug: string;
    businessName: string;
    enabled: boolean;
    suspended: boolean;
    hasEnglish: boolean;
    updatedAt: string;
  } | null;
  available: Array<{ id: string; slug: string; businessName: string; language: 'EN' | 'ES' }>;
  /** Admin only: the move of the old menu. */
  migration?: { migratedAt: string | null; note: string | null };
}

export interface SiteView {
  projectId: string;
  project: { id: string; name: string };
  client: { id: string; name: string };
  slug: string;
  preset: string;
  domain: string | null;
  /** Where the domain stands (architecture 8.2); null without one or before its first check. */
  domainState: 'UNREGISTERED' | 'ELSEWHERE' | 'LIVE' | null;
  domainCheckedAt: string | null;
  /** Where the domain's email goes (architecture 11.1); null without a registered domain. */
  mailState: 'NONE' | 'OVH' | 'OTHER' | null;
  previewUrl: string;
  /** The live address: the domain once it serves the site, the preview until then. */
  url: string;
  status: 'NONE' | 'BUILDING' | 'LIVE' | 'FAILED';
  lastBuildAt: string | null;
  lastBuildError: string | null;
  release: string | null;
  content: SiteContent;
  /** The menu extra is on (architecture 8.2). */
  menuEnabled: boolean;
  /** The news section is switched on (architecture 8.2, decision 55). */
  newsEnabled: boolean;
  /** The menu of the website; only the single-site read (`get`) fills it. */
  menu?: SiteMenuBlock;
  updatedAt: string;
}

export interface SiteRevisionView {
  id: string;
  createdAt: string;
  author: { name: string } | null;
}

/**
 * Managed sites (architecture 8.2 and 11.3): content stored here, built by site-builder from the
 * web-basica template every time it changes, served at the preview subdomain and the client's
 * domain.
 */
@Injectable()
export class ManagedSitesService {
  private readonly logger = new Logger(ManagedSitesService.name);
  /** The build in progress of each site (by project) and the one waiting behind it. */
  private readonly building = new Map<string, Promise<SiteView>>();
  private readonly queued = new Map<string, Promise<SiteView>>();

  constructor(
    private readonly repository: ManagedSitesRepository,
    private readonly builder: SiteBuilderClient,
    private readonly forms: SiteFormsService,
    private readonly activity: ActivityService,
    private readonly config: AppConfigService,
    private readonly umami: UmamiClient,
    private readonly domains: DomainsService,
    private readonly news: SiteNewsRepository,
    private readonly maintenance: SiteMaintenanceEndService,
  ) {}

  async list(): Promise<SiteView[]> {
    return (await this.repository.list()).map((row) => this.view(row));
  }

  async get(projectId: string): Promise<SiteView | null> {
    await this.findProject(projectId);
    const row = await this.repository.findByProject(projectId);
    return row ? { ...this.view(row), menu: await this.menuBlock(row, true) } : null;
  }

  /**
   * Starts a site from a preset, with the project's and client's names (and a website request's
   * business details, when there is one), and builds it.
   */
  async create(
    actor: AuthUser,
    projectId: string,
    input: CreateSiteInput,
    request?: SiteRequest,
  ): Promise<SiteView> {
    const project = await this.findProject(projectId);
    if (await this.repository.findByProject(projectId)) {
      throw new ConflictException('The project already has a site');
    }
    if (input.domain) this.assertOwnDomain(input.domain);
    await this.assertFree(input.slug, input.domain ?? null);

    const preset = (await this.builder.presets()).find((item) => item.key === input.preset);
    if (!preset) throw new InternalServerErrorException('The site builder has no such preset');
    const base = presetContent(preset.content);
    const parsed = siteContentSchema.safeParse({
      ...base,
      business: { ...(base.business as object), name: project.name },
      legal: {
        owner: project.client.name,
        taxId: '',
        address: '',
        email: project.client.email,
      },
    });
    if (!parsed.success) {
      this.logger.error(`Preset ${input.preset} doesn't match the content schema`, parsed.error);
      throw new InternalServerErrorException('The preset does not match the content schema');
    }
    // A request's business is applied last; if it doesn't fit the schema, the preset's stays.
    const fromRequest = request
      ? siteContentSchema.safeParse(contentFromRequest(parsed.data, request))
      : undefined;
    if (fromRequest && !fromRequest.success) {
      this.logger.warn(`Request content of ${input.slug} skipped: ${fromRequest.error.message}`);
    }
    const content = fromRequest?.success ? fromRequest.data : parsed.data;

    const row = await this.repository.create({
      projectId,
      slug: input.slug,
      preset: input.preset,
      domain: input.domain ?? null,
      content: content as Prisma.InputJsonValue,
    });
    await this.syncProject(row);
    if (!(await this.forms.get(projectId))) {
      await this.forms.save(actor, projectId, {
        enabled: true,
        recipients: [project.client.email],
      });
    }
    await this.activity.record(actor, {
      action: 'project.site_created',
      targetId: projectId,
      targetLabel: project.name,
      details: { slug: row.slug, preset: row.preset },
    });
    return this.build(projectId);
  }

  /** Replaces the content (keeping the previous one as a revision) and publishes it. */
  async updateContent(
    actor: AuthUser,
    projectId: string,
    content: SiteContent,
    action: 'project.site_updated' | 'project.site_restored' = 'project.site_updated',
    /** Another style to start from (the editor's draft), whose photos the content may use. */
    preset?: string,
  ): Promise<SiteView> {
    const site = await this.findSite(projectId);
    await this.repository.addRevision(site.id, site.content as Prisma.InputJsonValue, actor.id);
    await this.repository.update(site.id, {
      content: content as Prisma.InputJsonValue,
      ...(preset ? { preset } : {}),
    });
    await this.activity.record(actor, {
      action,
      targetId: projectId,
      targetLabel: site.project.name,
    });
    return this.build(projectId);
  }

  async updateSettings(
    actor: AuthUser,
    projectId: string,
    input: UpdateSiteInput,
  ): Promise<SiteView> {
    const site = await this.findSite(projectId);
    if (input.domain && input.domain !== site.domain) {
      this.assertOwnDomain(input.domain);
      if (await this.repository.findByDomain(input.domain))
        throw new ConflictException('Another site already uses that domain');
    }
    const changed = input.domain !== site.domain;
    const row = await this.repository.update(site.id, {
      domain: input.domain,
      ...(changed ? { domainState: null, domainCheckedAt: null, mailState: null } : {}),
    });
    await this.syncProject(row);
    await this.activity.record(actor, {
      action: 'project.site_updated',
      targetId: projectId,
      targetLabel: site.project.name,
      details: { domain: input.domain },
    });
    return this.build(projectId);
  }

  /** Turns the menu extra on or off (architecture 8.2) and rebuilds the site. */
  async setMenu(actor: AuthUser, projectId: string, enabled: boolean): Promise<SiteView> {
    const site = await this.findSite(projectId);
    // A linked menu is held until the build works, so a failed one is retried.
    const lease = site.menuId ? this.lease() : undefined;
    const row = await this.repository.update(site.id, {
      menuEnabled: enabled,
      ...(lease ? { menuDirtyAt: lease, menuDirtySeq: { increment: 1 } } : {}),
    });
    await this.activity.record(actor, {
      action: 'project.site_menu',
      targetId: projectId,
      targetLabel: site.project.name,
      details: { enabled },
    });
    return lease
      ? this.buildHolding(projectId, { lease, seq: row.menuDirtySeq })
      : this.build(projectId);
  }

  /** The due time a request holds while it builds (cleared when the build works). */
  lease(now = new Date()): Date {
    return new Date(now.getTime() + MENU_LEASE_MS);
  }

  /**
   * Builds the site and, when that works, releases the due time held (only if it still holds the
   * lease and no save has counted since: a save made meanwhile keeps its own, whatever the
   * clocks say). A build that fails leaves it, so the job retries.
   */
  async buildHolding(projectId: string, hold: MenuHold): Promise<SiteView> {
    const view = await this.build(projectId);
    if (view.status === 'LIVE') {
      await this.repository.settleMenuBuild(projectId, hold.lease, hold.seq);
    }
    return view;
  }

  /**
   * Shows a menu of the project's client on the site's `/carta`, or stops showing it
   * (`menuId: null`), and rebuilds at once (architecture 4.20). The caller has already checked the
   * project is theirs. Errors, in this order: the extra is off (409 `MENU_EXTRA_OFF`), the menu is
   * not the client's (404, never 403), it is in English (422), another site shows it (409
   * `MENU_LINKED`).
   */
  async setMenuLink(actor: AuthUser, projectId: string, menuId: string | null): Promise<SiteView> {
    const site = await this.findSite(projectId);
    if (menuId === null) {
      if (!site.menuId) return this.view(site);
      const previous = await this.repository.findMenu(site.menuId);
      const unlinked = await this.repository.unlinkMenu(site.id, new Date());
      await this.activity.record(actor, {
        action: 'project.site_menu_unlinked',
        targetId: projectId,
        targetLabel: site.project.name,
        details: { menuId: site.menuId, slug: previous?.slug ?? null, reason: 'manual' },
      });
      // Not built here: the site is due now and the job builds it within a tick.
      return this.view(unlinked);
    }
    if (!site.menuEnabled) {
      throw new ConflictException({
        message: 'The menu extra is not switched on for this website',
        code: 'MENU_EXTRA_OFF',
      });
    }
    const menu = await this.repository.findMenu(menuId);
    if (!menu || menu.ownerId !== site.project.client.id)
      throw new NotFoundException('Menu not found');
    if (menu.language !== 'ES') throw menuInEnglish();
    const other = await this.repository.siteOfMenu(menuId);
    if (other && other.id !== site.id) throw menuLinked();
    let outcome;
    try {
      outcome = await this.repository.linkMenu(site.id, projectId, menuId, new Date());
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'P2002') throw menuLinked();
      throw error;
    }
    if (!outcome.ok) {
      if (outcome.reason === 'NOT_FOUND') throw new NotFoundException('Menu not found');
      throw outcome.reason === 'ENGLISH' ? menuInEnglish() : menuLinked();
    }
    if (outcome.previous) {
      await this.activity.record(actor, {
        action: 'project.site_menu_unlinked',
        targetId: projectId,
        targetLabel: site.project.name,
        details: { menuId: outcome.previous.id, slug: outcome.previous.slug, reason: 'manual' },
      });
    }
    await this.activity.record(actor, {
      action: 'project.site_menu_linked',
      targetId: projectId,
      targetLabel: site.project.name,
      details: { menuId: menu.id, slug: menu.slug },
    });
    return this.view(outcome.site);
  }

  /** Whether this process is building the site (or has a build waiting for it). */
  isBuilding(projectId: string): boolean {
    return this.building.has(projectId) || this.queued.has(projectId);
  }

  /** The state of the site's menu, for the portal, the editor and the admin (section 4.20). */
  async menuBlock(site: SiteRow, admin = false): Promise<SiteMenuBlock> {
    const content = site.content as SiteContent;
    const linked = site.menuId ? await this.repository.findMenu(site.menuId) : null;
    const legacy = !site.menuId && !site.menuMigratedAt && content.menu !== undefined;
    return {
      enabled: site.menuEnabled,
      // `/carta` exists: the last build included a menu (`menuBuiltAt`, which only a build
      // changes: a link is not published until built, and an unlink stays so until rebuilt), or
      // the site still shows its old menu.
      published: site.menuEnabled && (legacy || site.menuBuiltAt !== null),
      legacy,
      updating: site.menuDirtyAt !== null,
      // The last build of the site failed and a menu build is still due.
      // A failure older than the link is not about this menu.
      failed:
        site.status === 'FAILED' &&
        site.menuDirtyAt !== null &&
        (site.menuLinkedAt === null ||
          site.lastBuildAt === null ||
          site.lastBuildAt >= site.menuLinkedAt),
      // The linked menu has something to show (not paused or suspended, a visible item).
      visible: linked ? menuShown(linked) : false,
      link: linked
        ? {
            id: linked.id,
            slug: linked.slug,
            businessName: linked.businessName,
            enabled: linked.enabled,
            suspended: linked.suspendedAt !== null,
            hasEnglish: hasEnglish(publicContent(readContent(linked.content), linked.kind)),
            updatedAt: linked.updatedAt.toISOString(),
          }
        : null,
      available: await this.repository.availableMenus(site.project.client.id),
      ...(admin
        ? {
            migration: {
              migratedAt: site.menuMigratedAt?.toISOString() ?? null,
              note: site.menuMigrationNote,
            },
          }
        : {}),
    };
  }

  /**
   * The content a build gets: extras the site doesn't have turned on are left out, and so is the
   * English version while it is off (its texts stay in the content), so those builds are as before.
   */
  async contentToBuild(site: SiteRow, content: unknown): Promise<Record<string, unknown>> {
    return (await this.composeContent(site, content)).content;
  }

  /**
   * The same, saying whether the menu of the Menu app is in it (architecture 4.20, part 2b). Once
   * a site is migrated or linked its own `menu` (and `en.menu`) is ignored, so a restored
   * revision never brings an old menu back; the menu comes only from the linked one, composed
   * with the public API's filter, while the extra is on and the menu is shown.
   */
  async composeContent(
    site: SiteRow,
    content: unknown,
  ): Promise<{ content: Record<string, unknown>; menuIncluded: boolean }> {
    const { menu, english, en, ...rest } = content as Record<string, unknown>;
    const withEnglish = english === true;
    if (!site.menuId && !site.menuMigratedAt) {
      return {
        content: {
          ...rest,
          ...(site.menuEnabled && menu !== undefined ? { menu } : {}),
          ...(withEnglish ? { english, ...(en !== undefined ? { en } : {}) } : {}),
        },
        menuIncluded: false,
      };
    }
    const row =
      site.menuEnabled && site.menuId ? await this.repository.findMenu(site.menuId) : null;
    const built = row ? buildMenu(row, withEnglish) : null;
    const { menu: _ownEnglishMenu, ...enRest } = (en ?? {}) as Record<string, unknown>;
    const englishContent = { ...enRest, ...(built?.en ? { menu: built.en } : {}) };
    return {
      content: {
        ...rest,
        ...(built ? { menu: built.menu } : {}),
        ...(withEnglish
          ? { english, ...(Object.keys(englishContent).length > 0 ? { en: englishContent } : {}) }
          : {}),
      },
      menuIncluded: built !== null,
    };
  }

  /**
   * The news a build gets (architecture 8.2): the published, non-expired posts, newest first;
   * undefined while the section is off or has none, so the template builds no news pages.
   */
  async newsToBuild(
    site: Pick<SiteRow, 'id' | 'newsEnabled'>,
    now = new Date(),
    english = false,
  ): Promise<{ posts: BuildNewsPost[] } | undefined> {
    if (!site.newsEnabled) return undefined;
    const posts = (await this.news.live(site.id, now)).flatMap(
      (post) => toBuildPost(post, english) ?? [],
    );
    return posts.length > 0 ? { posts } : undefined;
  }

  /** The domain now serves the site (or stopped): the project's URLs follow and it is rebuilt. */
  async addressChanged(projectId: string): Promise<SiteView> {
    await this.syncProject(await this.findSite(projectId));
    return this.build(projectId);
  }

  /**
   * Builds the current content and publishes it; a failed build keeps the previous release. One
   * build per site at a time: a request made while one runs waits for it and shares one more
   * build, which reads everything saved by then, with any others made meanwhile.
   */
  build(projectId: string): Promise<SiteView> {
    const running = this.building.get(projectId);
    if (!running) return this.startBuild(projectId);
    const waiting = this.queued.get(projectId);
    if (waiting) return waiting;
    const next = running
      .catch(() => undefined)
      .then(() => {
        this.queued.delete(projectId);
        return this.startBuild(projectId);
      });
    this.queued.set(projectId, next);
    return next;
  }

  private startBuild(projectId: string): Promise<SiteView> {
    const run = this.runBuild(projectId).finally(() => {
      if (this.building.get(projectId) === run) this.building.delete(projectId);
    });
    this.building.set(projectId, run);
    return run;
  }

  private async runBuild(projectId: string): Promise<SiteView> {
    // Taken before the site is read: `menuBuiltAt` then never claims a build that started after a
    // link for one that read the site before it.
    const startedAt = new Date();
    const mark = this.builder.takedowns.mark();
    const site = await this.findSite(projectId);
    // A site taken down while this runs is neither sent to the builder (which would publish it
    // again) nor saved. The builder drops the builds it already had when the removal arrived.
    const assertStillUp = () => {
      if (this.builder.takedowns.since(site.slug, mark)) {
        throw new NotFoundException('The website was taken down');
      }
    };
    await this.repository.update(site.id, { status: 'BUILDING' });
    const form = await this.forms.get(projectId);
    const websiteId = await this.analyticsOf(site);
    // The posts it shows are those published and not expired from this moment on.
    const news = await this.newsToBuild(site, startedAt, englishOn(site.content));
    const { content: siteContent, menuIncluded } = await this.composeContent(site, site.content);
    await this.builder.takedowns.settled(site.slug);
    // Nothing is awaited between this and the request to the builder.
    assertStillUp();
    const result = await this.builder.build({
      slug: site.slug,
      preset: site.preset,
      domains: this.domainsOf(site),
      content: {
        ...siteContent,
        url: this.urlOf(site),
        demo: false,
        ...(form?.enabled ? { form: { key: form.key, api: this.config.publicApiUrl } } : {}),
        ...(news ? { news } : {}),
        ...(websiteId ? { analytics: { websiteId, scriptUrl: this.config.umamiScriptUrl } } : {}),
      },
    });
    await this.builder.takedowns.settled(site.slug);
    // The removal may have reached the builder before this build did: ask again (idempotent).
    if (result.ok && this.builder.takedowns.since(site.slug, mark)) {
      await this.builder.remove(site.slug).catch(() => undefined);
    }
    assertStillUp();
    const row = await this.repository.update(
      site.id,
      result.ok
        ? {
            status: 'LIVE',
            lastBuildAt: new Date(),
            newsBuiltAt: startedAt,
            menuBuiltAt: menuIncluded ? startedAt : null,
            lastBuildError: null,
            release: result.release,
          }
        : { status: 'FAILED', lastBuildAt: new Date(), lastBuildError: result.error.slice(-4000) },
    );
    if (!result.ok) this.logger.warn(`Build of ${site.slug} failed: ${result.error.slice(-500)}`);
    return this.view(row);
  }

  /**
   * Takes the site down (architecture 8.2): the builder marks it for removal, so the host
   * unpublishes its domains and folder, and then it is deleted.
   */
  async remove(actor: AuthUser, projectId: string): Promise<void> {
    const project = await this.findProject(projectId);
    const site = await this.findSite(projectId);
    // Its maintenance plan is cancelled first; a failure answers 503 and nothing is deleted.
    const customer = await this.maintenance.beforeSiteDeletion(projectId);
    await this.builder.takedowns.takeDown(site.slug, async () => {
      await this.builder.remove(site.slug);
      await this.builder.removeDraft(site.slug);
      await this.repository.remove(site.id, projectId);
    });
    await this.maintenance.afterSiteDeletion(customer);
    await this.activity.record(actor, {
      action: 'project.site_deleted',
      targetId: projectId,
      targetLabel: project.name,
      details: { slug: site.slug, ...(site.domain ? { domain: site.domain } : {}) },
    });
  }

  async revisions(projectId: string): Promise<SiteRevisionView[]> {
    const site = await this.findSite(projectId);
    return (await this.repository.revisions(site.id)).map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      author: row.author,
    }));
  }

  async restore(actor: AuthUser, projectId: string, revisionId: string): Promise<SiteView> {
    const site = await this.findSite(projectId);
    const revision = await this.repository.findRevision(site.id, revisionId);
    if (!revision) throw new NotFoundException('Revision not found');
    const parsed = siteContentSchema.safeParse(revision.content);
    if (!parsed.success) throw new ConflictException('That revision no longer matches the schema');
    return this.updateContent(actor, projectId, parsed.data, 'project.site_restored');
  }

  /**
   * The site's Umami website, created the first time (named after the project); undefined when
   * Umami isn't set up or doesn't answer: the site is built without statistics then.
   */
  private async analyticsOf(site: SiteRow): Promise<string | undefined> {
    if (site.umamiWebsiteId) return site.umamiWebsiteId;
    if (!this.config.umamiApi) return undefined;
    try {
      const id = await this.umami.createWebsite(
        site.project.name,
        site.domain ?? `${site.slug}.${this.config.sitesPreviewDomain}`,
      );
      await this.repository.update(site.id, { umamiWebsiteId: id });
      return id;
    } catch (error) {
      this.logger.warn(`No visit statistics for ${site.slug}: ${String(error)}`);
      return undefined;
    }
  }

  private previewUrlOf(site: { slug: string }): string {
    return `https://${site.slug}.${this.config.sitesPreviewDomain}`;
  }

  /** The site's address: its domain once LIVE, its preview until then. */
  addressOf(site: Pick<SiteRow, 'slug' | 'domain' | 'domainState'>): string {
    return this.urlOf(site);
  }

  private urlOf(site: Pick<SiteRow, 'slug' | 'domain' | 'domainState'>): string {
    return site.domain && site.domainState === 'LIVE'
      ? `https://${site.domain}`
      : this.previewUrlOf(site);
  }

  /** What Nginx publishes once it points here (deploy/sites/sync-sites.sh): `www` included. */
  private domainsOf(site: { slug: string; domain: string | null }): string[] {
    return [
      `${site.slug}.${this.config.sitesPreviewDomain}`,
      ...(site.domain
        ? [site.domain, ...(site.domain.startsWith('www.') ? [] : [`www.${site.domain}`])]
        : []),
    ];
  }

  /**
   * The project's staging and production URLs (what the form and the monitor accept/check), and
   * its domain's renewal is watched once it has one.
   */
  private async syncProject(site: SiteRow): Promise<void> {
    await this.repository.setProjectUrls(site.projectId, this.previewUrlOf(site), this.urlOf(site));
    if (site.domain) await this.domains.adopt(site.projectId, site.domain.replace(/^www\./, ''));
  }

  /** The previews and the platform's own domain aren't a client's to take. */
  private assertOwnDomain(domain: string): void {
    const bare = domain.replace(/^www\./, '');
    const reserved = [this.config.sitesPreviewDomain, new URL(this.config.siteUrl).hostname].map(
      (name) => name.replace(/^www\./, ''),
    );
    if (reserved.some((name) => bare === name || bare.endsWith(`.${name}`))) {
      throw new BadRequestException('That domain belongs to Codeqlick');
    }
  }

  private async assertFree(slug: string, domain: string | null): Promise<void> {
    const taken = await this.repository.findBySlugOrDomain(slug, domain);
    if (taken) {
      throw new ConflictException(
        taken.slug === slug
          ? 'Another site already uses that name'
          : 'Another site already uses that domain',
      );
    }
  }

  private async findProject(id: string) {
    const project = await this.repository.findProject(id);
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  private async findSite(projectId: string): Promise<SiteRow> {
    const site = await this.repository.findByProject(projectId);
    if (!site) throw new NotFoundException('The project has no managed site');
    return site;
  }

  view(row: SiteRow): SiteView {
    return {
      projectId: row.projectId,
      project: { id: row.project.id, name: row.project.name },
      client: { id: row.project.client.id, name: row.project.client.name },
      slug: row.slug,
      preset: row.preset,
      domain: row.domain,
      domainState: row.domainState,
      domainCheckedAt: row.domainCheckedAt?.toISOString() ?? null,
      mailState: row.mailState,
      previewUrl: this.previewUrlOf(row),
      url: this.urlOf(row),
      status: row.status,
      lastBuildAt: row.lastBuildAt?.toISOString() ?? null,
      lastBuildError: row.lastBuildError,
      release: row.release,
      content: row.content as SiteContent,
      menuEnabled: row.menuEnabled,
      newsEnabled: row.newsEnabled,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

function menuInEnglish(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    detail: 'Validation failed',
    errors: [
      {
        path: 'menuId',
        message: 'A menu in English cannot be shown on the website, which is in Spanish',
      },
    ],
  });
}

function menuLinked(): ConflictException {
  return new ConflictException({
    message: 'Another website already shows that menu',
    code: 'MENU_LINKED',
  });
}
