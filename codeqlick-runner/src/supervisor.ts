import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Report } from './api.ts';
import { type CaddyAdmin, loadedRoutes, type Route } from './caddy.ts';
import {
  containerName,
  containerSpec,
  LABEL_FIELDS,
  LABEL_HASH,
  LABEL_ID,
  LABEL_OURS,
} from './container.ts';
import { type ContainerInfo, Docker, DockerError } from './docker.ts';
import { coveredFields, hashDefinition, sameDefinition } from './hash.ts';
import { waitHealthy, probeHealth } from './health.ts';
import {
  type Adopted,
  type Exit,
  Instance,
  type Ports,
  type RunningContainer,
} from './instance.ts';
import type { Definition } from './list.ts';
import { APP, LIMITS, MB, NODE_IMAGES, TIMING } from './limits.ts';
import { Mutex } from './mutex.ts';
import { Router } from './router.ts';
import type { Settings } from './settings.ts';
import { Store } from './state.ts';
import { cleanLine, cleanTail, describeError } from './text.ts';
import { Work } from './work.ts';

interface RouteEntry {
  id: string;
  ip: string;
  containerId: string;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      Math.min(ms, 2 ** 31 - 1),
    );
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function addressOf(info: ContainerInfo): string {
  const networks = info.NetworkSettings.Networks ?? {};
  return networks.bridge?.IPAddress || Object.values(networks)[0]?.IPAddress || '';
}

function startedAtMs(info: ContainerInfo): number {
  const time = Date.parse(info.State.StartedAt);
  return Number.isFinite(time) ? time : Date.now();
}

/**
 * Owns the apps of this machine: the list that should exist, one `Instance` for each, the routes
 * Caddy holds for them, and the answer to "what is the state of the machine". Everything it does
 * to Docker is by label: containers without ours are never touched.
 */
export class Supervisor implements Ports {
  readonly instances = new Map<string, Instance>();
  private readonly stopping = new Map<string, Instance>();
  private readonly routes = new Map<string, RouteEntry>();
  private readonly starts = new Mutex();
  private wanted: Definition[] | null = null;
  private adopted = false;
  private runtimes: { at: number; names: Set<string> } | null = null;
  private adoptError: string | null = null;
  private sliceError: string | null = null;
  readonly router: Router;
  private readonly settings: Settings;
  readonly docker: Docker;
  readonly caddy: CaddyAdmin;
  private readonly store: Store;
  private readonly work: Work;

  constructor(settings: Settings, docker: Docker, caddy: CaddyAdmin, store: Store, work: Work) {
    this.settings = settings;
    this.docker = docker;
    this.caddy = caddy;
    this.store = store;
    this.work = work;
    this.router = new Router({
      admin: caddy,
      options: {
        address: settings.caddyAddress,
        port: settings.caddyPort,
        trustedProxy: settings.trustedProxy,
        admin: settings.caddyAdmin,
      },
      routes: () => this.currentRoutes(),
      log: (message) => this.log(message),
    });
  }

  // --- The list -----------------------------------------------------------------------------

  /** The routes Caddy should hold: every host of the list, to its container only while routed. */
  private currentRoutes(): Route[] {
    return (this.wanted ?? []).map((definition) => {
      const entry = this.routes.get(definition.host);
      return { host: definition.host, ip: entry && entry.id === definition.id ? entry.ip : null };
    });
  }

  /** A valid list, from disk or from the API: the only order there is. */
  async hold(list: Definition[]): Promise<void> {
    this.wanted = list;
    if (!this.adopted) {
      try {
        await this.adopt(list);
        this.adopted = true;
        this.adoptError = null;
      } catch (error) {
        // Docker does not answer: nothing is concluded about its containers, nothing is started.
        this.adoptError = describeError(error);
        return;
      }
    }
    this.converge();
    this.router.apply(false).catch(() => undefined);
  }

  private changed(old: Definition, next: Definition): boolean {
    return !sameDefinition(next, { hash: hashDefinition(old), fields: coveredFields(old) });
  }

  /** Stops what the list no longer holds or has changed, starts what is new. */
  private converge(): void {
    const list = this.wanted;
    if (list === null || !this.adopted) return;
    const byId = new Map(list.map((definition) => [definition.id, definition]));
    for (const [id, instance] of this.instances) {
      const next = byId.get(id);
      if (next && !this.changed(instance.definition, next)) continue;
      this.instances.delete(id);
      this.stopping.set(id, instance);
      void instance.stop().finally(() => {
        if (this.stopping.get(id) === instance) this.stopping.delete(id);
        this.converge();
      });
    }
    for (const definition of list) {
      if (this.instances.has(definition.id) || this.stopping.has(definition.id)) continue;
      const instance = new Instance(definition, this);
      this.instances.set(definition.id, instance);
      instance.start();
    }
  }

