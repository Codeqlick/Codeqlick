import { slicePath } from '../src/cgroup.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { containerName, containerSpec } from '../src/container.ts';
import { Docker } from '../src/docker.ts';
import type { Definition } from '../src/list.ts';
import { unpackTarGz } from '../src/targz.ts';
import { definition } from '../src/testing/fixtures.ts';
import { appArtifact, docker, inspect, RUNTIME, SLICE, until } from './support.ts';

/** Containers made straight through the runner's own spec, for the tests of its options. */
export const api = new Docker('/var/run/docker.sock');
export const made: string[] = [];
export const folders: string[] = [];
let artifactDir = '';

async function appFolder(): Promise<string> {
  if (!artifactDir) {
    artifactDir = await mkdtemp(join(tmpdir(), 'cq-it-app-'));
    folders.push(artifactDir);
    const { gz } = await appArtifact();
    await unpackTarGz(
      (async function* () {
        yield gz;
      })(),
      artifactDir,
    );
    // Anyone may write to it as far as the file permissions go, so that only the read-only mount
    // can refuse a write (the CI user owns it, and root in the container has no capabilities).
    await chmod(artifactDir, 0o777);
  }
  return artifactDir;
}

export interface Launched {
  id: string;
  ip: string;
  definition: Definition;
}

export async function launch(
  over: Partial<Definition> = {},
  extraSpec: (spec: Record<string, unknown>) => void = () => undefined,
): Promise<Launched> {
  const def = definition({
    id: randomUUID(),
    memoryMb: 256,
    pids: 512,
    env: [['APP_NAME', 'options']],
    ...over,
  });
  const spec = containerSpec(def, { runtime: RUNTIME, slice: SLICE, appFolder: await appFolder() });
  extraSpec(spec);
  const id = await api.create(containerName(def.id), spec);
  made.push(id);
  await api.start(id);
  const info = await inspect(id);
  const ip = info.NetworkSettings.Networks.bridge?.IPAddress ?? '';
  return { id, ip, definition: def };
}

export function get(ip: string, path: string, timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ host: ip, port: 3000, path, timeout: timeoutMs, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

export async function ready(launched: Launched): Promise<void> {
  await until(
    `${launched.id} to answer`,
    async () => (await get(launched.ip, '/health').catch(() => '')) === 'health',
    60_000,
  );
}

export interface Report {
  uid: number;
  gid: number;
  groups: number[];
  cwd: string;
  env: Record<string, string | undefined>;
  status: Record<string, string>;
  writes: Record<string, string>;
  pid1: string;
  pid: number;
}
export const report = async (launched: Launched): Promise<Report> =>
  JSON.parse(await get(launched.ip, '/inspect')) as Report;

/** The folder of this container in the host's cgroups, under the apps' slice. */
export async function cgroupOf(id: string): Promise<string> {
  const base = slicePath('/sys/fs/cgroup', SLICE);
  const walk = async (folder: string, depth: number): Promise<string | null> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(folder, entry.name);
      if (entry.name.includes(id)) return path;
      if (depth > 0) {
        const found = await walk(path, depth - 1);
        if (found) return found;
      }
    }
    return null;
  };
  const found = await walk(base, 3);
  assert.ok(found, `no cgroup of ${id} under ${base}`);
  return found;
}

export const read = async (path: string) => (await readFile(path, 'utf8')).trim();
