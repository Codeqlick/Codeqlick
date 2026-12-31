import { buildConfig, type CaddyOptions, loadedRoutes, type Route, sameConfig } from './caddy.ts';
import { APP, TIMING } from './limits.ts';

export interface AdminLike {
  loaded(): Promise<unknown>;
  load(config: unknown): Promise<void>;
}

export interface RouterDeps {
  admin: AdminLike;
  options: CaddyOptions;
  /** The routes as they should be now; read at the moment of each load. */
  routes: () => Route[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  minIntervalMs?: number;
}

/**
 * Loads Caddy's configuration (architecture 8.5, "Caddy"). Changes are gathered into at most one
 * load every 5 seconds; a route going out does not wait. Every load is read back and compared.
 */
export class Router {
  private readonly deps: Required<RouterDeps>;
  private chain: Promise<unknown> = Promise.resolve();
  private pending: Promise<void> | null = null;
  private lastLoad = Number.NEGATIVE_INFINITY;
  /** Why the last attempt failed, or null. Reported as the machine's error. */
  error: string | null = null;

  constructor(deps: RouterDeps) {
    this.deps = {
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      minIntervalMs: TIMING.caddyLoadEveryMs,
      ...deps,
    };
  }

  private desired(): unknown {
    return buildConfig(this.deps.routes(), this.deps.options);
  }

  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = this.chain.then(job, job);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private loadNow(): Promise<void> {
    return this.exclusive(async () => {
      const config = this.desired();
      try {
        await this.deps.admin.load(config);
        this.lastLoad = this.deps.now();
        if (!sameConfig(await this.deps.admin.loaded(), config))
          throw new Error('Caddy does not hold the configuration just loaded');
        this.error = null;
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
        throw error;
      }
    });
  }

  /**
   * Makes Caddy hold the routes. `urgent` loads at once (a route going out); otherwise the load
   * joins the next batch, at most one every 5 seconds. Resolves when a load made after the call
   * has finished.
   */
  apply(urgent: boolean): Promise<void> {
    if (urgent) return this.loadNow();
    if (this.pending) return this.pending;
    const wait = Math.max(0, this.lastLoad + this.deps.minIntervalMs - this.deps.now());
    const batch = (async () => {
      // Always yields once, so `pending` is set before it is cleared.
      await (wait > 0 ? this.deps.sleep(wait) : Promise.resolve());
      // Let the next change start a new batch while this one loads.
      this.pending = null;
      await this.loadNow();
    })();
    this.pending = batch;
    batch.catch(() => undefined);
    return batch;
  }

  /** At every sync: if Caddy does not hold what it should (it restarted), load it again. */
  async reconcile(): Promise<'same' | 'scheduled'> {
    try {
      const loaded = await this.deps.admin.loaded();
      if (sameConfig(loaded, this.desired())) {
        this.error = null;
        return 'same';
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      return 'scheduled';
    }
    this.apply(false).catch(() => undefined);
    return 'scheduled';
  }

  /**
   * The address rule: Docker gives a freed address to the next container, so a route to an address
   * that its own running container does not hold would send one app's host to another app. Takes
   * out every loaded route that `held` does not vouch for and confirms it; throws if it cannot.
   */
  async ensureSound(held: (host: string, ip: string) => boolean): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const loaded = await this.deps.admin.loaded();
      const bad = loadedRoutes(loaded).filter((route) => {
        const suffix = `:${APP.port}`;
        if (!route.dial.endsWith(suffix)) return true;
        return !held(route.host, route.dial.slice(0, -suffix.length));
      });
      if (bad.length === 0) return;
      await this.loadNow();
    }
    throw new Error('Caddy still has a route to an address that is not held');
  }
}