  /** On the first valid list: adopt what matches, delete what is ours and no longer belongs. */
  private async adopt(list: Definition[]): Promise<void> {
    const containers = await this.docker.list(`${LABEL_OURS}=1`);
    let loaded: unknown = null;
    try {
      loaded = await this.caddy.loaded();
    } catch {
      // Caddy is not answering: nothing counts as routed, and each app goes on from its check.
    }
    const routed = new Map(loadedRoutes(loaded).map((route) => [route.host, route.dial]));
    const byId = new Map(list.map((definition) => [definition.id, definition]));
    const seen = new Set<string>();
    for (const summary of containers) {
      const info = await this.docker.inspect(summary.Id);
      if (info === null) continue;
      const labels = info.Config.Labels ?? {};
      const id = labels[LABEL_ID] ?? '';
      const definition = byId.get(id);
      const fields = (labels[LABEL_FIELDS] ?? '').split(',').filter(Boolean);
      const keep =
        definition !== undefined &&
        !seen.has(id) &&
        info.State.Running &&
        (await this.work.exists(id)) &&
        sameDefinition(definition, { hash: labels[LABEL_HASH] ?? '', fields });
      if (!keep || definition === undefined) {
        await this.removeByName(info.Id);
        if (!definition) await this.work.remove(id).catch(() => undefined);
        continue;
      }
      seen.add(id);
      const container: RunningContainer = {
        containerId: info.Id,
        ip: addressOf(info),
        startedAt: startedAtMs(info),
      };
      const rightRoute = routed.get(definition.host) === `${container.ip}:${APP.port}`;
      if (rightRoute)
        this.routes.set(definition.host, { id, ip: container.ip, containerId: info.Id });
      const adoption: Adopted = { container, routed: rightRoute };
      const instance = new Instance(definition, this, adoption);
      this.instances.set(id, instance);
      instance.start();
    }
    // Folders of instances that are not in the list (only now that a valid list is held).
    await this.work.sweep(new Set(byId.keys())).catch(() => undefined);
    await this.store.keepOnly(new Set(list.map((d) => `${d.id}:${hashDefinition(d)}`)));
    // At the start only the routes that break the address rule go out.
    await this.router
      .ensureSound((host, ip) => this.routes.get(host)?.ip === ip)
      .catch((error: unknown) => {
        this.log(`address rule at start: ${describeError(error)}`);
      });
  }

  /** At every sync: Caddy holds what it should. Nothing is touched before a valid list is held. */
  async reconcileRoutes(): Promise<void> {
    if (this.wanted === null || !this.adopted) return;
    await this.router.reconcile();
  }

  /** The list is held but Docker did not answer when it came: try again. */
  async retry(): Promise<void> {
    if (this.wanted && !this.adopted) await this.hold(this.wanted);
  }

  /** The runner stopping leaves the apps running. */
  async detach(): Promise<void> {
    await Promise.all([...this.instances.values()].map((instance) => instance.detach()));
  }

  // --- Ports (what an Instance needs) -------------------------------------------------------

  now(): number {
    return Date.now();
  }

  sleep(ms: number, signal: AbortSignal): Promise<void> {
    return sleep(ms, signal);
  }

  log(message: string): void {
    console.log(`${new Date().toISOString()} ${message}`);
  }

  ranBefore(definition: Definition): boolean {
    return this.store.hasRun(`${definition.id}:${hashDefinition(definition)}`);
  }

  markRan(definition: Definition): Promise<void> {
    return this.store.markRan(`${definition.id}:${hashDefinition(definition)}`);
  }

  prepare(definition: Definition, signal: AbortSignal): Promise<void> {
    return this.work.prepare(definition, signal);
  }

  /** Is this runtime installed in Docker? Never falls back to another one. */
  private async assertRuntime(): Promise<void> {
    const now = Date.now();
    if (!this.runtimes || now - this.runtimes.at > 30_000) {
      const info = await this.docker.info();
      this.runtimes = { at: now, names: new Set(Object.keys(info.Runtimes ?? {})) };
    }
    if (!this.runtimes.names.has(this.settings.runtime))
      throw new Error(`Docker has no ${this.settings.runtime} runtime: no app is started`);
  }

