import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ReadStream } from 'node:fs';
import { accountOf, type AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { Prisma, type Menu } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { RateWindow } from '../cloud/cloud-deploy-hooks.js';
import { MailService } from '../mail/mail.service.js';
import { accentProblem } from './menu-accent.js';
import {
  contentPhotos,
  defaultContent,
  menuImages,
  parseContent,
  photoCount,
  photoIssues,
  publicContent,
  readContent,
  resolveTwin,
  withItemFlags,
  translationsOf,
  TWIN_CODES,
  withoutTwins,
  withoutAllergens,
  type ContentIssue,
  type MenuContent,
  type TextsLanguage,
  type TranslationLanguage,
} from './menu-content.js';
import {
  normalizeOpeningHours,
  openingHoursIssues,
  readOpeningHours,
  type OpeningHours,
} from './menu-hours.js';
import { linkLive, siteAddress, siteHasEnglish, type LinkedSite } from './menu-link.js';
import {
  DEFAULT_CURRENCY,
  MENU_TERMS_VERSION,
  SLUG_CHANGES_MAX,
  SLUG_CHANGES_WINDOW_DAYS,
  SLUG_REDIRECT_DAYS,
  menuFolderLimit,
  menuLimits,
  type MenuPlan,
  type MenuPlanLimits,
} from './menu-limits.js';
import { menuPlanOf } from './menu-billing.js';
import {
  MENU_FOLDER,
  MenuPhotoStorage,
  processMenuLogo,
  processMenuPhoto,
} from './menu-photo.storage.js';
import { menuQrPng, menuQrSvg } from './menu-qr.js';
import { slugProblem, type SlugProblem } from './menu-slug.js';
import { textProblem } from './menu-text.js';
import { menuReportEmail } from './menus-emails.js';
import { LinkedMenuEnglishError, MenusRepository } from './menus.repository.js';
import type {
  CreateMenuInput,
  ItemFlagsInput,
  PutContentInput,
  ReportInput,
  UpdateMenuInput,
  PublicMenuQuery,
} from './menus.schemas.js';

/** A row of the owner's list: no content. */
export interface MenuSummary {
  id: string;
  slug: string;
  kind: 'MENU' | 'CATALOGUE';
  businessName: string;
  enabled: boolean;
  suspended: boolean;
  /** The website that shows it on /carta (section 4.20, part 2b). */
  site: { projectId: string; name: string } | null;
  updatedAt: string;
}

/** The website that shows a menu, for the editor's notice (section 4.20, part 2b). */
export interface MenuSiteView {
  projectId: string;
  name: string;
  /** The website's address. */
  url: string;
  status: 'NONE' | 'BUILDING' | 'LIVE' | 'FAILED';
  menuEnabled: boolean;
  /** The website's page is the canonical one (section 4.20). */
  live: boolean;
}

/** The owner's whole menu. */
export interface MenuView {
  id: string;
  /** The caller owns it (a linked menu is also open to the account's people and the team). */
  owned: boolean;
  slug: string;
  /** The short link the QR and the poster carry. */
  url: string;
  kind: 'MENU' | 'CATALOGUE';
  businessName: string;
  language: 'EN' | 'ES';
  currency: string;
  title: string;
  intro: string;
  address: string;
  openingNote: string;
  note: string;
  /** The logo's file name (3b), served like a photo. */
  logo: string | null;
  /** `#rrggbb`; null keeps the default colours. */
  accentColor: string | null;
  /** The weekly opening hours (3c); null shows none. */
  openingHours: OpeningHours | null;
  enabled: boolean;
  indexable: boolean;
  suspended: boolean;
  suspendedReason: string | null;
  revision: number;
  /** The current version of the terms of Menu (decision 149). */
  termsVersion: string;
  /** The menu's owner accepted the current version; if not, their next editor save asks for it. */
  termsAccepted: boolean;
  content: MenuContent;
  /** How many items may have a photo (the menu owner's limit). */
  photoLimit: number;
  /** "Made with Codeqlick" on the page and the poster (the menu owner's plan). */
  showBadge: boolean;
  /** The old slugs still redirecting here. */
  redirects: Array<{ slug: string; expiresAt: string }>;
  /** The website that shows it (section 4.20, part 2b). */
  site: MenuSiteView | null;
  createdAt: string;
  updatedAt: string;
}

/** What anyone with the link sees. */
export interface PublicMenu {
  /** For the addresses of the items' photos and of the logo. */
  id: string;
  slug: string;
  kind: 'MENU' | 'CATALOGUE';
  businessName: string;
  language: 'EN' | 'ES';
  currency: string;
  title: string;
  intro: string;
  address: string;
  openingNote: string;
  note: string;
  logo: string | null;
  accentColor: string | null;
  openingHours: OpeningHours | null;
  content: MenuContent;
  indexable: boolean;
  /** "Made with Codeqlick" (menus of accounts on the free plan). */
  showBadge: boolean;
  /** There is English text to show (twins of hidden items do not count). */
  hasEnglish: boolean;
  /** The languages with text to show besides the menu's own, by the same rule. */
  translations: TranslationLanguage[];
  /** The language of the texts returned: a translation's when they were resolved to its twins. */
  textsLanguage: TextsLanguage;
  /** Set while the menu is shown live inside a published website: its `canonical` goes there. */
  site: { origin: string; english: boolean } | null;
}

export type PublicLookup =
  { found: 'menu'; menu: PublicMenu } | { found: 'redirect'; slug: string };

export interface SitemapEntry {
  slug: string;
  language: 'EN' | 'ES';
  updatedAt: string;
  hasEnglish: boolean;
  translations: TranslationLanguage[];
}

const DAY_MS = 86_400_000;
/** Reports per IP per day (the per-minute limit is the controller's). */
const REPORTS_PER_DAY = 10;
/** The sitemap protocol's cap. */
const SITEMAP_MAX = 50_000;
/** Tries to apply a quick change when another save lands in between. */
const QUICK_CHANGE_TRIES = 4;
/** A save makes the website's next build due this long after (at most one build a minute). */
export const SITE_BUILD_DELAY_MS = 60_000;

function unprocessable(errors: ContentIssue[]): UnprocessableEntityException {
  return new UnprocessableEntityException({ detail: 'Validation failed', errors });
}

const SLUG_MESSAGES: Record<SlugProblem, string> = {
  invalid: 'Use 3 to 40 lowercase letters, digits and single dashes',
  reserved: 'That link is reserved',
};

/** The default title of a menu: "Menu"/"Carta" or "Catalogue"/"Catálogo". */
export function defaultTitle(kind: 'MENU' | 'CATALOGUE', language: 'EN' | 'ES'): string {
  const titles = {
    MENU: { EN: 'Menu', ES: 'Carta' },
    CATALOGUE: { EN: 'Catalogue', ES: 'Catálogo' },
  };
  return titles[kind][language];
}

/** Menu (architecture 4.20): QR menus and catalogues at menu.codeqlick.com. */
@Injectable()
export class MenusService {
  private readonly logger = new Logger(MenusService.name);
  private readonly reportsPerIp = new RateWindow(REPORTS_PER_DAY, DAY_MS);

  constructor(
    private readonly repository: MenusRepository,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
    private readonly activity: ActivityService,
    private readonly photos: MenuPhotoStorage,
  ) {}

  // ---- The owner's menus ----------------------------------------------------------------------

  async list(user: AuthUser): Promise<{
    items: MenuSummary[];
    plan: MenuPlan;
    limits: MenuPlanLimits;
    termsVersion: string;
  }> {
    const [rows, plan] = await Promise.all([
      this.repository.listByOwner(user.id),
      this.planOf(user.id),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        slug: row.slug,
        kind: row.kind,
        businessName: row.businessName,
        enabled: row.enabled,
        suspended: row.suspendedAt !== null,
        site: row.site ? { projectId: row.site.projectId, name: row.site.project.name } : null,
        updatedAt: row.updatedAt.toISOString(),
      })),
      plan,
      limits: menuLimits(plan),
      termsVersion: MENU_TERMS_VERSION,
    };
  }

  async get(user: AuthUser, id: string, now = new Date()): Promise<MenuView> {
    return this.view((await this.access(user, id)).menu, now, user);
  }

  async create(user: AuthUser, input: CreateMenuInput, now = new Date()): Promise<MenuView> {
    const limits = menuLimits(await this.planOf(user.id));
    const problem = slugProblem(input.slug, { admin: user.role === 'ADMIN' });
    const errors: ContentIssue[] = [];
    if (problem) errors.push({ path: 'slug', message: SLUG_MESSAGES[problem] });
    errors.push(...this.textIssues(input));
    if (input.acceptTerms !== true) {
      errors.push({ path: 'acceptTerms', message: 'Accept the terms of Menu to create a menu' });
    } else if (input.termsVersion === undefined) {
      errors.push({ path: 'termsVersion', message: 'Say which version of the terms you accept' });
    }
    const parsed =
      input.content === undefined
        ? { ok: true as const, content: defaultContent(input.kind, input.language) }
        : parseContent(input.content, { kind: input.kind, limits, language: input.language });
    if (!parsed.ok) errors.push(...parsed.errors);
    // A new menu has no folder, so no photo can be named yet.
    else errors.push(...photoIssues(parsed.content, new Set(), limits.photos));
    if (errors.length > 0) throw unprocessable(errors);
    if (!parsed.ok) throw unprocessable([]);
    // After the field errors and before anything that looks at other menus (slug, limit).
    if (input.termsVersion !== MENU_TERMS_VERSION) throw termsChanged();

    if (await this.slugTaken(input.slug, user.id, undefined, now)) {
      throw new ConflictException('That link is taken');
    }
    let created: Menu | null;
    try {
      created = await this.repository.createWithinLimit(
        user.id,
        limits.menus,
        {
          ownerId: user.id,
          slug: input.slug,
          kind: input.kind,
          businessName: input.businessName,
          language: input.language,
          currency: input.currency ?? DEFAULT_CURRENCY,
          title: input.title ?? defaultTitle(input.kind, input.language),
          intro: input.intro ?? '',
          address: input.address ?? '',
          openingNote: input.openingNote ?? '',
          note: input.note ?? '',
          enabled: input.enabled ?? true,
          indexable: input.indexable ?? true,
          content: parsed.content as unknown as Prisma.InputJsonValue,
          termsVersion: MENU_TERMS_VERSION,
          termsAcceptedAt: now,
        },
        now,
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('That link is taken');
      throw error;
    }
    if (!created) {
      throw new ConflictException({
        message: `At most ${limits.menus} menu${limits.menus === 1 ? '' : 's'} per account`,
        code: 'MENU_LIMIT',
      });
    }
    return this.view(created, now, user);
  }

  async update(
    user: AuthUser,
    id: string,
    input: UpdateMenuInput,
    now = new Date(),
  ): Promise<MenuView> {
    const { menu, foreign } = await this.access(user, id);
    if (input.revision !== menu.revision) throw staleRevision();
    // Whoever edits, the owner's account decides the limits and the admin rule on slugs.
    const limits = menuLimits(await this.planOf(menu.ownerId));
    const suspended = menu.suspendedAt !== null;
    if (suspended && input.enabled === true && !menu.enabled) {
      throw new ForbiddenException('This menu is suspended: it cannot be turned on');
    }
    const errors = this.textIssues(input);
    const { revision, slug, content: contentInput, acceptTerms, termsVersion, ...fields } = input;
    if (!foreign) errors.push(...termsIssues({ acceptTerms, termsVersion }));
    errors.push(...(await this.appearanceIssues(menu.id, input)));
    if (input.openingHours) errors.push(...openingHoursIssues(input.openingHours));
    const move: { claim?: string; leave?: { slug: string; expiresAt: Date } } = {};
    if (slug !== undefined && slug !== menu.slug) {
      if (suspended) throw new ForbiddenException('This menu is suspended: its link cannot change');
      const admin = await this.ownerIsAdmin(user, menu, foreign);
      const problem = slugProblem(slug, { admin });
      if (problem) errors.push({ path: 'slug', message: SLUG_MESSAGES[problem] });
    }
    // Settings and content are validated together: nothing is written unless both are fine.
    let content: MenuContent | undefined;
    const language = input.language ?? menu.language;
    if (contentInput !== undefined) {
      // The twins are checked against the language the menu will have.
      const parsed = parseContent(contentInput, {
        kind: input.kind ?? menu.kind,
        limits,
        language,
      });
      if (parsed.ok) {
        content = parsed.content;
        errors.push(...(await this.checkPhotos(menu, content, limits.photos)));
      } else errors.push(...parsed.errors);
    } else if (language === 'EN' && hasEnglishTwins(readContent(menu.content))) {
      errors.push({ path: 'language', message: 'Remove the English texts first' });
    }
    if (errors.length > 0) throw unprocessable(errors);
    // The owner's save of a menu without the current terms: nothing is written without them, and
    // nothing already checked above depended on them (a stale revision answered before).
    const onlyPause =
      contentInput === undefined &&
      slug === undefined &&
      Object.entries(fields).filter(([, value]) => value !== undefined).length === 1 &&
      fields.enabled === false;
    const acceptance = foreign
      ? null
      : this.termsDecision(menu, { acceptTerms, termsVersion }, onlyPause, now);

    const { openingHours, ...columns } = fields;
    const data: Prisma.MenuUncheckedUpdateManyInput = { ...columns, ...acceptance };
    if (openingHours !== undefined) {
      // Seven closed days are no hours.
      data.openingHours = (openingHours && normalizeOpeningHours(openingHours)) ?? Prisma.DbNull;
    }
    if (fields.accentColor) data.accentColor = fields.accentColor.toLowerCase();
    if (content) data.content = content as unknown as Prisma.InputJsonValue;
    if (slug !== undefined && slug !== menu.slug) {
      if (await this.slugTaken(slug, menu.ownerId, menu.id, now)) {
        throw new ConflictException('That link is taken');
      }
      // The changes of the last 30 days, from the menu's own record (not from the redirects).
      const since = now.getTime() - SLUG_CHANGES_WINDOW_DAYS * DAY_MS;
      const recent = menu.slugChangedAt.filter((at) => at.getTime() >= since);
      if (recent.length >= SLUG_CHANGES_MAX) {
        throw new ConflictException({
          message: `A link can change ${SLUG_CHANGES_MAX} times in ${SLUG_CHANGES_WINDOW_DAYS} days`,
          code: 'SLUG_CHANGE_LIMIT',
        });
      }
      data.slug = slug;
      data.slugChangedAt = { set: [...recent, now] };
      move.claim = slug;
      move.leave = {
        slug: menu.slug,
        expiresAt: new Date(now.getTime() + SLUG_REDIRECT_DAYS * DAY_MS),
      };
    }
    if (content === undefined && input.kind === 'CATALOGUE' && menu.kind === 'MENU') {
      // A catalogue has no allergens.
      data.content = withoutAllergens(
        readContent(menu.content),
      ) as unknown as Prisma.InputJsonValue;
    }

    // Pausing or resuming reaches the website at once; any other change within a minute.
    const quick = input.enabled !== undefined && input.enabled !== menu.enabled;
    let updated: Menu | null;
    try {
      updated = await this.repository.update(menu.id, revision, data, move, now, {
        at: new Date(now.getTime() + (quick ? 0 : SITE_BUILD_DELAY_MS)),
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('That link is taken');
      if (error instanceof LinkedMenuEnglishError) throw unprocessable([englishWhileLinked()]);
      throw error;
    }
    if (!updated) throw staleRevision();
    await this.removeReplacedImages(menu, updated);
    await this.logTeamEdit(user, menu, foreign, 'settings');
    return this.view(updated, now, user);
  }

  async putContent(
    user: AuthUser,
    id: string,
    input: PutContentInput,
    now = new Date(),
  ): Promise<MenuView> {
    const { menu, foreign } = await this.access(user, id);
    if (input.revision !== menu.revision) throw staleRevision();
    const limits = menuLimits(await this.planOf(menu.ownerId));
    const parsed = parseContent(input.content, {
      kind: menu.kind,
      limits,
      language: menu.language,
    });
    const errors = parsed.ok
      ? await this.checkPhotos(menu, parsed.content, limits.photos)
      : [...parsed.errors];
    const terms = { acceptTerms: input.acceptTerms, termsVersion: input.termsVersion };
    if (!foreign) errors.push(...termsIssues(terms));
    if (!parsed.ok || errors.length > 0) throw unprocessable(errors);
    const acceptance = foreign ? null : this.termsDecision(menu, terms, false, now);
    const updated = await this.repository.update(
      menu.id,
      input.revision,
      { content: parsed.content as unknown as Prisma.InputJsonValue, ...acceptance },
      {},
      now,
      { at: new Date(now.getTime() + SITE_BUILD_DELAY_MS) },
    );
    if (!updated) throw staleRevision();
    await this.removeReplacedImages(menu, updated);
    await this.logTeamEdit(user, menu, foreign, 'content');
    return this.view(updated, now, user);
  }

  /**
   * What the owner's save must also write, or a refusal (decision 149). Nothing when the menu
   * already has the current terms (the stored date is kept), the acceptance when the request
   * carries it, and `409` `MENU_TERMS_REQUIRED` when it doesn't and the save is not just a pause
   * (pausing makes a menu safer). The acceptance goes in the same revision-guarded update as the
   * save, so a save that fails or loses the race writes none.
   */
  private termsDecision(
    menu: Menu,
    given: { acceptTerms?: boolean; termsVersion?: string },
    onlyPause: boolean,
    now: Date,
  ): { termsVersion: string; termsAcceptedAt: Date } | null {
    const accepted = menu.termsVersion === MENU_TERMS_VERSION;
    if (given.acceptTerms !== true) {
      if (accepted || onlyPause) return null;
      throw new ConflictException({
        message: 'Accept the terms of Menu to save this menu',
        code: 'MENU_TERMS_REQUIRED',
      });
    }
    if (given.termsVersion !== MENU_TERMS_VERSION) throw termsChanged();
    return accepted ? null : { termsVersion: MENU_TERMS_VERSION, termsAcceptedAt: now };
  }

  /** The availability page's quick change: applied to the stored content, no revision needed. */
  async setItemFlags(
    user: AuthUser,
    id: string,
    key: string,
    flags: ItemFlagsInput,
    now = new Date(),
  ): Promise<{ revision: number }> {
    for (let attempt = 0; attempt < QUICK_CHANGE_TRIES; attempt += 1) {
      const { menu, foreign } = await this.access(user, id);
      const content = withItemFlags(readContent(menu.content), key, flags);
      if (!content) throw new NotFoundException('Item not found');
      const updated = await this.repository.update(
        menu.id,
        menu.revision,
        { content: content as unknown as Prisma.InputJsonValue },
        {},
        now,
        { at: new Date(now.getTime() + SITE_BUILD_DELAY_MS) },
      );
      if (updated) {
        await this.logTeamEdit(user, menu, foreign, 'item');
        return { revision: updated.revision };
      }
    }
    throw new ConflictException('The menu is being edited; try again');
  }

  async slugCheck(
    user: AuthUser,
    slug: string,
    menuId: string | undefined,
    now = new Date(),
  ): Promise<{ available: boolean; reason?: 'taken' | 'reserved' | 'invalid' }> {
    const wanted = slug.trim().toLowerCase();
    // The slug of a linked menu checked by a person of its owner's account (or an admin) is
    // checked for the owner.
    const target = menuId ? await this.access(user, menuId).catch(() => null) : null;
    const ownerId = target ? target.menu.ownerId : user.id;
    const admin = target
      ? await this.ownerIsAdmin(user, target.menu, target.foreign)
      : user.role === 'ADMIN';
    const problem = slugProblem(wanted, { admin });
    if (problem) return { available: false, reason: problem };
    const except = target?.menu.id;
    if (await this.slugTaken(wanted, ownerId, except, now)) {
      return { available: false, reason: 'taken' };
    }
    return { available: true };
  }

  /** The same QR as `qr`, as a PNG (3c). */
  async qrPng(user: AuthUser, id: string): Promise<Buffer> {
    const { menu } = await this.access(user, id);
    return menuQrPng(this.link(menu.slug));
  }

  async qr(user: AuthUser, id: string): Promise<string> {
    const { menu } = await this.access(user, id);
    const es = menu.language === 'ES';
    return menuQrSvg(
      this.link(menu.slug),
      es ? `Código QR de ${menu.businessName}` : `QR code of ${menu.businessName}`,
    );
  }

  /** Owner only. A website that showed it loses `/carta` (the job rebuilds it at once). */
  async remove(user: AuthUser, id: string, now = new Date()): Promise<void> {
    const menu = await this.own(user, id);
    const site = await this.repository.delete(id, now);
    // A folder left behind is removed by the daily job.
    await this.photos
      .removeMenu(menu.id)
      .catch((error: unknown) => this.logger.error(`Menu photos not deleted: ${String(error)}`));
    if (site) {
      await this.activity.record(user, {
        action: 'project.site_menu_unlinked',
        targetId: site.projectId,
        targetLabel: site.projectName,
        details: { menuId: menu.id, slug: menu.slug, reason: 'menu_deleted' },
      });
    }
  }

  // ---- Photos and logo --------------------------------------------------------------------------

  /**
   * Stores a photo for one of the menu's items (whoever may edit the menu). Nothing in the menu
   * changes: it shows once the item that refers to it is saved.
   */
  async uploadPhoto(
    user: AuthUser,
    id: string,
    data: Buffer | undefined,
  ): Promise<{ photo: string }> {
    return { photo: await this.upload(user, id, data, processMenuPhoto) };
  }

  /** Stores a logo (3b) the same way: it shows once a save names it. */
  async uploadLogo(
    user: AuthUser,
    id: string,
    data: Buffer | undefined,
  ): Promise<{ logo: string }> {
    return { logo: await this.upload(user, id, data, processMenuLogo) };
  }

  private async upload(
    user: AuthUser,
    id: string,
    data: Buffer | undefined,
    process: (input: Buffer) => Promise<Buffer | undefined>,
  ): Promise<string> {
    const { menu } = await this.access(user, id);
    if (!data || data.length === 0) {
      throw new BadRequestException('Send the image in a multipart field called "file"');
    }
    // Photos and logo share the folder's limit. Checked before the work of processing and again
    // as the file is written.
    const max = menuFolderLimit(
      menuLimits(await this.planOf(menu.ownerId)),
      photoCount(readContent(menu.content)),
    );
    if ((await this.photos.list(menu.id)).length >= max) throw tooManyPhotos();
    const image = await process(data);
    if (!image) throw new BadRequestException('Only PNG, JPEG and WebP images are accepted');
    const name = await this.photos.write(menu.id, image, max);
    if (!name) throw tooManyPhotos();
    return name;
  }

  /**
   * A stored photo, for anyone: 404 for an unknown menu or file and for a suspended menu (a
   * takedown reaches direct links). A paused menu still serves them.
   */
  async photo(menuId: string, file: string): Promise<{ stream: ReadStream; size: number }> {
    const menu = MENU_FOLDER.test(menuId) ? await this.repository.findSuspension(menuId) : null;
    const size =
      menu && menu.suspendedAt === null ? await this.photos.size(menuId, file) : undefined;
    if (size === undefined) throw new NotFoundException('Photo not found');
    return { stream: this.photos.read(menuId, file), size };
  }

  // ---- Public -----------------------------------------------------------------------------------

  /**
   * The menu behind a link: the menu, a redirect to the new link of one renamed, or 404. A missing,
   * paused or suspended menu answers the same, so a page doesn't reveal why.
   */
  async publicLookup(
    slug: string,
    lang?: PublicMenuQuery['lang'],
    now = new Date(),
  ): Promise<PublicLookup> {
    const menu = await this.repository.findBySlug(slug);
    if (menu) {
      if (!isLive(menu)) throw notAvailable();
      const site = await this.repository.linkedSite(menu.id);
      const plan = await this.planOf(menu.ownerId);
      return { found: 'menu', menu: this.publicView(menu, lang, site, plan) };
    }
    const redirect = await this.repository.findRedirect(slug);
    if (redirect && redirect.expiresAt > now) {
      const target = await this.repository.findById(redirect.menuId);
      if (target && isLive(target)) return { found: 'redirect', slug: target.slug };
    }
    throw notAvailable();
  }

  async sitemap(): Promise<{ items: SitemapEntry[] }> {
    const rows = await this.repository.sitemap(SITEMAP_MAX);
    return {
      items: rows.map((row) => ({
        slug: row.slug,
        language: row.language,
        updatedAt: row.updatedAt.toISOString(),
        hasEnglish: row.translations.includes('EN'),
        translations: row.translations,
      })),
    };
  }

  /** A visitor reports a menu: stored, and the team inbox is emailed. */
  async report(input: ReportInput, ip: string): Promise<void> {
    if (input.website && input.website.trim() !== '') {
      this.logger.warn('Menu report honeypot triggered; report discarded');
      return;
    }
    if (!this.reportsPerIp.take(ip)) {
      throw new HttpException('Too many reports today', HttpStatus.TOO_MANY_REQUESTS);
    }
    const menu = await this.repository.findBySlug(input.slug);
    if (!menu) throw new NotFoundException('Menu not found');
    const email = input.email ? input.email.trim().toLowerCase() : null;
    await this.repository.createReport({
      menuId: menu.id,
      slug: menu.slug,
      businessName: menu.businessName,
      reason: input.reason,
      details: input.details,
      email,
    });
    try {
      await this.mail.send(
        menuReportEmail({
          to: this.config.leadsNotifyTo,
          slug: menu.slug,
          businessName: menu.businessName,
          reason: input.reason,
          details: input.details,
          email,
          adminUrl: `${this.config.siteUrl}/es/admin/menus`,
          siteUrl: this.config.siteUrl,
        }),
      );
    } catch (error) {
      this.logger.error(`Menu report email failed: ${String(error)}`);
    }
  }

  // ---- Helpers ----------------------------------------------------------------------------------

  /** The plan of the account that owns a menu (3e): it decides the limits and the badge. */
  private async planOf(ownerId: string): Promise<MenuPlan> {
    return menuPlanOf(await this.repository.subscriptionStatus(ownerId));
  }

  /** `photoIssues` against the menu's own folder and what it has stored now. */
  private async checkPhotos(
    menu: Menu,
    content: MenuContent,
    max: number,
  ): Promise<ContentIssue[]> {
    if (contentPhotos(content).length === 0) return [];
    const stored = await this.photos.list(menu.id);
    const before = photoCount(readContent(menu.content));
    return photoIssues(content, new Set(stored.map((file) => file.name)), max, before);
  }

  /**
   * The checks of a save's logo and accent colour (3b). A logo is the name of a file in **this**
   * menu's folder, so a path or another menu's file is refused like any missing one.
   */
  private async appearanceIssues(
    menuId: string,
    { logo, accentColor }: Pick<UpdateMenuInput, 'logo' | 'accentColor'>,
  ): Promise<ContentIssue[]> {
    const errors: ContentIssue[] = [];
    if (typeof logo === 'string') {
      const stored = await this.photos.list(menuId);
      if (!stored.some((file) => file.name === logo)) {
        errors.push({ path: 'logo', message: 'Upload this logo again' });
      }
    }
    if (typeof accentColor === 'string') {
      const problem = accentProblem(accentColor);
      if (problem) errors.push({ path: 'accentColor', message: problem });
    }
    return errors;
  }

  /**
   * After a successful save: the files (photos and logo together) the menu referred to before and
   * no longer does are deleted. The save already happened, so a failure is logged and left to the
   * daily job.
   */
  private async removeReplacedImages(previous: Menu, saved: Menu): Promise<void> {
    const kept = new Set(menuImages(saved));
    for (const file of menuImages(previous)) {
      if (kept.has(file)) continue;
      try {
        await this.photos.remove(previous.id, file);
      } catch (error) {
        this.logger.error(`Menu image not deleted: ${String(error)}`);
      }
    }
  }

  /** The public link, `menu.codeqlick.com/<slug>`. */
  link(slug: string): string {
    return `${this.config.webappUrl('menu')}/${slug}`;
  }

  /**
   * Whether a slug is used by another menu, or reserved by another owner's redirect still working.
   * `except` is the menu being edited; the owner's own old slugs and expired redirects are free.
   */
  private async slugTaken(
    slug: string,
    ownerId: string,
    except: string | undefined,
    now: Date,
  ): Promise<boolean> {
    const menu = await this.repository.findBySlug(slug);
    if (menu && menu.id !== except) return true;
    const redirect = await this.repository.findRedirect(slug);
    return !!redirect && redirect.expiresAt > now && redirect.menu.ownerId !== ownerId;
  }

  /** Plain-text rules of the top-level texts: 422 with the field's name. */
  private textIssues(input: Partial<Record<string, unknown>>): ContentIssue[] {
    const issues: ContentIssue[] = [];
    for (const field of ['businessName', 'title', 'intro', 'address', 'openingNote', 'note']) {
      const value = input[field];
      if (typeof value !== 'string') continue;
      const problem = textProblem(value);
      if (problem) issues.push({ path: field, message: problem });
    }
    return issues;
  }

  private async own(user: AuthUser, id: string): Promise<Menu> {
    const menu = await this.repository.findById(id);
    if (!menu || menu.ownerId !== user.id) throw new NotFoundException('Menu not found');
    return menu;
  }

  /**
   * The menu for reading or editing it (architecture 4.20): the owner's, or a **linked** menu for
   * the people of its owner's account and for admins (so the team can fix a client's menu). Any
   * other menu is the owner's alone and answers 404 to everyone else.
   */
  private async access(user: AuthUser, id: string): Promise<{ menu: Menu; foreign: boolean }> {
    const menu = await this.repository.findById(id);
    if (!menu) throw new NotFoundException('Menu not found');
    if (menu.ownerId === user.id) return { menu, foreign: false };
    const team = user.role === 'ADMIN' || accountOf(user) === menu.ownerId;
    const site = team ? await this.repository.linkedSite(id) : null;
    // People of the account also need the website's project to still be the owner's (a transfer
    // unlinks, but this is checked on its own).
    if (!site || (user.role !== 'ADMIN' && site.project.clientId !== menu.ownerId)) {
      throw new NotFoundException('Menu not found');
    }
    return { menu, foreign: true };
  }

  /** Whether the menu's owner is an admin (the slug rule on `codeqlick` is the owner's). */
  private async ownerIsAdmin(user: AuthUser, menu: Menu, foreign: boolean): Promise<boolean> {
    if (!foreign) return user.role === 'ADMIN';
    return (await this.repository.roleOf(menu.ownerId)) === 'ADMIN';
  }

  /** An admin saving a menu that is not theirs is logged (`menu.team_edit`). */
  private async logTeamEdit(
    user: AuthUser,
    menu: Menu,
    foreign: boolean,
    part: 'settings' | 'content' | 'item',
  ): Promise<void> {
    if (!foreign || user.role !== 'ADMIN') return;
    await this.activity.record(user, {
      action: 'menu.team_edit',
      targetId: menu.id,
      targetLabel: menu.slug,
      details: { part },
    });
  }

  private async view(menu: Menu, now: Date, viewer: AuthUser): Promise<MenuView> {
    const redirects = await this.repository.activeRedirects(menu.id, now);
    const site = await this.repository.linkedSite(menu.id);
    const limits = menuLimits(await this.planOf(menu.ownerId));
    return {
      id: menu.id,
      owned: menu.ownerId === viewer.id,
      slug: menu.slug,
      url: this.link(menu.slug),
      kind: menu.kind,
      businessName: menu.businessName,
      language: menu.language,
      currency: menu.currency,
      title: menu.title,
      intro: menu.intro,
      address: menu.address,
      openingNote: menu.openingNote,
      note: menu.note,
      logo: menu.logo,
      accentColor: menu.accentColor,
      openingHours: readOpeningHours(menu.openingHours),
      enabled: menu.enabled,
      indexable: menu.indexable,
      suspended: menu.suspendedAt !== null,
      suspendedReason: menu.suspendedAt ? menu.suspendedReason : null,
      revision: menu.revision,
      termsVersion: MENU_TERMS_VERSION,
      termsAccepted: menu.termsVersion === MENU_TERMS_VERSION,
      content: readContent(menu.content),
      photoLimit: limits.photos,
      showBadge: limits.showBadge,
      redirects: redirects.map((row) => ({
        slug: row.slug,
        expiresAt: row.expiresAt.toISOString(),
      })),
      site: site
        ? {
            projectId: site.projectId,
            name: site.project.name,
            url: siteAddress(site, this.config.sitesPreviewDomain),
            status: site.status,
            menuEnabled: site.menuEnabled,
            live: linkLive(menu, site),
          }
        : null,
      createdAt: menu.createdAt.toISOString(),
      updatedAt: menu.updatedAt.toISOString(),
    };
  }

  private publicView(
    menu: Menu,
    lang: PublicMenuQuery['lang'],
    site: LinkedSite | null,
    plan: MenuPlan,
  ): PublicMenu {
    const stored = readContent(menu.content);
    const visible = publicContent(stored, menu.kind);
    const translations = translationsOf(visible, menu.language);
    // Twins are resolved only for a language the menu has texts for (never its own).
    const code = TWIN_CODES.find(
      (twinCode) =>
        twinCode === lang && translations.includes(twinCode.toUpperCase() as TranslationLanguage),
    );
    const twin = (code && visible[code]) || {};
    const pick = (field: 'title' | 'intro' | 'openingNote' | 'note'): string => {
      const text = twin[field];
      return text !== undefined && text.trim() !== '' ? text : menu[field];
    };
    return {
      id: menu.id,
      slug: menu.slug,
      kind: menu.kind,
      businessName: menu.businessName,
      language: menu.language,
      currency: menu.currency,
      title: pick('title'),
      intro: pick('intro'),
      address: menu.address,
      openingNote: pick('openingNote'),
      note: pick('note'),
      logo: menu.logo,
      accentColor: menu.accentColor,
      openingHours: readOpeningHours(menu.openingHours),
      content: code ? resolveTwin(visible, code) : withoutTwins(visible),
      indexable: menu.indexable,
      showBadge: menuLimits(plan).showBadge,
      hasEnglish: translations.includes('EN'),
      translations,
      textsLanguage: code ? (code.toUpperCase() as TranslationLanguage) : menu.language,
      site:
        site && linkLive(menu, site)
          ? { origin: `https://${site.domain}`, english: siteHasEnglish(site) }
          : null,
    };
  }
}

/** Whether the content has any English twin written (stored twins are never empty). */
function hasEnglishTwins(content: MenuContent): boolean {
  return (
    content.en !== undefined ||
    content.categories.some(
      (category) =>
        category.en !== undefined || category.items.some((item) => item.en !== undefined),
    )
  );
}

/** Whether the page is served: enabled and not suspended. */
export function isLive(menu: Pick<Menu, 'enabled' | 'suspendedAt'>): boolean {
  return menu.enabled && menu.suspendedAt === null;
}

function englishWhileLinked(): ContentIssue {
  return {
    path: 'language',
    message: 'This menu is shown on a website, which is in Spanish: it cannot be in English',
  };
}

function notAvailable(): NotFoundException {
  return new NotFoundException('This menu is not available');
}

/** `acceptTerms` needs the version it refers to. */
function termsIssues(input: { acceptTerms?: boolean; termsVersion?: string }): ContentIssue[] {
  return input.acceptTerms === true && input.termsVersion === undefined
    ? [{ path: 'termsVersion', message: 'Say which version of the terms you accept' }]
    : [];
}

function termsChanged(): ConflictException {
  return new ConflictException({
    message: 'The terms of Menu changed; read and accept them again',
    code: 'MENU_TERMS_CHANGED',
  });
}

function tooManyPhotos(): ConflictException {
  return new ConflictException({
    message: 'This menu has too many uploaded photos; save it or try again tomorrow',
    code: 'MENU_PHOTO_LIMIT',
  });
}

function staleRevision(): ConflictException {
  return new ConflictException({
    message: 'The menu was changed somewhere else; reload it',
    code: 'STALE_REVISION',
  });
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}
