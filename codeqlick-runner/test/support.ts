import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  request,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { dir, file, gz, tar } from '../src/testing/tar-writer.ts';

/**
 * Support for the integration tests: a stand-in API, a real Caddy, the runner as a process and
 * real Docker. They need Docker with the runtime of `CQ_IT_RUNTIME` (default `runsc`), the node
 * image pulled, and Caddy at `CQ_IT_CADDY`. Without `CQ_IT=1` they skip, so `npm test` stays unit.
 */

export const enabled = process.env.CQ_IT === '1';
export const RUNTIME = process.env.CQ_IT_RUNTIME ?? 'runsc';
export const SLICE = process.env.CQ_IT_SLICE ?? 'codeqlick-apps.slice';
export const CADDY = process.env.CQ_IT_CADDY ?? 'caddy';
/** Without the real slice (a machine that is not the CI's): the runner's test-only switches. */
export const NO_SLICE = process.env.CQ_IT_NO_SLICE === '1';

const exec = promisify(execFile);
export const root = join(import.meta.dirname, '..');
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function eventually<T>(
  what: string,
  check: () => Promise<T | false | null | undefined> | T | false | null | undefined,
  { timeout = 60_000, interval = 250 } = {},
): Promise<T> {
  const until = Date.now() + timeout;
  let last: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > until)
      throw new Error(
        `timed out after ${timeout} ms waiting for ${what}${last ? `: ${String(last)}` : ''}`,
      );
    await sleep(interval);
  }
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

// --- Artifacts ------------------------------------------------------------------------------

export interface Artifact {
  gz: Buffer;
  sha256: string;
  bytes: number;
}

export function pack(parts: Buffer[]): Artifact {
  const bytes = gz(tar(parts));
  return {
    gz: bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
  };
}

let appSource: Buffer[] | null = null;
/** The test app (test/app) as an artifact; `extra` adds files. */
export async function appArtifact(extra: Buffer[] = []): Promise<Artifact> {
  appSource ??= [
    file('server.js', await readFile(join(root, 'test/app/server.js'))),
    file('sidecar.js', await readFile(join(root, 'test/app/sidecar.js'))),
  ];
  return pack([...appSource, ...extra]);
}

/** Many small files, so that unpacking takes long enough to kill the runner in the middle. */
export async function bigArtifact(files = 30_000): Promise<Artifact> {
  const parts: Buffer[] = [dir('data')];
  for (let i = 0; i < files; i += 1) parts.push(file(`data/f${i}.txt`, `file ${i}\n`));
  return appArtifact(parts);
}

export interface AppSpec {
  id: string;
  host: string;
  artifact: Artifact;
  env?: Record<string, string>;
  startCommand?: string;
  memoryMb?: number;
  cpus?: number;
  pids?: number;
  healthPath?: string;
  nodeVersion?: number;
}

export function app(name: string, artifact: Artifact, over: Partial<AppSpec> = {}): AppSpec {
  return {
    id: randomUUID(),
    host: `${name}.apps.test`,
    artifact,
    ...over,
    env: { APP_NAME: name, ...over.env },
  };
}

export function rawInstance(spec: AppSpec): Record<string, unknown> {
  return {
    id: spec.id,
    host: spec.host,
    nodeVersion: String(spec.nodeVersion ?? 24),
    startCommand: spec.startCommand ?? 'node server.js',
    healthPath: spec.healthPath ?? '/health',
    memoryMb: spec.memoryMb ?? 256,
    cpus: spec.cpus ?? 1,
    pids: spec.pids ?? 512,
    env: spec.env ?? {},
    artifact: { sha256: spec.artifact.sha256, bytes: spec.artifact.bytes },
  };
}

// --- The stand-in API -----------------------------------------------------------------------

export interface SeenReport {
  version: string;
  error: string | null;
  memoryFreeMb: number;
  diskFreeMb: number;
  instances: Array<{
    id: string;
    state: string;
    restarts: number;
    startedAt: string | null;
    memoryBytes: number | null;
    exitCode: number | null;
    error: string | null;
    output: string | null;
  }>;
}

export class StandInApi {
  list: AppSpec[] = [];
  /** Replaces the whole answer (an invalid one, say). */
  rawAnswer: unknown = undefined;
  mode: 'ok' | 'unauthorized' | 'broken' = 'ok';
  reports: SeenReport[] = [];
  syncCalls = 0;
  downloads = new Map<string, number>();
  tokens = new Set<string>();
  /** Cut the artifact connection halfway for the first `n` downloads. */
  cutDownloads = 0;
  private server: Server | null = null;
  port = 0;

  get url(): string {
    return `http://127.0.0.1:${this.port}/v1`;
  }