  /** `codeqlick-apps.slice` must be what the playbook installed: its limit, and no swap. */
  async checkSlice(): Promise<void> {
    if (this.settings.skipSliceCheck) return;
    const folder = join(this.settings.cgroupRoot, this.settings.slice);
    try {
      const max = (await readFile(join(folder, 'memory.max'), 'utf8')).trim();
      const swap = (await readFile(join(folder, 'memory.swap.max'), 'utf8')).trim();
      if (max !== String(APP.sliceMemoryMaxBytes) || swap !== '0')
        throw new Error(
          `${this.settings.slice} has memory.max ${max} and memory.swap.max ${swap}, not ${APP.sliceMemoryMaxBytes} and 0`,
        );
      this.sliceError = null;
    } catch (error) {
      this.sliceError =
        error instanceof Error && error.message.startsWith(this.settings.slice)
          ? error.message
          : `${this.settings.slice} cannot be read: ${describeError(error)}`;
      throw new Error(this.sliceError);
    }
  }

  /** Eight containers, 4096 MB, those stopping included, plus the one to come. */
  private async assertRoom(definition: Definition): Promise<void> {
    const containers = await this.docker.list(`${LABEL_OURS}=1`);
    let memory = 0;
    for (const summary of containers) {
      const info = await this.docker.inspect(summary.Id);
      if (info) memory += Math.round(info.HostConfig.Memory / MB);
    }
    if (containers.length + 1 > LIMITS.instances)
      throw new Error('waiting for room: eight containers exist already');
    if (memory + definition.memoryMb > LIMITS.totalMemoryMb)
      throw new Error('waiting for room: the apps would pass 4096 MB');
  }

  /** The table of routes checked against Docker: a route whose container is gone goes out. */
  private async refreshRoutes(): Promise<void> {
    for (const [host, entry] of [...this.routes]) {
      const info = await this.docker.inspect(entry.containerId);
      if (!info || !info.State.Running || addressOf(info) !== entry.ip) {
        this.log(`route out: ${host} (its container is gone, was ${entry.ip})`);
        this.routes.delete(host);
      }
    }
  }

  startContainer(definition: Definition, signal: AbortSignal): Promise<RunningContainer> {
    return this.starts.run(async () => {
      signal.throwIfAborted();
      await this.assertRuntime();
      await this.checkSlice();
      await this.assertRoom(definition);
      const image = NODE_IMAGES[definition.nodeVersion] as string;
      if (!(await this.docker.imageExists(image))) await this.docker.pull(image, signal);
      // The address rule: no container starts while Caddy points at an address that its own
      // running container does not hold.
      await this.refreshRoutes();
      await this.router.ensureSound((host, ip) => this.routes.get(host)?.ip === ip);
      signal.throwIfAborted();
      const name = containerName(definition.id);
      const id = await this.docker.create(
        name,
        containerSpec(definition, {
          runtime: this.settings.runtime,
          slice: this.settings.slice,
          appFolder: this.work.folder(definition.id),
        }),
      );
      try {
        signal.throwIfAborted();
        await this.docker.start(id);
        const info = await this.docker.inspect(id);
        if (!info) throw new Error('the container disappeared after it started');
        const ip = addressOf(info);
        this.log(`container of ${definition.id} started at ${ip}`);
        // Docker may have given a freed address that a route still has: it goes out at once.
        for (const [host, entry] of [...this.routes]) {
          if (entry.ip === ip && entry.id !== definition.id) {
            this.routes.delete(host);
            await this.router.apply(true);
          }
        }
        return { containerId: id, ip, startedAt: startedAtMs(info) };
      } catch (error) {
        await this.docker.remove(id).catch(() => undefined);
        throw error;
      }
    });
  }

  health(definition: Definition, container: RunningContainer, signal: AbortSignal): Promise<void> {
    return waitHealthy({
      signal,
      now: () => Date.now(),
      sleep: (ms, abort) => sleep(ms, abort),
      inspect: async () => {
        const info = await this.docker.inspect(container.containerId);
        if (!info) return null;
        return {
          running: info.State.Running,
          ip: addressOf(info),
          startedAt: info.State.StartedAt,
          exitCode: info.State.ExitCode,
        };
      },
      probe: (ip) => probeHealth(ip, definition.host, definition.healthPath),
    });
  }

