import { Api, type Report, Unauthorized } from './api.ts';
import { InvalidList } from './list.ts';
import { TIMING } from './limits.ts';
import { diskFreeMb, memoryFreeMb } from './machine.ts';
import { instancesDir, type Settings } from './settings.ts';
import type { Store } from './state.ts';
import type { Supervisor } from './supervisor.ts';
import { describeError } from './text.ts';
import { VERSION } from './version.ts';

/** Waits, or until `signal` aborts; leaves no listener behind. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The loop: every 5 seconds, one sync at a time, whatever the instances are doing. The report goes
 * out, the list comes back, and a valid list is kept on disk and held. Without the API everything
 * goes on from the last valid list; a `401` counts as no API and is tried once a minute.
 */
export class SyncLoop {
  private readonly startedAt = new Date().toISOString();
  private blockedUntil = 0;
  private lastSaved = '';
  private running = false;
  private lastWarned = 0;
  /** The last round went well from end to end: said once, when it starts to be true. */
  private accepted = false;
  /** Why the list could not be kept on disk, or null: reported, and never a reason to ignore it. */
  saveError: string | null = null;

  private readonly settings: Settings;
  private readonly api: Api;
  private readonly supervisor: Supervisor;
  private readonly store: Store;

  constructor(settings: Settings, api: Api, supervisor: Supervisor, store: Store) {
    this.settings = settings;
    this.api = api;
    this.supervisor = supervisor;
    this.store = store;
  }

  async report(): Promise<Report> {
    const disk = await diskFreeMb(instancesDir(this.settings));
    const machine = await this.supervisor.machineError(disk);
    const error = [machine, this.saveError].filter(Boolean).join('; ') || null;
    return {
      version: VERSION,
      startedAt: this.startedAt,
      memoryFreeMb: await memoryFreeMb(),
      diskFreeMb: disk ?? 0,
      error,
      instances: await this.supervisor.instanceReports(),
    };
  }

  /** One round. Never throws. */
  async tick(): Promise<void> {
    // Loud, and not on every sync: once a minute.
    if (this.settings.testOnly.length > 0 && Date.now() - this.lastWarned >= 60_000) {
      this.lastWarned = Date.now();
      for (const name of this.settings.testOnly)
        console.error(
          `UNSAFE TEST-ONLY SETTING ${name}: the apps are not isolated as in production`,
        );
    }
    let synced = false;
    try {
      await this.supervisor.retry();
      const report = await this.report();
      if (Date.now() >= this.blockedUntil) {
        try {
          const list = await this.api.sync(report);
          const saved = JSON.stringify(list);
          if (saved !== this.lastSaved) {
            try {
              await this.store.writeList(list);
              this.lastSaved = saved;
              this.saveError = null;
            } catch (error) {
              // A full disk must not make the runner deaf: the order is held all the same.
              this.saveError = `the list cannot be kept on disk: ${describeError(error)}`;
              console.error(this.saveError);
            }
          } else {
            // What is held is what is on disk.
            this.saveError = null;
          }
          await this.supervisor.hold(list);
          synced = this.saveError === null;
          if (!synced) this.accepted = false;
        } catch (error) {
          this.accepted = false;
          if (error instanceof Unauthorized) {
            this.blockedUntil = Date.now() + TIMING.unauthorizedRetryMs;
            console.error(`${error.message}; the apps go on, next try in a minute`);
          } else if (error instanceof InvalidList) {
            console.error(`${error.message}; the last valid list stays`);
          } else {
            console.error(`sync failed: ${describeError(error)}; the apps go on`);
          }
        }
      }
      // Caddy must hold what it should, also when it restarted.
      await this.supervisor.reconcileRoutes();
      // The newest of this line and the ones that report a failure is the state: check-runner.sh
      // reads it.
      if (synced && !this.accepted) {
        this.accepted = true;
        console.log('the API accepts the runner; its list is held');
      }
    } catch (error) {
      this.accepted = false;
      console.error(`tick failed: ${describeError(error)}`);
    }
  }

  /** Until `signal` aborts. A tick that takes longer than 5 seconds is not run twice at once. */
  async run(signal: AbortSignal): Promise<void> {
    if (this.running) return;
    this.running = true;
    while (!signal.aborted) {
      const began = Date.now();
      await this.tick();
      const wait = Math.max(0, this.settings.period.syncMs - (Date.now() - began));
      await pause(wait, signal);
    }
  }
}
