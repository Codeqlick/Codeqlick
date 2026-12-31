import { slicePath } from '../src/cgroup.ts';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { LABEL_ID } from '../src/container.ts';
import { NODE_IMAGES } from '../src/limits.ts';
import { api, cgroupOf, folders, get, launch, made, read, ready, report } from './launch.ts';
import { docker, enabled, inspect, NO_SLICE, RUNTIME, SLICE, until } from './support.ts';

/**
 * Each option of the container (architecture 8.5, "The container"), proved on the real runtime:
 * the spec the runner builds is created through Docker's API and the app tells what it can do.
 */

afterEach(async () => {
  if (made.length) await docker('rm', '-f', ...made.splice(0)).catch(() => undefined);
});
after(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});
before(async () => {
  if (enabled)
    await docker('image', 'inspect', NODE_IMAGES[24] as string).catch(() =>
      docker('pull', NODE_IMAGES[24] as string),
    );
});

describe(
  'the container, on the real runtime',
  { skip: !enabled && 'set CQ_IT=1 (needs Docker)' },
  () => {
    it('runs under the runtime that was asked for, and gVisor is gVisor', async () => {
      const launched = await launch();
      await ready(launched);
      assert.equal((await inspect(launched.id)).HostConfig.Runtime, RUNTIME);
      if (RUNTIME === 'runsc') {
        // gVisor's kernel says so: its own made-up version, not the host's.
        const version = await get(launched.ip, '/version');
        assert.match(version, /gvisor/i);
      }
    });

    it('runs as user and group 10001 with no capabilities and no-new-privileges', async () => {
      const launched = await launch();
      await ready(launched);
      const state = await report(launched);
      assert.equal(state.uid, 10001);
      assert.equal(state.gid, 10001);
      assert.deepEqual(
        state.groups.filter((group) => group === 0),
        [],
      );
      assert.match(state.status.CapEff ?? '', /^0+$/);
      assert.match(state.status.CapPrm ?? '', /^0+$/);
      assert.equal(state.status.NoNewPrivs, '1');
      const host = (await inspect(launched.id)).HostConfig as {
        CapDrop?: string[];
        SecurityOpt?: string[];
        Privileged?: boolean;
      };
      assert.deepEqual(host.CapDrop, ['ALL']);
      assert.deepEqual(host.SecurityOpt, ['no-new-privileges']);
      assert.equal(host.Privileged, false);
    });

    it('has a read-only root and a read-only /app, and /tmp is the only place it writes', async () => {
      const launched = await launch();
      await ready(launched);
      const state = await report(launched);
      assert.equal(state.cwd, '/app');
      assert.equal(state.writes.tmp, 'ok');
      // The app's folder is open to everyone (test/launch.ts), so only the read-only mount can
      // refuse these writes, for the app's own user and for root alike.
      for (const [user, paths] of [
        ['0', '/app/x /etc/x /x /usr/x'],
        ['10001', '/app/x'],
      ] as const) {
        const out = await docker(
          'exec',
          '-u',
          user,
          launched.id,
          'sh',
          '-c',
          `for p in ${paths}; do touch $p 2>&1; done; touch /tmp/by-${user} && echo tmp-ok`,
        );
        const refused = paths.split(' ').length;
        assert.equal(out.match(/Read-only file system/g)?.length, refused, `user ${user}: ${out}`);
        assert.match(out, /tmp-ok/);
      }
    });

    it('has /tmp in memory, 128 MB, and no more', async () => {
      const launched = await launch();
      await ready(launched);
      const filled = JSON.parse(await get(launched.ip, '/fill-tmp')) as {
        written: number;
        code: string | null;
      };
      assert.equal(filled.code, 'ENOSPC');
      assert.ok(filled.written >= 100 && filled.written <= 128, `wrote ${filled.written} MB`);
      const tmpfs = (await inspect(launched.id)).HostConfig as { Tmpfs?: Record<string, string> };
      assert.match(tmpfs.Tmpfs?.['/tmp'] ?? '', /size=128m/);
    });

    it("sets PORT, HOME, NODE_ENV and the kill-group variable over the app's own, and keeps line breaks", async () => {
      const multi = '-----BEGIN KEY-----\nline two\r\nline three\n-----END KEY-----';
      const launched = await launch({
        env: [
          ['APP_NAME', 'options'],
          ['HOME', '/root'],
          ['MULTI', multi],
          ['NODE_ENV', 'development'],
          ['PORT', '8080'],
          ['TINI_KILL_PROCESS_GROUP', '0'],
        ],
      });
      await ready(launched);
      const state = await report(launched);
      assert.deepEqual(state.env, {
        PORT: '3000',
        HOME: '/tmp',
        NODE_ENV: 'production',
        TINI_KILL_PROCESS_GROUP: '1',
        MULTI: multi,
      });
    });

    it("runs Docker's init as process 1 and signals the whole group on stop", async () => {
      const launched = await launch({
        env: [
          ['APP_NAME', 'main'],
          ['LOG_SIGNALS', '1'],
        ],
        // Three processes under a shell: only a signal to the group reaches the two that are not
        // the shell's child.
        startCommand: "trap 'wait' TERM; node server.js & node sidecar.js & wait",
      });
      await ready(launched);
      const state = await report(launched);
      assert.match(state.pid1, /init|tini/);
      assert.equal((await inspect(launched.id)).HostConfig.Init, true);
      const began = Date.now();
      await api.stop(launched.id, 20);
      const took = Date.now() - began;
      const logs = await docker('logs', launched.id);
      assert.match(logs, /SIGTERM sidecar/);
      assert.match(logs, /SIGTERM main/);
      assert.ok(took < 10_000, `stopping took ${took} ms, it waited for SIGKILL`);
      assert.notEqual(
        (await inspect(launched.id)).State.ExitCode,
        137,
        'it was killed, not stopped',
      );
    });

    it('limits processes: it cannot start more than the limit', async () => {
      // Memory is generous, so only the limit of processes can be what stops it.
      const launched = await launch({ pids: 256, memoryMb: 2048 });
      await ready(launched);
      // At the limit, gVisor itself may be refused a thread and the app then never answers: that is
      // the app's own loss. The kernel's count below is the proof, whether it answers or not.
      const answer = await get(launched.ip, '/spawn?n=400').catch((error: Error) => {
        if (NO_SLICE || error.message !== 'timeout') throw error;
        return null;
      });
      if (answer !== null) {
        const result = JSON.parse(answer) as { started: number; failure: string | null };
        assert.ok(result.started < 256, `${result.started} started with a limit of 256`);
        assert.ok(result.failure, 'no child failed to start');
      }
      const info = (await inspect(launched.id)).HostConfig as { PidsLimit?: number };
      assert.equal(info.PidsLimit, 256);
      assert.equal((await inspect(launched.id)).State.OOMKilled, false, 'the memory ended it');
      if (!NO_SLICE) {
        const group = await cgroupOf(launched.id);
        assert.equal(await read(join(group, 'pids.max')), '256');
        assert.match(
          await read(join(group, 'pids.events')),
          /max [1-9]/,
          'pids.events saw no refusal',
        );
        const peak = Number(await read(join(group, 'pids.peak')));
        assert.ok(peak > 0 && peak <= 256, `${peak} processes at its highest`);
      }
      // And however stuck it is, it can still be stopped.
      await api.stop(launched.id, 5);
      assert.equal((await inspect(launched.id)).State.Running, false);
    });

    it('limits memory, with no swap, and kills what takes more', async () => {
      const launched = await launch({ memoryMb: 128 });
      await ready(launched);
      const host = (await inspect(launched.id)).HostConfig as {
        Memory?: number;
        MemorySwap?: number;
      };
      assert.equal(host.Memory, 128 * 1024 * 1024);
      assert.equal(host.MemorySwap, host.Memory);
      if (!NO_SLICE) {
        const group = await cgroupOf(launched.id);
        assert.equal(await read(join(group, 'memory.max')), String(128 * 1024 * 1024));
        assert.equal(await read(join(group, 'memory.swap.max')), '0');
      }
      await get(launched.ip, '/alloc?mb=600').catch(() => 'reset');
      const state = await until(
        'the container to end',
        async () => {
          const info = await inspect(launched.id);
          return info.State.Running ? false : info.State;
        },
        60_000,
      );
      assert.ok(
        state.OOMKilled || state.ExitCode === 137 || state.ExitCode === 134,
        `ended with ${state.ExitCode}`,
      );
    });

    it(
      "has the apps' slice as the cgroup parent, with its limit and no swap",
      { skip: NO_SLICE && 'no slice here' },
      async () => {
        const launched = await launch();
        await ready(launched);
        assert.equal(
          ((await inspect(launched.id)).HostConfig as { CgroupParent?: string }).CgroupParent,
          SLICE,
        );
        const group = await cgroupOf(launched.id);
        const sliceFolder = slicePath('/sys/fs/cgroup', SLICE);
        assert.ok(group.startsWith(`${sliceFolder}/`), group);
        assert.ok((await read(join(group, 'cgroup.procs'))).length > 0, 'no process in the group');
        assert.equal(await read(join(sliceFolder, 'memory.max')), String(4096 * 1024 * 1024));
        assert.equal(await read(join(sliceFolder, 'memory.swap.max')), '0');
      },
    );

    it('has no published port, no restart policy, the default bridge and our labels', async () => {
      const launched = await launch();
      await ready(launched);
      const info = await inspect(launched.id);
      const host = info.HostConfig as {
        PortBindings?: object;
        RestartPolicy?: { Name: string };
        NetworkMode?: string;
      };
      assert.deepEqual(host.PortBindings ?? {}, {});
      assert.ok(['no', ''].includes(host.RestartPolicy?.Name ?? ''));
      assert.equal(host.NetworkMode, 'bridge');
      assert.deepEqual(Object.keys(info.NetworkSettings.Networks), ['bridge']);
      assert.equal(info.Config.Labels[LABEL_ID], launched.definition.id);
      const ports = JSON.parse(
        await docker('inspect', '--format', '{{json .NetworkSettings.Ports}}', launched.id),
      ) as Record<string, unknown> | null;
      assert.deepEqual(ports ?? {}, {});
    });

    it('keeps the last 20 MB of output in Docker, the local driver', async () => {
      const launched = await launch();
      await ready(launched);
      const config = (await inspect(launched.id)).HostConfig as {
        LogConfig?: { Type: string; Config: Record<string, string> };
      };
      assert.equal(config.LogConfig?.Type, 'local');
      assert.equal(config.LogConfig?.Config['max-size'], '20m');
      assert.equal(config.LogConfig?.Config['max-file'], '1');
      assert.match(await api.lastOutput(launched.id, 65_536), /options starting/);
    });
  },
);
