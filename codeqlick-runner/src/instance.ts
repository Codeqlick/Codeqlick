import { backoffMs, CrashLog } from './backoff.ts';
import type { Definition } from './list.ts';
import { TIMING } from './limits.ts';
import { cleanLine, describeError } from './text.ts';

/**
 * One app's life (architecture 8.5, "Starting an instance" and "Watching it"): prepare, start,
 * check, route, watch, and start again after a crash with a growing wait. It does no I/O of its
 * own: everything goes through `Ports`, so every race (a stop at each step) is a unit test.
 * A stop, or a new definition, cancels the steps at any point and then removes everything.
 */

export type InstanceState =
  'preparing' | 'starting' | 'running' | 'crashed' | 'failed' | 'stopping';

/** What the app or its artifact caused: wrong SHA-256, too large, refused archive, no health. */
export class AppFault extends Error {}

/** The container ended while it was being checked or held back. */
export class ContainerEnded extends Error {
  readonly exit: Exit;
  constructor(exit: Exit) {
    super(`the container ended with code ${exit.exitCode}`);
    this.exit = exit;
  }
}

export interface Exit {
  exitCode: number | null;
}

export interface RunningContainer {
  containerId: string;
  ip: string;
  /** When Docker started it (ms since the epoch). */
  startedAt: number;
}

export interface Ports {
  /** Download, verify and unpack the artifact; does nothing if the folder is already there. */
  prepare(definition: Definition, signal: AbortSignal): Promise<void>;
  /** Wait for room, make the address rule true, create and start. Cleans after itself on failure. */
  startContainer(definition: Definition, signal: AbortSignal): Promise<RunningContainer>;
  /** Three good answers in a row within a minute, then the same container still at the same address. */
  health(definition: Definition, container: RunningContainer, signal: AbortSignal): Promise<void>;
  routeIn(definition: Definition, container: RunningContainer, signal: AbortSignal): Promise<void>;
  /** Out of Caddy, confirmed. Never throws for a route that is not there. */
  routeOut(definition: Definition): Promise<void>;
  /** Resolves when the container ends, or with null after `withinMs` while it is still running. */
  waitExit(
    container: RunningContainer,
    signal: AbortSignal,
    withinMs?: number,
  ): Promise<Exit | null>;
  readOutput(container: RunningContainer): Promise<string>;
  /** Removes the (ended) container, freeing its address and name. */
  removeContainer(definition: Definition, container: RunningContainer | null): Promise<void>;
  /** Stops with SIGTERM, 30 seconds, SIGKILL; deletes the container and the folder. Idempotent. */
  cleanup(definition: Definition): Promise<void>;
  ranBefore(definition: Definition): boolean;
  markRan(definition: Definition): Promise<void>;
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  log(message: string): void;
}

export interface InstanceStatus {
  id: string;
  state: InstanceState;
  restarts: number;
  startedAt: number | null;
  exitCode: number | null;
  error: string | null;
  output: string | null;
}

/** A container that was already running when the runner started, and matches the list. */
export interface Adopted {
  container: RunningContainer;
  /** Its route was loaded in Caddy and is still right: it stays `running`, untouched. */
  routed: boolean;
}

export class Instance {
  readonly definition: Definition;
  private adopted: Adopted | null;
  private readonly ports: Ports;
  private readonly controller = new AbortController();
  private readonly crashes = new CrashLog();
  private current: RunningContainer | null = null;
  private done: Promise<void> | null = null;
  private stopped: Promise<void> | null = null;

  state: InstanceState = 'preparing';
  restarts = 0;
  exitCode: number | null = null;
  error: string | null = null;
  output: string | null = null;

  constructor(definition: Definition, ports: Ports, adopted: Adopted | null = null) {
    this.definition = definition;
    this.ports = ports;
    this.adopted = adopted;
  }

  get container(): RunningContainer | null {
    return this.current;
  }

