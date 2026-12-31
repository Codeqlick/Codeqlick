import { coveredFields, hashDefinition } from './hash.ts';
import type { Definition } from './list.ts';
import { APP, MB, NODE_IMAGES, TIMING } from './limits.ts';

/** The labels that make a container ours, and say which definition made it. */
export const LABEL_OURS = 'com.codeqlick.runner';
export const LABEL_ID = 'com.codeqlick.runner.id';
export const LABEL_HASH = 'com.codeqlick.runner.hash';
export const LABEL_FIELDS = 'com.codeqlick.runner.fields';

/** Set last, over any variable of the same name the app asks for. */
export function runnerEnv(): Array<[string, string]> {
  return [
    ['PORT', String(APP.port)],
    ['HOME', '/tmp'],
    ['NODE_ENV', 'production'],
    ['TINI_KILL_PROCESS_GROUP', '1'],
  ];
}

export function containerName(id: string): string {
  return `cq-app-${id}`;
}

export function environment(definition: Definition): string[] {
  const ours = new Set(runnerEnv().map(([name]) => name));
  const own = definition.env.filter(([name]) => !ours.has(name));
  return [...own, ...runnerEnv()].map(([name, value]) => `${name}=${value}`);
}

/**
 * The body of Docker's "create container" for an app (architecture 8.5, "The container"). Every
 * option here has its own test under gVisor in test/.
 */
export function containerSpec(
  definition: Definition,
  options: { runtime: string; slice: string; appFolder: string },
): Record<string, unknown> {
  const image = NODE_IMAGES[definition.nodeVersion];
  if (image === undefined) throw new Error(`no image for Node ${definition.nodeVersion}`);
  const memory = definition.memoryMb * MB;
  return {
    Image: image,
    // The command is only ever an argument of the shell inside the container.
    Entrypoint: ['/bin/sh', '-c'],
    Cmd: [definition.startCommand],
    Env: environment(definition),
    User: `${APP.uid}:${APP.gid}`,
    WorkingDir: '/app',
    Tty: false,
    OpenStdin: false,
    StopSignal: 'SIGTERM',
    StopTimeout: TIMING.stopGraceSeconds,
    Labels: {
      [LABEL_OURS]: '1',
      [LABEL_ID]: definition.id,
      [LABEL_HASH]: hashDefinition(definition),
      [LABEL_FIELDS]: coveredFields(definition).join(','),
    },
    HostConfig: {
      Runtime: options.runtime,
      ReadonlyRootfs: true,
      Mounts: [{ Type: 'bind', Source: options.appFolder, Target: '/app', ReadOnly: true }],
      Tmpfs: { '/tmp': `rw,nosuid,nodev,size=${APP.tmpMb}m` },
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      Privileged: false,
      Memory: memory,
      // The same as the memory: no swap.
      MemorySwap: memory,
      NanoCpus: Math.round(definition.cpus * 1e9),
      PidsLimit: definition.pids,
      CgroupParent: options.slice,
      Init: true,
      RestartPolicy: { Name: 'no' },
      NetworkMode: 'bridge',
      PublishAllPorts: false,
      IpcMode: 'private',
      LogConfig: {
        Type: 'local',
        Config: { 'max-size': `${TIMING.logKeepBytes / MB}m`, 'max-file': '1', compress: 'false' },
      },
    },
  };
}
