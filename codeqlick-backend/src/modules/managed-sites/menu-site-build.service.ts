import {
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { ManagedSitesRepository } from './managed-sites.repository.js';
import { ManagedSitesService } from './managed-sites.service.js';

/** A tick every 15 seconds, the first one a minute after start-up. */
const TICK_MS = 15_000;
const FIRST_TICK_DELAY_MS = 60_000;
/** Sites claimed per tick. */
const BATCH = 3;
/** Due sites looked at per tick to find them: a site skipped is not a slot. */
const SCAN = 30;

/**
 * Builds the websites whose menu changed (architecture 4.20, part 2b). A save only sets
 * `ManagedSite.menuDirtyAt` (60 s ahead, or now for the changes that must show quickly); this job
 * claims the due sites (their due time moves 15 minutes ahead as a lease, taken from the clock at
 * claim time), builds each one and clears the due time only if it still holds the lease's value
 * and the save counter (`menuDirtySeq`) is the one the claim returned, so a save made during the
 * build keeps its own whatever the clocks say, and a restart or a failed build loses nothing: the
 * site is due again when the lease ends. Each tick looks at up to 30 due rows, skips the sites
 * this process is already building (they use no slot) and claims at most 3. It builds the
 * published site only. Runs in the API process (a single instance); off in tests, which call
 * `tick`.
 */
@Injectable()
export class MenuSiteBuildService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(MenuSiteBuildService.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  /** The clock, replaceable in tests: every lease is taken from it when the site is claimed. */
  clock: () => Date = () => new Date();

  constructor(
    private readonly repository: ManagedSitesRepository,
    private readonly sites: ManagedSitesService,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.nodeEnv === 'test') return;
    this.timer = setTimeout(() => {
      void this.tick();
      this.timer = setInterval(() => void this.tick(), TICK_MS).unref();
    }, FIRST_TICK_DELAY_MS).unref();
  }

  onApplicationShutdown(): void {
    clearTimeout(this.timer);
    clearInterval(this.timer);
  }

  /**
   * Builds up to 3 due sites, one after the other. Never throws; a tick that finds the previous
   * one still running does nothing. Returns how many sites it built.
   */
  async tick(now = this.clock()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let built = 0;
    try {
      for (const due of await this.repository.dueMenuBuilds(now, SCAN)) {
        if (built >= BATCH) break;
        if (!due.menuDirtyAt) continue;
        // Being built by this process (a request's build, or the previous one): it is not due
        // for the job, and it does not use a slot. The build already folds what was saved.
        if (this.sites.isBuilding(due.projectId)) continue;
        // Builds are slow and one after the other: the lease starts when the site is claimed,
        // not when the tick did, so it is never already over by then.
        const claimedAt = this.clock();
        const lease = this.sites.lease(claimedAt);
        const seq = await this.repository.claimMenuBuild(due.id, due.menuDirtyAt, lease);
        if (seq === null) continue;
        try {
          await this.sites.buildHolding(due.projectId, { lease, seq });
          built += 1;
        } catch (error) {
          // Taken down since it was claimed: nothing to build and nothing wrong.
          if (error instanceof NotFoundException) continue;
          // The lease stays: the site is due again when it ends.
          this.logger.error(`Menu build of ${due.projectId} failed: ${String(error)}`);
        }
      }
    } catch (error) {
      this.logger.error('Menu build tick failed', error instanceof Error ? error.stack : error);
    } finally {
      this.running = false;
    }
    return built;
  }
}
