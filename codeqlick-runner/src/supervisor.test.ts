import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import type { Api } from './api.ts';
import { buildConfig, type CaddyAdmin, loadedRoutes, type Route } from './caddy.ts';
import { LABEL_FIELDS, LABEL_HASH, LABEL_ID, LABEL_OURS } from './container.ts';
import type { ContainerInfo, Docker } from './docker.ts';
import { coveredFields, hashDefinition } from './hash.ts';
import type { Definition } from './list.ts';
import type { Settings } from './settings.ts';
import type { Store } from './state.ts';
import { Supervisor } from './supervisor.ts';
import { definition, ID_A, ID_B } from './testing/fixtures.ts';
import { file, gz, tar } from './testing/tar-writer.ts';
import { Work } from './work.ts';

const ID_C = '3c3c3c3c-3333-4333-8333-33333333cccc';
const archives = new Map<string, Buffer>();
let root = '';

function artifactOf(text: string) {
  const data = gz(tar([file('server.js', text)]));
  const sha256 = createHash('sha256').update(data).digest('hex');
  archives.set(sha256, data);
  return { sha256, bytes: data.length };
}

function labelled(def: Definition, ip: string, over: Partial<ContainerInfo> = {}): ContainerInfo {
  return {
    Id: `c-${def.id.slice(0, 4)}`,
    Name: `/cq-app-${def.id}`,
    Created: '2026-12-31T00:00:00Z',
    Config: {
      Image: 'node',
      Labels: {
        [LABEL_OURS]: '1',
        [LABEL_ID]: def.id,
        [LABEL_HASH]: hashDefinition(def),
        [LABEL_FIELDS]: coveredFields(def).join(','),
      },
    },
    State: { Running: true, StartedAt: '2026-12-31T00:00:00Z', ExitCode: 0 } as never,
    HostConfig: { Memory: def.memoryMb * 1024 * 1024 } as never,
    NetworkSettings: { Networks: { bridge: { IPAddress: ip } } },
    ...over,
  };
}

class FakeDocker {
  containers = new Map<string, ContainerInfo>();
  events: string[] = [];
  failInspectOf = new Set<string>();
  failRemove = new Set<string>();
  async list() {
    return [...this.containers.values()].map((c) => ({ Id: c.Id }));
  }
  async inspect(id: string) {
    if (this.failInspectOf.has(id)) throw new Error('Docker did not answer');
    return this.containers.get(id) ?? null;
  }
  stopGate: Promise<void> | null = null;
  async stop(id: string, seconds: number) {
    this.events.push(`stop ${id} ${seconds}`);
    await this.stopGate;
  }
  async remove(id: string) {
    if (this.failRemove.has(id)) throw new Error('cannot remove');
    this.events.push(`remove ${id}`);
    this.containers.delete(id);
  }
  ips: string[] = [];
  onStart: (id: string) => void | Promise<void> = () => undefined;
  private created = 0;
  async imageExists() {
    return true;
  }
  async create(_name: string, _spec: unknown) {
    this.created += 1;
    const id = `new-${this.created}`;
    this.containers.set(id, {
      Id: id,
      Name: id,
      Created: '',
      Config: { Image: 'node', Labels: {} },
      State: { Running: true, StartedAt: '2026-12-31T00:00:00Z', ExitCode: 0 } as never,
      HostConfig: { Memory: 256 * 1024 * 1024 } as never,
      NetworkSettings: { Networks: { bridge: { IPAddress: '' } } },
    });
    return id;
  }
  async start(id: string) {
    const info = this.containers.get(id) as ContainerInfo;
    info.NetworkSettings = {
      Networks: { bridge: { IPAddress: this.ips.shift() ?? '172.17.0.200' } },
    };
    await this.onStart(id);
  }
  async info() {
    return { Runtimes: { runsc: {} } };
  }
  async ping() {}
  async memoryBytes() {
    return 1;
  }
}