  status(): InstanceStatus {
    return {
      id: this.definition.id,
      state: this.state,
      restarts: this.restarts,
      startedAt: this.current?.startedAt ?? null,
      exitCode: this.exitCode,
      error: this.error,
      output: this.output,
    };
  }

  /** Begins the life of the app. Returns at once. */
  start(): void {
    if (this.done) return;
    this.done = this.life().catch((error: unknown) => {
      // The life loop handles its own failures; this is a bug, and it must not stay unseen.
      this.ports.log(`instance ${this.definition.id}: ${describeError(error)}`);
    });
  }

  /** Cancels whatever step it is in, then removes everything. Safe to call more than once. */
  stop(): Promise<void> {
    if (this.stopped) return this.stopped;
    this.state = 'stopping';
    this.controller.abort();
    this.stopped = (async () => {
      // The route goes out first, without waiting for the step it interrupted to unwind.
      await this.ports.routeOut(this.definition).catch(() => undefined);
      await this.done;
      await this.teardown();
    })();
    return this.stopped;
  }

  /** Leaves the app running (the runner is stopping): nothing is removed. */
  detach(): Promise<void> {
    this.controller.abort();
    return this.done ?? Promise.resolve();
  }

  private async teardown(): Promise<void> {
    // Whatever step the stop found it in: its route out first, then SIGTERM, 30 seconds, SIGKILL,
    // then the container and its folder. Docker or Caddy not answering delays it, never skips it.
    const forever = new AbortController().signal;
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.ports.routeOut(this.definition);
        await this.ports.cleanup(this.definition);
        this.current = null;
        return;
      } catch (error) {
        this.ports.log(`instance ${this.definition.id}: stopping failed: ${describeError(error)}`);
        await this.ports.sleep(backoffMs(attempt), forever);
      }
    }
  }

  private async life(): Promise<void> {
    const { signal } = this.controller;
    const definition = this.definition;
    let failures = 0;
    while (!signal.aborted) {
      let container: RunningContainer | null = null;
      try {
        const adopted = this.adopted;
        this.adopted = null;
        if (adopted) {
          container = adopted.container;
          this.current = container;
          // Untouched: no new check while its route is loaded and right; any other goes on from
          // the health check.
          if (!adopted.routed) {
            this.setState('starting');
            await this.bringUp(container, signal);
          }
        } else {
          this.setState('preparing');
          await this.ports.prepare(definition, signal);
          this.setState('starting');
          container = await this.ports.startContainer(definition, signal);
          this.current = container;
          await this.bringUp(container, signal);
        }
        if (signal.aborted) break;
        this.error = null;
        this.output = null;
        this.setState('running');
        // Only a note: failing to write it never costs the app its container.
        try {
          await this.ports.markRan(definition);
        } catch (error) {
          this.ports.log(`instance ${definition.id}: not noted as run: ${describeError(error)}`);
        }
        const runningSince = this.ports.now();
        const exit = await this.ports.waitExit(container, signal);
        if (!exit || signal.aborted) break;
        if (this.ports.now() - runningSince >= TIMING.backoffResetMs) failures = 0;
        throw new ContainerEnded(exit);
      } catch (error) {
        if (signal.aborted) break;
        failures = await this.afterFailure(error, container, failures, signal);
        if (this.state === 'failed') {
          // Until its definition changes or the runner restarts: nothing more to do but wait.
          if (!signal.aborted)
            await new Promise<void>((resolve) =>
              signal.addEventListener('abort', () => resolve(), { once: true }),
            );
          break;
        }
      }
    }
  }

  /**
   * The check, the wait for a flapping app and the route. A container that is alive is never
   * deleted because Caddy, Docker or the disk did not answer: only its end or the app's fault
   * (both thrown to the caller) end it. Anything else is tried again from the check.
   */
  private async bringUp(container: RunningContainer, signal: AbortSignal): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.ports.health(this.definition, container, signal);
        await this.holdIfFlapping(container, signal);
        await this.ports.routeIn(this.definition, container, signal);
        return;
      } catch (error) {
        if (signal.aborted || error instanceof ContainerEnded || error instanceof AppFault)
          throw error;
        this.error = describeError(error);
        this.output = null;
        this.setState('starting');
        const wait = backoffMs(attempt);
        this.ports.log(
          `instance ${this.definition.id}: the container is kept, again in ${Math.round(wait / 1000)} s`,
        );
        await this.ports.sleep(wait, signal);
      }
    }
  }

  /** Three crashes in ten minutes: the route waits for a whole minute running. */
  private async holdIfFlapping(container: RunningContainer, signal: AbortSignal): Promise<void> {
    if (!this.crashes.flapping(this.ports.now())) return;
    const waited = this.ports.now() - container.startedAt;
    const exit = await this.ports.waitExit(
      container,
      signal,
      Math.max(0, TIMING.flapRunningMs - waited),
    );
    signal.throwIfAborted();
    if (exit) throw new ContainerEnded(exit);
  }

  /** Returns the number of failures in a row after this one. */
  private async afterFailure(
    error: unknown,
    container: RunningContainer | null,
    failures: number,
    signal: AbortSignal,
  ): Promise<number> {
    const definition = this.definition;
    const ended = error instanceof ContainerEnded;
    const fault = error instanceof AppFault;
    if (ended) {
      this.exitCode = error.exit.exitCode;
      this.output = container ? await this.safeOutput(container) : null;
      this.error = error.message;
      this.crashes.record(this.ports.now());
      this.restarts += 1;
      this.setState('crashed');
    } else if (fault && !this.ports.ranBefore(definition)) {
      // Only what the app or its artifact causes, and only for a definition that never ran.
      this.error = error.message;
      this.output = container ? await this.safeOutput(container) : null;
      await this.settle(container);
      this.setState('failed');
      return failures;
    } else if (fault) {
      // It has been running once: a crash, tried again.
      this.error = error.message;
      this.output = container ? await this.safeOutput(container) : null;
      this.crashes.record(this.ports.now());
      this.restarts += 1;
      this.setState('crashed');
    } else {
      // The network, a 401, 404, 429 or 5xx, Docker, Caddy, a full disk: preparing, with the reason.
      this.error = describeError(error);
      this.output = null;
      this.setState('preparing');
    }
    // The route out and confirmed, and the container gone, before anything else starts: Docker
    // would give its address to the next one.
    await this.settle(container);
    if (signal.aborted) return failures;
    const wait = backoffMs(failures);
    this.ports.log(
      `instance ${definition.id}: ${this.state}, again in ${Math.round(wait / 1000)} s${this.error ? ` (${cleanLine(this.error, 300)})` : ''}`,
    );
    await this.ports.sleep(wait, signal).catch(() => undefined);
    return failures + 1;
  }

  private async settle(container: RunningContainer | null): Promise<void> {
    // Each on its own: a Caddy that does not answer must not keep a dead container (the next
    // start waits until Caddy confirms that no route points at a freed address).
    try {
      await this.ports.routeOut(this.definition);
    } catch (error) {
      this.ports.log(`instance ${this.definition.id}: route out failed: ${describeError(error)}`);
    }
    try {
      await this.ports.removeContainer(this.definition, container);
      this.current = null;
    } catch (error) {
      this.ports.log(`instance ${this.definition.id}: removal failed: ${describeError(error)}`);
    }
  }

  private async safeOutput(container: RunningContainer): Promise<string | null> {
    try {
      return await this.ports.readOutput(container);
    } catch {
      return null;
    }
  }

  private setState(state: InstanceState): void {
    if (this.stopped) return;
    if (state !== this.state)
      this.ports.log(
        `instance ${this.definition.id}: ${state}${this.error ? ` (${this.error})` : ''}`,
      );
    this.state = state;
  }
}
