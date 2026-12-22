import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { contentPhotos, readContent } from './menu-content.js';
import { REPORT_RETENTION_MONTHS } from './menu-limits.js';
import { MenuPhotoStorage } from './menu-photo.storage.js';
import { MenusRepository } from './menus.repository.js';

/** First run some minutes after start-up, then once a day. */
const FIRST_RUN_DELAY_MS = 5 * 60_000;
const INTERVAL_MS = 24 * 3_600_000;
/** An unsaved upload is kept this long, so an editor left open can still save it. */
export const UNUSED_PHOTO_MS = 24 * 3_600_000;

/** The reports' cut-off: this many months before `now`. */
export function reportsCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - REPORT_RETENTION_MONTHS);
  return cutoff;
}

/**
 * The daily job of Menu (architecture 4.20, Retention): reports older than 12 months and the
 * slug redirects that expired are deleted, and so are the photos nothing uses (3a). Runs in the
 * API process (a single instance); off in tests, like the other jobs.
 */
@Injectable()
export class MenusMaintenanceService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(MenusMaintenanceService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly repository: MenusRepository,
    private readonly config: AppConfigService,
    private readonly photos: MenuPhotoStorage,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.nodeEnv === 'test') return;
    this.timer = setTimeout(() => {
      void this.run();
      this.timer = setInterval(() => void this.run(), INTERVAL_MS).unref();
    }, FIRST_RUN_DELAY_MS).unref();
  }

  onApplicationShutdown(): void {
    clearTimeout(this.timer);
  }

  /** Never throws: a failed run is logged and tried again the next day. */
  async run(now = new Date()): Promise<{ reports: number; redirects: number; photos: number }> {
    const done = { reports: 0, redirects: 0, photos: 0 };
    try {
      done.reports = await this.repository.purgeReportsBefore(reportsCutoff(now));
      done.redirects = await this.repository.purgeExpiredRedirects(now);
      if (done.reports + done.redirects > 0) {
        this.logger.log(
          `Deleted ${done.reports} old menu reports and ${done.redirects} expired redirects`,
        );
      }
    } catch (error) {
      this.logFailure(error);
    }
    try {
      done.photos = await this.sweepPhotos(now);
      if (done.photos > 0) this.logger.log(`Deleted ${done.photos} unused menu photos`);
    } catch (error) {
      this.logFailure(error);
    }
    return done;
  }

  /**
   * Removes the folders of menus that no longer exist (deleted accounts) and the files no content
   * refers to that are older than a day. Returns how many files went.
   */
  private async sweepPhotos(now: Date): Promise<number> {
    let removed = 0;
    for (const menuId of await this.photos.folders()) {
      try {
        // The files first and the content after, so a save made in between is seen.
        const files = await this.photos.list(menuId);
        const menu = await this.repository.findContent(menuId);
        if (!menu) {
          await this.photos.removeMenu(menuId);
          removed += files.length;
          continue;
        }
        const used = new Set(contentPhotos(readContent(menu.content)));
        for (const file of files) {
          if (used.has(file.name)) continue;
          if (now.getTime() - file.modifiedAt.getTime() < UNUSED_PHOTO_MS) continue;
          await this.photos.remove(menuId, file.name);
          removed += 1;
        }
      } catch (error) {
        this.logFailure(error);
      }
    }
    return removed;
  }

  private logFailure(error: unknown): void {
    this.logger.error('Menu maintenance failed', error instanceof Error ? error.stack : error);
  }
}
