import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Report } from './api.ts';
import { slicePath } from './cgroup.ts';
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
import { isInstanceId, Work } from './work.ts';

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

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

/** The container's IPv4 address, or '' when Docker gave none (or gave another kind). */
function addressOf(info: ContainerInfo): string {
  const networks = info.NetworkSettings.Networks ?? {};
  const address = networks.bridge?.IPAddress || Object.values(networks)[0]?.IPAddress || '';
  return IPV4.test(address) ? address : '';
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
  /**
   * Container id to the app id on its label: what is being stopped and not gone yet. A container
   * that cannot be removed stays here and is tried again at every tick, API or no API.
   */
  private readonly undeleted = new Map<string, string>();
  private reaping = false;
  private lastKeys = '';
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
    void this.reapPending();
    // What the runner remembers of definitions no longer in the list goes with the list.
    const keys = list.map((d) => `${d.id}:${hashDefinition(d)}`).sort();
    if (keys.join() !== this.lastKeys) {
      this.lastKeys = keys.join();
      await this.store.keepOnly(new Set(keys)).catch((error: unknown) => {
        this.log(`the run notes could not be pruned: ${describeError(error)}`);
      });
    }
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
    const leaving = new Set(this.undeleted.values());
    for (const definition of list) {
      if (this.instances.has(definition.id) || this.stopping.has(definition.id)) continue;
      // A container of this app is still being stopped (its 30 seconds): a new one would find the
      // name taken and delete it at once. This runs again when it is gone.
      if (leaving.has(definition.id)) continue;
      const instance = new Instance(definition, this);
      this.instances.set(definition.id, instance);
      instance.start();
    }
  }

  /**
   * On the first valid list: adopt what matches, delete what is ours and no longer belongs. It
   * first reads everything it needs (any failure there leaves nothing created, and it is tried
   * again whole); then it creates the instances, which cannot fail; whatever else goes wrong
   * (the folders, the notes, Caddy, a container that will not go) is logged and never undoes it.
   */
  private async adopt(list: Definition[]): Promise<void> {
    const containers = await this.docker.list(`${LABEL_OURS}=1`);
    const infos: ContainerInfo[] = [];
    for (const summary of containers) {
      const info = await this.docker.inspect(summary.Id);
      if (info !== null) infos.push(info);
    }
    let loaded: unknown = null;
    try {
      loaded = await this.caddy.loaded();
    } catch {
      // Caddy is not answering: nothing counts as routed, and each app goes on from its check.
    }
    const routed = new Map(loadedRoutes(loaded).map((route) => [route.host, route.dial]));
    const byId = new Map(list.map((definition) => [definition.id, definition]));
    const seen = new Set<string>();
    const keep: Array<{ definition: Definition; info: ContainerInfo }> = [];
    const drop: ContainerInfo[] = [];
    for (const info of infos) {
      const labels = info.Config.Labels ?? {};
      const id = labels[LABEL_ID] ?? '';
      const definition = byId.get(id);
      const fields = (labels[LABEL_FIELDS] ?? '').split(',').filter(Boolean);
      const matches =
        definition !== undefined &&
        !seen.has(id) &&
        info.State.Running &&
        addressOf(info) !== '' &&
        (await this.work.holds(definition)) &&
        sameDefinition(definition, { hash: labels[LABEL_HASH] ?? '', fields });
      if (matches && definition !== undefined) {
        seen.add(id);
        keep.push({ definition, info });
      } else drop.push(info);
    }
    // Nothing below can fail.
    for (const { definition, info } of keep) {
      const container: RunningContainer = {
        containerId: info.Id,
        ip: addressOf(info),
        startedAt: startedAtMs(info),
      };
      const rightRoute = routed.get(definition.host) === `${container.ip}:${APP.port}`;
      if (rightRoute)
        this.routes.set(definition.host, {
          id: definition.id,
          ip: container.ip,
          containerId: info.Id,
        });
      const adoption: Adopted = { container, routed: rightRoute };
      const instance = new Instance(definition, this, adoption);
      this.instances.set(definition.id, instance);
      instance.start();
    }
    // Folders of instances that are not in the list (only now that a valid list is held).
    // Folders that stopping containers still use stay until they are gone.
    const used = new Set([
      ...byId.keys(),
      ...drop.map((info) => info.Config.Labels?.[LABEL_ID] ?? ''),
    ]);
    await this.work.sweep(used).catch((error: unknown) => {
      this.log(`the folders of removed apps could not be swept: ${describeError(error)}`);
    });
    // At the start only the routes that break the address rule go out.
    await this.router
      .ensureSound(
        (host, ip) => this.routes.get(host)?.ip === ip,
        () => this.refreshRoutes(),
      )
      .catch((error: unknown) => {
        this.log(`address rule at start: ${describeError(error)}`);
      });
    // Their routes are out and confirmed: now they are stopped (SIGTERM, 30 seconds, SIGKILL).
    for (const info of drop) this.undeleted.set(info.Id, info.Config.Labels?.[LABEL_ID] ?? '');
    void this.reapPending();
  }

  /** Stops and deletes the containers that must go; one that fails is tried again at the next sync. */
  private async reapPending(): Promise<void> {
    if (this.reaping || !this.adopted) return;
    this.reaping = true;
    try {
      // Together: each has its own 30 seconds.
      await Promise.all(
        [...this.undeleted].map(async ([id, appId]) => {
          try {
            await this.docker.stop(id, TIMING.stopGraceSeconds);
            await this.docker.remove(id);
            // Its folder was kept for it; an app that is not in the list any more loses it now.
            // The container counts as gone only after that, so a failure here is tried again.
            if (isInstanceId(appId) && !(this.wanted ?? []).some((d) => d.id === appId))
              await this.work.remove(appId);
            this.undeleted.delete(id);
          } catch (error) {
            this.log(
              `container ${id.slice(0, 12)} could not be removed yet: ${describeError(error)}`,
            );
          }
        }),
      );
    } finally {
      this.reaping = false;
    }
    // The apps that waited for a container to go can start now.
    this.converge();
  }

  /** At every sync: Caddy holds what it should. Nothing is touched before a valid list is held. */
  async reconcileRoutes(): Promise<void> {
    if (this.wanted === null || !this.adopted) return;
    await this.router.reconcile();
  }

  /** The list is held but Docker did not answer when it came: try again. */
  async retry(): Promise<void> {
    if (this.wanted && !this.adopted) await this.hold(this.wanted);
    else void this.reapPending();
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
    // Names from archives and apps can be in a message: one clean line.
    console.log(`${new Date().toISOString()} ${cleanLine(message, 2000)}`);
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
    const folder = slicePath(this.settings.cgroupRoot, this.settings.slice);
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

  /** The image is there before the start lock is taken: a slow pull holds up no other app. */
  private async ensureImage(image: string, signal: AbortSignal): Promise<void> {
    if (await this.docker.imageExists(image)) return;
    await this.docker.pull(
      image,
      AbortSignal.any([signal, AbortSignal.timeout(TIMING.pullWithinMs)]),
    );
  }

  async startContainer(definition: Definition, signal: AbortSignal): Promise<RunningContainer> {
    signal.throwIfAborted();
    await this.assertRuntime();
    await this.ensureImage(NODE_IMAGES[definition.nodeVersion] as string, signal);
    return this.starts.run(async () => {
      // A new container may be given an address a route went out of a moment ago: then it is
      // deleted and the whole rule is applied again (the wait grows past the quarantine).
      for (let attempt = 0; attempt < 5; attempt += 1) {
        signal.throwIfAborted();
        await this.assertRuntime();
        await this.checkSlice();
        await this.assertRoom(definition);
        // The address rule: no container starts while Caddy points at an address that its own
        // running container does not hold, and none until the removals have had their wait.
        await this.router.ensureSound(
          (host, ip) => this.routes.get(host)?.ip === ip,
          () => this.refreshRoutes(),
        );
        signal.throwIfAborted();
        const started = await this.createAndStart(definition, signal);
        if (started !== null) return started;
      }
      throw new Error(
        'the new containers kept being given addresses that were routed a moment ago',
      );
    }, signal);
  }

  /** null when the address it got was routed to another app a moment ago (the container is gone). */
  private async createAndStart(
    definition: Definition,
    signal: AbortSignal,
  ): Promise<RunningContainer | null> {
    const id = await this.docker.create(
      containerName(definition.id),
      containerSpec(definition, {
        runtime: this.settings.runtime,
        slice: this.settings.slice,
        appFolder: this.work.folder(definition.id),
      }),
    );
    try {
      signal.throwIfAborted();
      // Taken before the start, which may last longer than the quarantine: a route that went out
      // within it of this moment, or since, may still have requests dialling this address.
      const before = Date.now();
      await this.docker.start(id);
      const info = await this.docker.inspect(id);
      if (!info) throw new Error('the container disappeared after it started');
      const ip = addressOf(info);
      if (ip === '') throw new Error('Docker gave the container no IPv4 address');
      this.log(`container of ${definition.id} started at ${ip}`);
      const others = [...this.routes].filter(
        ([, entry]) => entry.ip === ip && entry.id !== definition.id,
      );
      if (others.length > 0 || this.router.removedSince(ip, before - TIMING.addressQuarantineMs)) {
        this.log(`the address ${ip} was routed a moment ago: the container is deleted`);
        // The new app must not be live at that address a moment longer than it takes: the
        // container goes first, the other route (with Caddy as slow as it may be) after it.
        await this.docker.remove(id);
        for (const [host] of others) this.routes.delete(host);
        if (others.length > 0) await this.router.apply(true);
        return null;
      }
      return { containerId: id, ip, startedAt: startedAtMs(info) };
    } catch (error) {
      await this.docker.remove(id).catch(() => undefined);
      throw error;
    }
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
      expected: { ip: container.ip, startedAt: container.startedAt },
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
    const entry: RouteEntry = {
      id: definition.id,
      ip: container.ip,
      containerId: container.containerId,
    };
    this.routes.set(definition.host, entry);
    try {
      await this.router.apply(false);
    } catch (error) {
      // Only its own entry: another app may hold this host by now.
      if (this.routes.get(definition.host) === entry) this.routes.delete(definition.host);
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
        // Another address or start time: not the container that was checked and routed.
        if (addressOf(info) !== container.ip || startedAtMs(info) !== container.startedAt)
          return { exitCode: null };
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
    if (this.undeleted.size > 0)
      problems.push(
        `${this.undeleted.size} container(s) of removed or changed apps cannot be removed yet`,
      );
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