class FakeCaddy {
  loads = 0;
  config: unknown;
  private readonly log: string[];
  private readonly options: Parameters<typeof buildConfig>[1];
  constructor(log: string[], settings: Parameters<typeof buildConfig>[1]) {
    this.log = log;
    this.options = settings;
    this.config = buildConfig([], settings);
  }
  get routes(): Route[] {
    return loadedRoutes(this.config).map((route) => ({
      host: route.host,
      ip: route.dial.slice(0, route.dial.lastIndexOf(':')),
    }));
  }
  set routes(routes: Route[]) {
    this.config = buildConfig(routes, this.options);
  }
  async loaded() {
    return structuredClone(this.config);
  }
  async load(config: unknown) {
    this.loads += 1;
    this.config = structuredClone(config);
    this.log.push('caddy load');
  }
}

const options = {
  address: '10.99.0.2',
  port: 8080,
  trustedProxy: '10.99.0.1',
  admin: 'http://127.0.0.1:2019',
};

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'cq-supervisor-'));
});
const made: Supervisor[] = [];
after(async () => {
  // Whatever a test left running (or hanging on a Caddy that never answers) is stopped.
  await Promise.all(
    made.map((supervisor) =>
      Promise.race([supervisor.detach(), new Promise((resolve) => setTimeout(resolve, 1000))]),
    ),
  );
  await rm(root, { recursive: true, force: true });
});

async function setup(over: Partial<Settings> = {}, keepOnlyFails = false) {
  const workDir = await mkdtemp(join(root, 'w-'));
  const docker = new FakeDocker();
  const caddy = new FakeCaddy(docker.events, options);
  const store = {
    hasRun: () => false,
    markRan: async () => undefined,
    keepOnly: async () => {
      if (keepOnlyFails) throw new Error('no space left on device');
    },
  } as unknown as Store;
  const api = {
    download: async (
      _id: string,
      announced: { sha256: string },
      open: () => Promise<{ write(c: Uint8Array): Promise<void> }>,
    ) => (await open()).write(archives.get(announced.sha256) as Buffer),
  } as unknown as Api;
  const settings = {
    workDir,
    caddyAddress: options.address,
    caddyPort: options.port,
    trustedProxy: options.trustedProxy,
    caddyAdmin: options.admin,
    slice: 'codeqlick-apps.slice',
    cgroupRoot: join(workDir, 'cgroup'),
    runtime: 'runsc',
    testOnly: [],
    skipSliceCheck: false,
    period: { syncMs: 5000 },
    ...over,
  } as Settings;
  const work = new Work(settings, api);
  await work.init();
  const supervisor = new Supervisor(
    settings,
    docker as unknown as Docker,
    caddy as unknown as CaddyAdmin,
    store,
    work,
  );
  made.push(supervisor);
  return { supervisor, docker, caddy, work, settings };
}

const app = (id: string, host: string, text: string): Definition =>
  definition({ id, host, artifact: artifactOf(text) });

describe('the slice check', () => {
  it('reads the slice where systemd puts it: nested by dash', async () => {
    const { supervisor, settings } = await setup();
    const folder = join(settings.cgroupRoot, 'codeqlick.slice', 'codeqlick-apps.slice');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'memory.max'), '4294967296\n');
    await writeFile(join(folder, 'memory.swap.max'), '0\n');
    await supervisor.checkSlice();
    await writeFile(join(folder, 'memory.swap.max'), 'max\n');
    await assert.rejects(supervisor.checkSlice(), /memory.swap.max max/);
  });
});