  async listen(port = 0): Promise<void> {
    this.server = createServer((req, res) => this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject);
      this.server?.listen(port, '127.0.0.1', resolve);
    });
    this.port = (this.server.address() as { port: number }).port;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }

  /** The API is away and comes back at the same address. */
  async restart(down = 0): Promise<void> {
    const port = this.port;
    await this.close();
    await sleep(down);
    await this.listen(port);
  }

  last(id: string): SeenReport['instances'][number] | undefined {
    return this.reports.at(-1)?.instances.find((instance) => instance.id === id);
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const auth = req.headers.authorization ?? '';
      this.tokens.add(auth);
      if (this.mode === 'unauthorized') return void res.writeHead(401).end('{}');
      if (this.mode === 'broken') return void res.writeHead(500).end('{}');
      if (req.method === 'POST' && req.url === '/v1/cloud/runner/sync') {
        this.syncCalls += 1;
        this.reports.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as SeenReport);
        if (this.reports.length > 400) this.reports.shift();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(this.rawAnswer ?? { instances: this.list.map(rawInstance) }));
        return;
      }
      const match = /^\/v1\/cloud\/runner\/instances\/([0-9a-f-]+)\/artifact$/.exec(req.url ?? '');
      const spec = this.list.find((item) => item.id === match?.[1]);
      if (req.method !== 'GET' || !match || !spec) return void res.writeHead(404).end('{}');
      this.downloads.set(spec.id, (this.downloads.get(spec.id) ?? 0) + 1);
      const body = spec.artifact.gz;
      res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': body.length });
      if (this.cutDownloads > 0) {
        this.cutDownloads -= 1;
        res.write(body.subarray(0, Math.floor(body.length / 2)));
        setTimeout(() => res.destroy(), 100);
        return;
      }
      res.end(body);
    });
  }
}

// --- Caddy ----------------------------------------------------------------------------------

export class RealCaddy {
  readonly port: number;
  readonly adminPort: number;
  private process: ChildProcess | null = null;
  private readonly dir: string;
  output = '';

  constructor(dirPath: string, port: number, adminPort: number) {
    this.dir = dirPath;
    this.port = port;
    this.adminPort = adminPort;
  }

  /** The configuration Caddy starts from, as the playbook writes it. */
  private caddyfile(): string {
    return [
      '{',
      '\tauto_https off',
      `\tadmin 127.0.0.1:${this.adminPort}`,
      '\tservers {',
      '\t\ttrusted_proxies static 127.0.0.1/32',
      '\t}',
      '}',
      `http://127.0.0.1:${this.port} {`,
      '\tbind 127.0.0.1',
      '\trespond /__cq_runner "ok" 200',
      '\trespond "No app is running here." 404',
      '}',
      '',
    ].join('\n');
  }

  async start(): Promise<void> {
    const config = join(this.dir, 'Caddyfile');
    await writeFile(config, this.caddyfile());
    this.process = spawn(CADDY, ['run', '--config', config, '--adapter', 'caddyfile'], {
      env: {
        ...process.env,
        XDG_DATA_HOME: join(this.dir, 'data'),
        XDG_CONFIG_HOME: join(this.dir, 'config'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.process.stdout?.on('data', (chunk: Buffer) => (this.output += chunk.toString()));
    this.process.stderr?.on('data', (chunk: Buffer) => (this.output += chunk.toString()));
    await eventually(
      'Caddy',
      async () => (await this.get('x.example', '/__cq_runner')).status === 200,
      {
        timeout: 15_000,
      },
    ).catch((error) => {
      throw new Error(`${String(error)}\n${this.output}`);
    });
  }

  async kill(): Promise<void> {
    const child = this.process;
    this.process = null;
    if (!child) return;
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      child.kill('SIGKILL');
    });
  }

  /** A request as the host's nginx would send it: to Caddy's address, with the app's Host. */
  get(
    host: string,
    path = '/',
    timeoutMs = 3000,
    /** Says it would keep the connection, as browsers do: Caddy then keeps its own to the app. */
    keepAlive = false,
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: this.port,
          path,
          headers: keepAlive ? { Host: host, Connection: 'keep-alive' } : { Host: host },
          agent: false,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            if (keepAlive) req.destroy();
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end();
    });
  }

  async config(): Promise<unknown> {
    const reply = await fetch(`http://127.0.0.1:${this.adminPort}/config/`);
    return reply.json();
  }
}

// --- The runner -----------------------------------------------------------------------------

export class RunnerProcess {
  output = '';
  private child: ChildProcess | null = null;
  private readonly env: Record<string, string>;

  constructor(env: Record<string, string>) {
    this.env = env;
  }