  async routeIn(
    definition: Definition,
    container: RunningContainer,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    this.log(`route in: ${definition.host} -> ${container.ip}`);
    this.routes.set(definition.host, {
      id: definition.id,
      ip: container.ip,
      containerId: container.containerId,
    });
    try {
      await this.router.apply(false);
    } catch (error) {
      this.routes.delete(definition.host);
      throw error;
    }
  }

  async routeOut(definition: Definition): Promise<void> {
    const entry = this.routes.get(definition.host);
    if (!entry || entry.id !== definition.id) return;
    this.log(`route out: ${definition.host} (was ${entry.ip})`);
    this.routes.delete(definition.host);
    await this.router.apply(true);
  }

  async waitExit(
    container: RunningContainer,
    signal: AbortSignal,
    withinMs?: number,
  ): Promise<Exit | null> {
    const until = withinMs === undefined ? Number.POSITIVE_INFINITY : Date.now() + withinMs;
    while (!signal.aborted && Date.now() < until) {
      try {
        const info = await this.docker.inspect(container.containerId);
        if (info === null) return { exitCode: null };
        if (!info.State.Running) return { exitCode: info.State.ExitCode };
      } catch {
        // While Docker does not answer, nothing is concluded about the container.
      }
      await sleep(Math.min(1000, Math.max(0, until - Date.now())), signal).catch(() => undefined);
    }
    return null;
  }

  async readOutput(container: RunningContainer): Promise<string> {
    return cleanTail(
      await this.docker.lastOutput(container.containerId, TIMING.logReadBytes),
      LIMITS.outputChars,
    );
  }

  async removeContainer(definition: Definition, container: RunningContainer | null): Promise<void> {
    await this.removeByName(container?.containerId ?? containerName(definition.id));
    // A container made but never returned (a stop in the middle of its creation) has the name.
    await this.removeByName(containerName(definition.id));
  }

  private async removeByName(idOrName: string): Promise<void> {
    await this.docker.remove(idOrName);
  }

  async cleanup(definition: Definition): Promise<void> {
    const name = containerName(definition.id);
    await this.docker.stop(name, TIMING.stopGraceSeconds);
    await this.docker.remove(name);
    await this.work.remove(definition.id);
  }

  // --- The report ---------------------------------------------------------------------------

  /** What is wrong with the machine itself, or null. */
  async machineError(diskFreeMb: number | null): Promise<string | null> {
    const problems: string[] = [];
    if (this.settings.testOnly.length > 0)
      problems.push(
        `TEST-ONLY SETTINGS ARE ON (${this.settings.testOnly.join(', ')}): not a safe machine`,
      );
    try {
      await this.docker.ping();
      await this.assertRuntime();
    } catch (error) {
      problems.push(describeError(error));
    }
    if (this.router.error) problems.push(this.router.error);
    else {
      try {
        await this.caddy.loaded();
      } catch (error) {
        problems.push(describeError(error));
      }
    }
    if (diskFreeMb === null) problems.push('the apps disk cannot be read');
    else if (diskFreeMb < 100) problems.push(`the apps disk has only ${diskFreeMb} MB free`);
    try {
      await this.checkSlice();
    } catch (error) {
      problems.push(describeError(error));
    }
    if (this.adoptError) problems.push(this.adoptError);
    return problems.length ? cleanLine(problems.join('; '), LIMITS.errorChars) : null;
  }

  /** The state of every instance, those of the list first, at most 16. */
  async instanceReports(): Promise<Report['instances']> {
    const all = [...this.instances.values(), ...this.stopping.values()].slice(
      0,
      LIMITS.reportedInstances,
    );
    return Promise.all(
      all.map(async (instance) => {
        const status = instance.status();
        let memoryBytes: number | null = null;
        if (status.state === 'running' && instance.container) {
          try {
            memoryBytes = await this.docker.memoryBytes(instance.container.containerId);
          } catch (error) {
            if (!(error instanceof DockerError)) throw error;
          }
        }
        const crashed = status.state === 'crashed' || status.state === 'failed';
        return {
          id: status.id,
          state: status.state,
          restarts: Math.min(status.restarts, 1_000_000),
          startedAt: status.startedAt === null ? null : new Date(status.startedAt).toISOString(),
          memoryBytes,
          exitCode:
            status.exitCode !== null && Math.abs(status.exitCode) <= 255 ? status.exitCode : null,
          error: status.error === null ? null : cleanLine(status.error, LIMITS.errorChars),
          output: crashed && status.output ? cleanTail(status.output, LIMITS.outputChars) : null,
        };
      }),
    );
  }
}