describe('adoption of what runs when the runner starts', () => {
  it('leaves no instance when Docker fails halfway, and has one per app after the retry', async () => {
    const { supervisor, docker, caddy, work } = await setup();
    const a = app(ID_A, 'a.example.com', 'a');
    const b = app(ID_B, 'b.example.com', 'b');
    await work.prepare(a, new AbortController().signal);
    await work.prepare(b, new AbortController().signal);
    docker.containers.set('c-1a1a', labelled(a, '172.17.0.2'));
    docker.containers.set('c-2b2b', labelled(b, '172.17.0.3'));
    caddy.routes = [
      { host: a.host, ip: '172.17.0.2' },
      { host: b.host, ip: '172.17.0.3' },
    ];
    // Docker answers for the first container and not for the second: eleven tries.
    docker.failInspectOf.add('c-2b2b');
    await supervisor.hold([a, b]);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await supervisor.retry();
      assert.equal(supervisor.instances.size, 0, `try ${attempt}`);
    }
    docker.failInspectOf.clear();
    await supervisor.retry();
    assert.equal(supervisor.instances.size, 2);
    await supervisor.detach();
  });

  it('a failing note-keeper or sweep never undoes the adoption', async () => {
    const { supervisor, docker, caddy, work } = await setup({}, true);
    const a = app(ID_A, 'a.example.com', 'a');
    await work.prepare(a, new AbortController().signal);
    docker.containers.set('c-1a1a', labelled(a, '172.17.0.2'));
    caddy.routes = [{ host: a.host, ip: '172.17.0.2' }];
    await supervisor.hold([a]);
    assert.equal(supervisor.instances.size, 1);
    await supervisor.detach();
  });

  it('takes the route out of Caddy before it stops a dropped container, with SIGTERM and 30 seconds', async () => {
    const { supervisor, docker, caddy } = await setup();
    const gone = app(ID_C, 'gone.example.com', 'gone');
    docker.containers.set('c-3c3c', labelled(gone, '172.17.0.9'));
    caddy.routes = [{ host: gone.host, ip: '172.17.0.9' }];
    await supervisor.hold([]);
    // The reaping runs on its own after the route is out.
    for (let i = 0; i < 100 && !docker.events.some((e) => e.startsWith('remove')); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(docker.events, ['caddy load', 'stop c-3c3c 30', 'remove c-3c3c']);
    assert.deepEqual(caddy.routes, []);
  });

  it('a container that cannot be removed is tried again on its own, without touching the others', async () => {
    const { supervisor, docker, caddy, work } = await setup({ skipSliceCheck: true });
    const a = app(ID_A, 'a.example.com', 'a');
    const stuck = app(ID_C, 'stuck.example.com', 'stuck');
    await work.prepare(a, new AbortController().signal);
    docker.containers.set('c-1a1a', labelled(a, '172.17.0.2'));
    docker.containers.set('c-3c3c', labelled(stuck, '172.17.0.9'));
    docker.failRemove.add('c-3c3c');
    caddy.routes = [{ host: a.host, ip: '172.17.0.2' }];
    await supervisor.hold([a]);
    assert.equal(supervisor.instances.size, 1);
    assert.ok(docker.containers.has('c-3c3c'));
    // The first try has failed and ended before the next sync comes.
    for (let i = 0; i < 100 && !docker.events.includes('stop c-3c3c 30'); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Nobody is told by the API, but the machine says so.
    assert.match(
      (await supervisor.machineError(1000)) ?? '',
      /1 container\(s\).*cannot be removed/,
    );
    docker.failRemove.clear();
    // No answer from the API: only the tick's own retry runs, and it is enough.
    await supervisor.retry();
    for (let i = 0; i < 100 && docker.containers.has('c-3c3c'); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(!docker.containers.has('c-3c3c'), docker.events.join());
    assert.equal(await supervisor.machineError(1000), null);
    assert.equal(supervisor.instances.size, 1);
    await supervisor.detach();
  });

  it('never deletes the instances folder for a container with our label and no id', async () => {
    const { supervisor, docker, caddy, work, settings } = await setup();
    const a = app(ID_A, 'a.example.com', 'a');
    await work.prepare(a, new AbortController().signal);
    const nameless = labelled(a, '172.17.0.7', { Id: 'c-nameless' });
    (nameless.Config.Labels as Record<string, string>)[LABEL_ID] = '';
    docker.containers.set('c-nameless', nameless);
    caddy.routes = [];
    await supervisor.hold([a]);
    for (let i = 0; i < 100 && docker.containers.has('c-nameless'); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok((await readdir(join(settings.workDir, 'instances'))).includes(ID_A));
    await supervisor.detach();
  });

  it('does not adopt a container whose folder holds another artifact than the list says', async () => {
    const { supervisor, docker, caddy, work } = await setup();
    const old = app(ID_A, 'a.example.com', 'old');
    await work.prepare(old, new AbortController().signal);
    // The list changed the artifact while the runner was down, with the same app and the same
    // definition otherwise: the container's hash would not match either, so make it match.
    const current = { ...old, artifact: artifactOf('new') };
    docker.containers.set('c-1a1a', labelled(current, '172.17.0.2'));
    caddy.routes = [{ host: old.host, ip: '172.17.0.2' }];
    await supervisor.hold([current]);
    assert.ok(
      ![...supervisor.instances.values()].some((i) => i.container?.containerId === 'c-1a1a'),
    );
    await supervisor.detach();
  });
});

describe('the sync does not load Caddy when nothing changed', () => {
  it('holds the same list many times without a single load', async () => {
    const { supervisor, docker, caddy, work } = await setup();
    const a = app(ID_A, 'a.example.com', 'a');
    await work.prepare(a, new AbortController().signal);
    docker.containers.set('c-1a1a', labelled(a, '172.17.0.2'));
    caddy.routes = [{ host: a.host, ip: '172.17.0.2' }];
    await supervisor.hold([a]);
    const loads = caddy.loads;
    for (let i = 0; i < 5; i += 1) await supervisor.hold([a]);
    assert.equal(caddy.loads, loads);
    await supervisor.detach();
  });
});

describe('a container that is being stopped', () => {
  it('keeps the app of the same id waiting until it is gone, and its folder until then', async () => {
    const { supervisor, docker, work, settings } = await setup({ skipSliceCheck: true });
    const old = app(ID_A, 'a.example.com', 'old');
    const gone = app(ID_C, 'gone.example.com', 'gone');
    await work.prepare(old, new AbortController().signal);
    await work.prepare(gone, new AbortController().signal);
    docker.containers.set('c-1a1a', labelled(old, '172.17.0.2'));
    docker.containers.set('c-3c3c', labelled(gone, '172.17.0.3'));
    let open: () => void = () => undefined;
    docker.stopGate = new Promise<void>((resolve) => (open = resolve));
    // The list has the same app with another artifact, and no longer has the other one.
    const next: Definition = { ...old, artifact: artifactOf('new') };
    await supervisor.hold([next]);
    await new Promise((resolve) => setTimeout(resolve, 3500));
    assert.equal(supervisor.instances.size, 0, 'a new container would delete the one that stops');
    assert.ok((await readdir(join(settings.workDir, 'instances'))).includes(ID_C));
    open();
    for (let i = 0; i < 100 && supervisor.instances.size === 0; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(supervisor.instances.size, 1);
    assert.ok(docker.events.indexOf('stop c-1a1a 30') < docker.events.indexOf('remove c-1a1a'));
    for (
      let i = 0;
      i < 100 && (await readdir(join(settings.workDir, 'instances'))).includes(ID_C);
      i += 1
    )
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(!(await readdir(join(settings.workDir, 'instances'))).includes(ID_C));
    await supervisor.detach();
  });
});

describe('the folder of a container that was stopped', () => {
  it('counts the container as gone only once its folder is gone too', async () => {
    const { supervisor, docker, work, settings } = await setup({ skipSliceCheck: true });
    const gone = app(ID_C, 'gone.example.com', 'gone');
    await work.prepare(gone, new AbortController().signal);
    docker.containers.set('c-3c3c', labelled(gone, '172.17.0.9'));
    const real = work.remove.bind(work);
    let failures = 1;
    work.remove = async (id: string) => {
      if (failures-- > 0) throw new Error('the folder cannot be deleted');
      await real(id);
    };
    await supervisor.hold([]);
    for (let i = 0; i < 100 && !docker.events.includes('remove c-3c3c'); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The container is gone but its folder is not: it is still on the list of what must go.
    assert.match((await supervisor.machineError(1000)) ?? '', /cannot be removed/);
    assert.ok((await readdir(join(settings.workDir, 'instances'))).includes(ID_C));
    await supervisor.retry();
    for (let i = 0; i < 100 && (await supervisor.machineError(1000)) !== null; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(await supervisor.machineError(1000), null);
    assert.ok(!(await readdir(join(settings.workDir, 'instances'))).includes(ID_C));
  });
});

describe('watching a container', () => {
  it('a container restarted at another address is an ended one, not the one that was routed', async () => {
    const { supervisor, docker } = await setup();
    const a = app(ID_A, 'a.example.com', 'a');
    const info = labelled(a, '172.17.0.2');
    docker.containers.set('c-1a1a', info);
    const container = {
      containerId: 'c-1a1a',
      ip: '172.17.0.2',
      startedAt: Date.parse('2026-12-31T00:00:00Z'),
    };
    const signal = new AbortController().signal;
    assert.equal(await supervisor.waitExit(container, signal, 1), null);
    info.NetworkSettings = { Networks: { bridge: { IPAddress: '172.17.0.8' } } };
    assert.deepEqual(await supervisor.waitExit(container, signal), { exitCode: null });
    info.NetworkSettings = { Networks: { bridge: { IPAddress: '172.17.0.2' } } };
    (info.State as { StartedAt: string }).StartedAt = '2026-12-31T00:09:00Z';
    assert.deepEqual(await supervisor.waitExit(container, signal), { exitCode: null });
  });
});

describe('starting a container', () => {
  it('deletes a container given an address that was routed to another app a moment ago, and starts another', async () => {
    const { supervisor, docker, caddy, work } = await setup({ skipSliceCheck: true });
    const a = app(ID_A, 'a.example.com', 'a');
    await work.prepare(a, new AbortController().signal);
    await supervisor.hold([a]);
    docker.ips = ['172.17.0.2', '172.17.0.3'];
    // While the first container starts, a route to its address (another app's) is still there.
    docker.onStart = () => {
      docker.onStart = () => undefined;
      caddy.routes = [{ host: 'other.example.com', ip: '172.17.0.2' }];
      (supervisor as unknown as { routes: Map<string, unknown> }).routes.set('other.example.com', {
        id: ID_B,
        ip: '172.17.0.2',
        containerId: 'gone',
      });
    };
    const started = await supervisor.startContainer(a, new AbortController().signal);
    assert.equal(started.ip, '172.17.0.3');
    assert.ok(docker.events.includes('remove new-1'), docker.events.join());
    assert.ok(!docker.containers.has('new-1'));
    await supervisor.detach();
  });

  it('rejects an address a route went out of during a start that took longer than the quarantine', async () => {
    const { supervisor, docker, caddy, work } = await setup({ skipSliceCheck: true });
    const a = app(ID_A, 'a.example.com', 'a');
    await work.prepare(a, new AbortController().signal);
    await supervisor.hold([a]);
    docker.ips = ['172.17.0.2', '172.17.0.3'];
    const real = Date.now.bind(Date);
    let skew = 0;
    mock.method(Date, 'now', () => real() + skew);
    try {
      docker.onStart = async () => {
        docker.onStart = () => undefined;
        // A route to that address goes out while the container is starting...
        caddy.routes = [{ host: 'other.example.com', ip: '172.17.0.2' }];
        await supervisor.router.apply(true);
        // ...and the start then takes four and a half seconds.
        skew = 4500;
      };
      const started = await supervisor.startContainer(a, new AbortController().signal);
      assert.equal(started.ip, '172.17.0.3');
      assert.ok(docker.events.includes('remove new-1'), docker.events.join());
    } finally {
      mock.restoreAll();
    }
    await supervisor.detach();
  });

  it('deletes the new container before it takes the other route out of a Caddy that hangs', async () => {
    const { supervisor, docker, caddy, work } = await setup({ skipSliceCheck: true });
    const a = app(ID_A, 'a.example.com', 'a');
    await work.prepare(a, new AbortController().signal);
    await supervisor.hold([a]);
    docker.ips = ['172.17.0.2', '172.17.0.3'];
    docker.onStart = () => {
      docker.onStart = () => undefined;
      caddy.routes = [{ host: 'other.example.com', ip: '172.17.0.2' }];
      (supervisor as unknown as { routes: Map<string, unknown> }).routes.set('other.example.com', {
        id: ID_B,
        ip: '172.17.0.2',
        containerId: 'gone',
      });
      // From here Caddy's admin API does not answer.
      caddy.load = () => new Promise(() => undefined);
    };
    const racing = supervisor.startContainer(a, new AbortController().signal);
    racing.catch(() => undefined);
    for (let i = 0; i < 60 && !docker.events.includes('remove new-1'); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(docker.events.includes('remove new-1'), 'the container was still live');
  });
});
