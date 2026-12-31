import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  containerName,
  containerSpec,
  environment,
  LABEL_FIELDS,
  LABEL_HASH,
  LABEL_ID,
  LABEL_OURS,
} from './container.ts';
import { hashDefinition } from './hash.ts';
import { NODE_IMAGES } from './limits.ts';
import { definition } from './testing/fixtures.ts';

const options = {
  runtime: 'runsc',
  slice: 'codeqlick-apps.slice',
  appFolder: '/var/lib/x/instances/a',
};
type Spec = {
  Image: string;
  Entrypoint: string[];
  Cmd: string[];
  Env: string[];
  User: string;
  Labels: Record<string, string>;
  HostConfig: Record<string, unknown>;
};
const spec = (over = {}) => containerSpec(definition(over), options) as Spec;

describe('the container', () => {
  it('has every option of the architecture, each one tested under gVisor in test/', () => {
    const { HostConfig: host, User } = spec();
    assert.equal(host.Runtime, 'runsc');
    assert.equal(User, '10001:10001');
    assert.equal(host.ReadonlyRootfs, true);
    assert.deepEqual(host.CapDrop, ['ALL']);
    assert.deepEqual(host.SecurityOpt, ['no-new-privileges']);
    assert.equal(host.Privileged, false);
    assert.equal(host.Memory, 256 * 1024 * 1024);
    assert.equal(host.MemorySwap, host.Memory);
    assert.equal(host.NanoCpus, 500_000_000);
    assert.equal(host.PidsLimit, 256);
    assert.equal(host.CgroupParent, 'codeqlick-apps.slice');
    assert.equal(host.Init, true);
    assert.deepEqual(host.RestartPolicy, { Name: 'no' });
    assert.equal(host.NetworkMode, 'bridge');
    assert.equal(host.PublishAllPorts, false);
    assert.equal(host.PortBindings, undefined);
    assert.deepEqual(host.Tmpfs, { '/tmp': 'rw,nosuid,nodev,size=128m' });
    assert.deepEqual(host.Mounts, [
      { Type: 'bind', Source: '/var/lib/x/instances/a', Target: '/app', ReadOnly: true },
    ]);
    assert.deepEqual(host.LogConfig, {
      Type: 'local',
      Config: { 'max-size': '20m', 'max-file': '1', compress: 'false' },
    });
  });

  it('runs the start command only as an argument of the shell, in the pinned image', () => {
    const { Entrypoint, Cmd, Image } = spec({ startCommand: 'node a.js; rm -rf /' });
    assert.deepEqual(Entrypoint, ['/bin/sh', '-c']);
    assert.deepEqual(Cmd, ['node a.js; rm -rf /']);
    assert.equal(Image, NODE_IMAGES[24]);
    assert.match(Image, /^node:24-bookworm-slim@sha256:[0-9a-f]{64}$/);
    for (const version of [20, 22] as const)
      assert.match(
        spec({ nodeVersion: version }).Image,
        new RegExp(`^node:${version}-bookworm-slim@sha256:`),
      );
  });

  it('sets its own variables last, over any of the same name, and keeps line breaks', () => {
    const env = environment(
      definition({
        env: [
          ['HOME', '/root'],
          ['KEY', 'line1\nline2'],
          ['NODE_ENV', 'development'],
          ['PORT', '80'],
          ['TINI_KILL_PROCESS_GROUP', '0'],
        ],
      }),
    );
    assert.deepEqual(env, [
      'KEY=line1\nline2',
      'PORT=3000',
      'HOME=/tmp',
      'NODE_ENV=production',
      'TINI_KILL_PROCESS_GROUP=1',
    ]);
  });

  it('carries its id, hash and the names the hash covers as labels', () => {
    const def = definition();
    const { Labels } = spec();
    assert.equal(Labels[LABEL_OURS], '1');
    assert.equal(Labels[LABEL_ID], def.id);
    assert.equal(Labels[LABEL_HASH], hashDefinition(def));
    assert.equal(
      Labels[LABEL_FIELDS],
      'host,nodeVersion,startCommand,healthPath,memoryMb,cpus,pids,env,artifact',
    );
    assert.equal(containerName(def.id), `cq-app-${def.id}`);
  });

  it('never puts variables where Docker lists them (labels, command)', () => {
    const text = JSON.stringify({ ...spec(), Env: undefined });
    assert.ok(!text.includes('hello'));
  });
});