  start(extra: Record<string, string> = {}): void {
    this.child = spawn(process.execPath, [join(root, 'src/runner.ts')], {
      env: { PATH: process.env.PATH ?? '', ...this.env, ...extra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child.stdout?.on('data', (chunk: Buffer) => (this.output += chunk.toString()));
    this.child.stderr?.on('data', (chunk: Buffer) => (this.output += chunk.toString()));
  }

  get running(): boolean {
    return this.child !== null && this.child.exitCode === null && this.child.signalCode === null;
  }

  async stop(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): Promise<void> {
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      child.kill(signal);
    });
  }
}

// --- A whole machine for one test -----------------------------------------------------------

export interface Machine {
  dir: string;
  workDir: string;
  stateDir: string;
  api: StandInApi;
  caddy: RealCaddy;
  runner: RunnerProcess;
  stop(): Promise<void>;
}

export async function machine(
  options: { syncMs?: number | null; sliceFor?: string } = {},
): Promise<Machine> {
  const dirPath = await mkdtemp(join(tmpdir(), 'cq-it-'));
  const workDir = join(dirPath, 'work');
  const stateDir = join(dirPath, 'state');
  await mkdir(workDir, { recursive: true });
  const tokenFile = join(dirPath, 'token');
  await writeFile(tokenFile, `cqr_${'cd'.repeat(32)}\n`, { mode: 0o600 });
  const api = new StandInApi();
  await api.listen();
  const caddy = new RealCaddy(dirPath, await freePort(), await freePort());
  await mkdir(join(dirPath, 'data'), { recursive: true });
  await caddy.start();
  const env: Record<string, string> = {
    RUNNER_API_URL: api.url,
    RUNNER_TEST_ONLY_HTTP: '1',
    RUNNER_TOKEN_FILE: tokenFile,
    RUNNER_WORK_DIR: workDir,
    RUNNER_STATE_DIR: stateDir,
    RUNNER_CADDY_ADDRESS: '127.0.0.1',
    RUNNER_CADDY_PORT: String(caddy.port),
    RUNNER_TRUSTED_PROXY: '127.0.0.1',
    RUNNER_CADDY_ADMIN: `http://127.0.0.1:${caddy.adminPort}`,
    RUNNER_SLICE: SLICE,
  };
  if (options.syncMs !== null) env.RUNNER_TEST_ONLY_SYNC_MS = String(options.syncMs ?? 1000);
  if (RUNTIME !== 'runsc') env.RUNNER_TEST_ONLY_RUNTIME = RUNTIME;
  if (NO_SLICE) env.RUNNER_TEST_ONLY_NO_SLICE = '1';
  const runner = new RunnerProcess(env);
  return {
    dir: dirPath,
    workDir,
    stateDir,
    api,
    caddy,
    runner,
    async stop() {
      await runner.stop('SIGKILL');
      await removeOurContainers();
      await caddy.kill();
      await api.close();
      await rm(dirPath, { recursive: true, force: true });
    },
  };
}

// --- Docker, through its command line (the runner itself uses the API) -----------------------

export async function docker(...args: string[]): Promise<string> {
  const { stdout } = await exec('docker', args, { maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

export interface OurContainer {
  id: string;
  appId: string;
  state: string;
  name: string;
}

export async function ourContainers(): Promise<OurContainer[]> {
  const out = await docker(
    'ps',
    '-a',
    '--no-trunc',
    '--filter',
    'label=com.codeqlick.runner=1',
    '--format',
    '{{.ID}}|{{.Label "com.codeqlick.runner.id"}}|{{.State}}|{{.Names}}',
  );
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, appId, state, name] = line.split('|') as [string, string, string, string];
      return { id, appId, state, name };
    });
}

export async function removeOurContainers(): Promise<void> {
  const ids = (await ourContainers()).map((container) => container.id);
  if (ids.length) await docker('rm', '-f', ...ids).catch(() => undefined);
}

export async function inspect(id: string): Promise<{
  Id: string;
  State: { Running: boolean; StartedAt: string; ExitCode: number; OOMKilled: boolean };
  HostConfig: Record<string, unknown>;
  Config: { Labels: Record<string, string>; Env: string[] };
  NetworkSettings: { Networks: Record<string, { IPAddress: string }> };
}> {
  return JSON.parse(await docker('inspect', id))[0];
}

export async function until<T>(
  what: string,
  check: () => Promise<T | false | null | undefined> | T | false | null | undefined,
  timeout = 90_000,
): Promise<T> {
  return eventually(what, check, { timeout, interval: 300 });
}

/** The runner reports this instance in this state. */
export async function reachState(m: Machine, id: string, state: string, timeout = 90_000) {
  return until(
    `${id} to be ${state}`,
    () => {
      const found = m.api.last(id);
      return found?.state === state ? found : false;
    },
    timeout,
  );
}

export async function becomesServed(m: Machine, spec: AppSpec, body: string, timeout = 90_000) {
  let last = '';
  await until(
    `${spec.host} to serve "${body}" (last: ${last})`,
    async () => {
      const reply = await m.caddy
        .get(spec.host)
        .catch((error: unknown) => ({ status: 0, body: String(error) }));
      last = `${reply.status} ${reply.body.slice(0, 80)}`;
      return reply.status === 200 && reply.body === body;
    },
    timeout,
  ).catch((error: unknown) => {
    throw new Error(`${String(error)} [last reply: ${last}]`);
  });
}
