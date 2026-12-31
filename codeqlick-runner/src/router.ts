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
  log?: (message: string) => void;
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
  /** When a route last went out of what Caddy holds; the runner starting counts as one. */
  private lastRemoval: number;
  /** The addresses a route to went out of Caddy, and when. */
  private readonly removedAt = new Map<string, number>();
  /** Why the last attempt failed, or null. Reported as the machine's error. */
  error: string | null = null;

  constructor(deps: RouterDeps) {
    this.deps = {
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      minIntervalMs: TIMING.caddyLoadEveryMs,
      log: () => undefined,
      ...deps,
    };
    this.lastRemoval = this.deps.now();
  }

  private desired(): unknown {
    return buildConfig(this.deps.routes(), this.deps.options);
  }

  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = this.chain.then(job, job);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** The `host=address` pairs a configuration routes to. */
  private pairsOf(config: unknown): Set<string> {
    const suffix = `:${APP.port}`;
    return new Set(
      loadedRoutes(config).map(
        (route) =>
          `${route.host}=${route.dial.endsWith(suffix) ? route.dial.slice(0, -suffix.length) : route.dial}`,
      ),
    );
  }

  /**
   * What went out of the configuration Caddy actually holds with this load (read from Caddy, not
   * from our table): requests may still be dialling those addresses.
   */
  private noteRemovals(before: Set<string> | null, after: unknown): void {
    const now = this.deps.now();
    if (before === null) {
      this.lastRemoval = now;
      return;
    }
    const kept = this.pairsOf(after);
    for (const pair of before) {
      if (kept.has(pair)) continue;
      this.lastRemoval = now;
      this.removedAt.set(pair.slice(pair.lastIndexOf('=') + 1), now);
    }
  }

  /** Did a route to this address go out of Caddy after `since`? */
  removedSince(ip: string, since: number): boolean {
    const at = this.removedAt.get(ip);
    return at !== undefined && at > since;
  }

  /** Did a route to this address go out less than the quarantine ago? */
  removedRecently(ip: string): boolean {
    return this.removedSince(ip, this.deps.now() - TIMING.addressQuarantineMs);
  }

  private loadNow(): Promise<void> {
    return this.exclusive(async () => {
      const config = this.desired();
      this.deps.log(
        `caddy load: ${this.deps
          .routes()
          .map((r) => `${r.host}=${r.ip ?? 'off'}`)
          .join(' ')}`,
      );
      try {
        let before: Set<string> | null = null;
        try {
          before = this.pairsOf(await this.deps.admin.loaded());
        } catch {
          // Unknown: counts as a removal.
        }
        await this.deps.admin.load(config);
        this.lastLoad = this.deps.now();
        const after = await this.deps.admin.loaded();
        this.noteRemovals(before, after);
        if (!sameConfig(after, config))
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
   * that its own running container does not hold would send one app's host to another app. Each
   * pass reads Docker again (`refresh`), takes out every loaded route that `held` does not vouch
   * for and confirms it, and waits until no route has gone out for the quarantine (requests that
   * were dialling the dead address end); it ends on a pass that found nothing to do. Throws when it
   * cannot get there.
   */
  async ensureSound(
    held: (host: string, ip: string) => boolean,
    refresh: () => Promise<void> = async () => undefined,
  ): Promise<void> {
    for (let pass = 0; pass < 20; pass += 1) {
      await refresh();
      const loaded = await this.deps.admin.loaded();
      const suffix = `:${APP.port}`;
      const bad = loadedRoutes(loaded).filter((route) => {
        if (!route.dial.endsWith(suffix)) return true;
        return !held(route.host, route.dial.slice(0, -suffix.length));
      });
      if (bad.length > 0) {
        this.deps.log(`address rule: out ${bad.map((r) => `${r.host}=${r.dial}`).join(' ')}`);
        await this.loadNow();
        this.lastRemoval = this.deps.now();
        continue;
      }
      const wait = this.lastRemoval + TIMING.addressQuarantineMs - this.deps.now();
      if (wait <= 0) return;
      await this.deps.sleep(wait);
    }
    throw new Error('Caddy still has a route to an address that is not held');
  }
}
