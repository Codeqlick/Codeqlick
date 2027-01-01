import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec as execCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { NODE_IMAGES } from '../src/limits.ts';
import {
  type Artifact,
  app,
  appArtifact,
  becomesServed,
  bigArtifact,
  docker,
  enabled,
  inspect,
  machine,
  type Machine,
  ourContainers,
  reachState,
  RUNTIME,
  sleep,
  until,
} from './support.ts';

/**
 * The runner as a program (architecture 8.5, slice 2), against a stand-in API written here, a real
 * Caddy and real Docker with the runtime of CQ_IT_RUNTIME (gVisor in CI). Each test has its own
 * machine: folders, Caddy, API and runner.
 */

let m: Machine;
let artifact: Artifact;

before(async () => {
  if (!enabled) return;
  artifact = await appArtifact();
  const image = NODE_IMAGES[24] as string;
  await docker('image', 'inspect', image).catch(() => docker('pull', image));
});

beforeEach(async () => {
  if (enabled) m = await machine();
});

afterEach(async () => {
  if (m) await m.stop();
});
after(async () => {
  await docker('rm', '-f', 'cq-it-bystander').catch(() => undefined);
});

/** A test body that prints what the runner and Caddy said when it fails. */
function scenario(name: string, body: () => Promise<void>, timeout = 240_000): void {
  it(name, { timeout }, async () => {
    try {
      await body();
    } catch (error) {
      console.log(
        `--- runner output (${name})\n${m.runner.output.split('\n').slice(-60).join('\n')}`,
      );
      console.log(`--- caddy output\n${m.caddy.output.split('\n').slice(-15).join('\n')}`);
      throw error;
    }
  });
}

const exec = promisify(execCallback);
/** How the machine restarts Docker (CI: systemd; elsewhere set it). */
const DOCKER_RESTART = process.env.CQ_IT_DOCKER_RESTART ?? 'sudo systemctl restart docker';

const running = (id: string) =>
  ourContainers().then((all) => all.find((c) => c.appId === id && c.state === 'running'));
const statuses = async (host: string, times: number, every = 100) => {
  const seen: Array<{ status: number; body: string }> = [];
  for (let i = 0; i < times; i += 1) {
    seen.push(await m.caddy.get(host).catch(() => ({ status: 0, body: '' })));
    await sleep(every);
  }
  return seen;
};

describe(
  'the runner as a program',
  { skip: !enabled && 'set CQ_IT=1 (needs Docker, the runtime and Caddy)' },
  () => {
    scenario(
      'starts an app, checks it, routes it only then, and answers 503 before and 404 elsewhere',
      async () => {
        const alpha = app('alpha', artifact, { env: { START_DELAY_MS: '5000' } });
        m.api.list = [alpha];
        m.runner.start();
        // In the list, not running yet: its host is a 503, never a 404 and never the app.
        await until(
          'a 503 for the host',
          async () => (await m.caddy.get(alpha.host)).status === 503,
        );
        assert.equal((await m.caddy.get(alpha.host)).body, 'This app is not running.');
        await becomesServed(m, alpha, 'hello from alpha');
        // Other hosts: 404. The machine's own check only on the machine's address.
        const other = await m.caddy.get('nobody.apps.test');
        assert.equal(other.status, 404);
        assert.equal(other.body, 'No app is running here.');
        assert.deepEqual(await m.caddy.get('127.0.0.1', '/__cq_runner'), {
          status: 200,
          body: 'ok',
        });
        // On the app's own host that path is the app's, not the runner's.
        assert.equal((await m.caddy.get(alpha.host, '/__cq_runner')).body, "the app's own alpha");
        // The machine reports itself and the app.
        const last = await reachState(m, alpha.id, 'running');
        assert.equal(last.restarts, 0);
        assert.ok((last.memoryBytes ?? 0) > 1_000_000, `memoryBytes ${last.memoryBytes}`);
        assert.ok(last.startedAt);
        const report = m.api.reports.at(-1);
        assert.ok((report?.memoryFreeMb ?? 0) > 0 && (report?.diskFreeMb ?? 0) > 0);
        assert.doesNotMatch(report?.error ?? '', /Docker|Caddy|slice|disk/);
        assert.equal(m.api.tokens.size, 1);
        assert.equal([...m.api.tokens][0], `Bearer cqr_${'cd'.repeat(32)}`);
      },
    );

    scenario(
      'passes variables with line breaks to the app, and keeps the list in a file only it reads',
      async () => {
        const multi = '-----BEGIN PRIVATE KEY-----\nMIIB\r\nabc\n-----END PRIVATE KEY-----';
        const beta = app('beta', artifact, { env: { MULTI: multi } });
        m.api.list = [beta];
        m.runner.start();
        await becomesServed(m, beta, 'hello from beta');
        const inspected = await ourContainers().then(async (all) => {
          const id = all.find((c) => c.appId === beta.id)?.id ?? '';
          return inspect(id);
        });
        assert.ok(inspected.Config.Env.some((line) => line === `MULTI=${multi}`));
        const ip = inspected.NetworkSettings.Networks.bridge?.IPAddress;
        const state = JSON.parse(await (await fetch(`http://${ip}:3000/inspect`)).text()) as {
          env: { MULTI: string };
        };
        assert.equal(state.env.MULTI, multi);
        const file = join(m.stateDir, 'list.json');
        const saved = JSON.parse(await readFile(file, 'utf8')) as {
          instances: Array<{ env: Record<string, string>; nodeVersion: string }>;
        };
        assert.equal(saved.instances[0]?.env.MULTI, multi);
        assert.equal(typeof saved.instances[0]?.nodeVersion, 'string');
        if (process.platform === 'linux') assert.equal((await stat(file)).mode & 0o777, 0o600);
      },
    );

    scenario(
      'never gives a route to an app whose health is wrong, and says it failed',
      async () => {
        const sick = app('sick', artifact, { env: { HEALTH_STATUS: '500' } });
        m.api.list = [sick];
        m.runner.start();
        // Before the runner's first load Caddy answers an empty 200 to a host it was not given; an app
        // must never be what answers.
        const seen = new Set<string>();
        const failed = await until(
          'the instance to be failed',
          async () => {
            const reply = await m.caddy.get(sick.host).catch(() => ({ status: 0, body: '' }));
            seen.add(reply.body === '' ? 'empty' : `${reply.status} ${reply.body}`);
            const found = m.api.last(sick.id);
            return found?.state === 'failed' ? found : false;
          },
          120_000,
        );
        assert.deepEqual(
          [...seen].filter((entry) => entry !== 'empty'),
          ['503 This app is not running.'],
        );
        assert.match(failed.error ?? '', /health path/);
        assert.equal((await ourContainers()).filter((c) => c.appId === sick.id).length, 0);
        // Not tried again.
        await sleep(4000);
        assert.equal(m.api.last(sick.id)?.state, 'failed');
      },
    );

    scenario(
      'starts a killed app again, with its route out meanwhile and its output reported',
      async () => {
        const gamma = app('gamma', artifact);
        m.api.list = [gamma];
        m.runner.start();
        await becomesServed(m, gamma, 'hello from gamma');
        const before = await running(gamma.id);
        assert.ok(before);
        await docker('kill', before.id);
        const crashed = await until(
          'a crash to be reported',
          () => {
            const hit = m.api.reports
              .flatMap((r) => r.instances)
              .find((i) => i.id === gamma.id && i.state === 'crashed');
            return hit ?? false;
          },
          20_000,
        );
        assert.equal(crashed.exitCode, 137);
        assert.match(crashed.output ?? '', /gamma starting/);
        await becomesServed(m, gamma, 'hello from gamma', 60_000);
        const after = await running(gamma.id);
        assert.ok(after && after.id !== before.id);
        assert.ok((m.api.last(gamma.id)?.restarts ?? 0) >= 1);
        // The dead container is gone, not piled up.
        assert.equal((await ourContainers()).filter((c) => c.appId === gamma.id).length, 1);
      },
    );

    scenario('a process that exits by itself comes back too (not only a killed one)', async () => {
      const delta = app('delta', artifact);
      m.api.list = [delta];
      m.runner.start();
      await becomesServed(m, delta, 'hello from delta');
      const first = await running(delta.id);
      await m.caddy.get(delta.host, '/die?code=7').catch(() => undefined);
      const crashed = await until(
        'the exit code',
        () =>
          m.api.reports
            .flatMap((r) => r.instances)
            .find((i) => i.id === delta.id && i.exitCode === 7) ?? false,
        20_000,
      );
      assert.equal(crashed.exitCode, 7);
      await until(
        'a new container',
        async () => {
          const now = await running(delta.id);
          return now && now.id !== first?.id;
        },
        60_000,
      );
      await becomesServed(m, delta, 'hello from delta');
    });

    scenario(
      'a restart of the runner adopts the running app without touching it (API there, or not)',
      async () => {
        const eps = app('eps', artifact);
        m.api.list = [eps];
        m.runner.start();
        await becomesServed(m, eps, 'hello from eps');
        const first = await running(eps.id);
        assert.ok(first);
        const startedAt = (await inspect(first.id)).State.StartedAt;
        // Traffic goes on through the whole restart.
        let stopHammer = false;
        const bad: number[] = [];
        const hammer = (async () => {
          while (!stopHammer) {
            const reply = await m.caddy.get(eps.host).catch(() => ({ status: 0, body: '' }));
            if (reply.status !== 200) bad.push(reply.status);
            await sleep(50);
          }
        })();
        // 1. A clean stop and a start with the API there: it is adopted, still `running`, no restarts.
        await m.runner.stop('SIGTERM');
        assert.equal((await running(eps.id))?.id, first.id, 'stopping the runner stopped the app');
        m.runner.start();
        const seenAgain = await until('the runner to report the app', () => {
          const hit = m.api.last(eps.id);
          return hit && m.api.reports.length > 0 ? hit : false;
        });
        assert.equal(seenAgain.restarts, 0);
        // 2. Killed, and restarted with the API away: it goes on from the list on disk.
        await m.runner.stop('SIGKILL');
        await m.api.close();
        m.runner.start();
        await sleep(6000);
        stopHammer = true;
        await hammer;
        const now = await running(eps.id);
        assert.equal(now?.id, first.id);
        assert.equal((await inspect(first.id)).State.StartedAt, startedAt);
        assert.deepEqual(bad, [], 'the app was not served all the time');
        assert.match(m.runner.output, /holding the saved list: 1 instance/);
      },
    );

    scenario(
      'API away and list.json corrupted: nothing is deleted, until a valid list arrives',
      async () => {
        const zeta = app('zeta', artifact);
        m.api.list = [zeta];
        m.runner.start();
        await becomesServed(m, zeta, 'hello from zeta');
        const first = await running(zeta.id);
        assert.ok(first);
        await m.runner.stop('SIGTERM');
        await m.api.close();
        // A container of ours that is in no list, and one that is not ours at all.
        const image = NODE_IMAGES[24] as string;
        const strayId = randomUUID();
        await docker(
          'create',
          '--name',
          `cq-app-${strayId}`,
          '--label',
          'com.codeqlick.runner=1',
          '--label',
          `com.codeqlick.runner.id=${strayId}`,
          image,
          'true',
        );
        await docker('create', '--name', 'cq-it-bystander', image, 'true');
        for (const damage of ['', '{', '{"instances":[{"id":"nope"}]}', 'null']) {
          await writeFile(join(m.stateDir, 'list.json'), damage);
          m.runner.start();
          await sleep(4000);
          await m.runner.stop('SIGTERM');
          assert.equal(
            (await running(zeta.id))?.id,
            first.id,
            `deleted with list.json = ${JSON.stringify(damage)}`,
          );
          assert.ok(
            (await ourContainers()).some((c) => c.appId === strayId),
            'a stray was deleted without a valid list',
          );
          assert.ok(existsSync(join(m.workDir, 'instances', zeta.id)));
        }
        assert.equal((await m.caddy.get(zeta.host)).body, 'hello from zeta');
        // The API comes back with a valid list: the stray goes, the app stays as it is.
        await m.api.listen(m.api.port);
        m.runner.start();
        await until(
          'the stray to be deleted',
          async () => !(await ourContainers()).some((c) => c.appId === strayId),
        );
        assert.equal((await running(zeta.id))?.id, first.id);
        assert.ok(
          (
            await docker('ps', '-a', '--filter', 'name=cq-it-bystander', '--format', '{{.Names}}')
          ).includes('cq-it-bystander'),
        );
        const adopted = await until('the app to be reported', () => m.api.last(zeta.id));
        assert.equal(adopted.restarts, 0);
      },
    );

    scenario('a restarted Caddy gets its routes back within the sync period', async () => {
      await m.stop();
      m = await machine({ syncMs: null });
      const eta = app('eta', artifact);
      m.api.list = [eta];
      m.runner.start();
      await becomesServed(m, eta, 'hello from eta');
      await m.caddy.kill();
      await m.caddy.start();
      const began = Date.now();
      await until(
        'the routes to come back',
        async () => (await m.caddy.get(eta.host)).body === 'hello from eta',
        20_000,
      );
      const took = Date.now() - began;
      console.log(`CADDY_RESTORED_IN_MS ${took}`);
      assert.ok(took < 12_000, `${took} ms`);
    });

    scenario(
      'a restart of Docker, with live-restore on, leaves the app running and watched',
      async () => {
        const omega = app('omega', artifact);
        m.api.list = [omega];
        m.runner.start();
        await becomesServed(m, omega, 'hello from omega');
        const before = await running(omega.id);
        assert.ok(before);
        const started = (await inspect(before.id)).State.StartedAt;
        // Docker goes down and comes back, as the playbook's daemon.json (live-restore) expects.
        await exec(DOCKER_RESTART, { shell: '/bin/sh' });
        await until(
          'Docker to answer',
          async () => {
            try {
              await docker('info');
              return true;
            } catch {
              return false;
            }
          },
          60_000,
        );
        // The same container, never started again, and the app went on answering.
        const after = await running(omega.id);
        assert.equal(after?.id, before.id);
        assert.equal((await inspect(before.id)).State.StartedAt, started);
        await becomesServed(m, omega, 'hello from omega', 30_000);
        // The API hears it with the next report, not at once.
        await until(
          'the app to be reported as running',
          async () => m.api.last(omega.id)?.state === 'running',
          60_000,
        );
        assert.equal(m.api.last(omega.id)?.restarts ?? 0, 0);
        assert.equal((await running(omega.id))?.id, before.id);
        // And the runner is still watching it: a kill is seen and answered.
        await docker('kill', before.id);
        await until(
          'the app to be started again',
          async () => {
            const now = await running(omega.id);
            return now !== undefined && now.id !== before.id;
          },
          90_000,
        );
        await becomesServed(m, omega, 'hello from omega', 60_000);
        assert.ok((m.api.last(omega.id)?.restarts ?? 0) >= 1);
      },
      420_000,
    );

    scenario("a freed address is never reached by another app's host after a crash", async () => {
      const alpha = app('reuse-a', artifact);
      const beta = app('reuse-b', artifact);
      m.api.list = [alpha];
      m.runner.start();
      await becomesServed(m, alpha, 'hello from reuse-a');
      const first = await running(alpha.id);
      assert.ok(first);
      const oldIp = (await inspect(first.id)).NetworkSettings.Networks.bridge?.IPAddress;
      let stop = false;
      const wrong: string[] = [];
      const hammer = (async () => {
        while (!stop) {
          const reply = await m.caddy
            .get(alpha.host, '/', 1500)
            .catch(() => ({ status: 0, body: '' }));
          if (reply.status === 200 && reply.body !== 'hello from reuse-a')
            wrong.push(
              `${new Date().toISOString()} ${reply.body} config=${JSON.stringify(await m.caddy.config().catch(() => null)).replace(/.*"routes"/, '')}`,
            );
          await sleep(15);
        }
      })();
      // The app crashes and, at once, a new one is asked for: it may get the freed address.
      await docker('kill', first.id);
      m.api.list = [alpha, beta];
      await becomesServed(m, beta, 'hello from reuse-b');
      const betaContainer = await running(beta.id);
      const betaIp = (await inspect(betaContainer?.id ?? '')).NetworkSettings.Networks.bridge
        ?.IPAddress;
      await becomesServed(m, alpha, 'hello from reuse-a', 60_000);
      stop = true;
      await hammer;
      console.log(`ADDRESS_REUSE old=${oldIp} new=${betaIp} reused=${oldIp === betaIp}`);
      // The test means nothing unless Docker did give the freed address to the other app.
      assert.equal(betaIp, oldIp, 'the freed address was not reused: the case was not tested');
      assert.deepEqual(wrong, [], "one app's host reached another app");
    });

    scenario(
      'cut downloads and an API that restarts are the network, never a failed app',
      async () => {
        m.api.cutDownloads = 2;
        const theta = app('theta', artifact);
        m.api.list = [theta];
        m.runner.start();
        await until('a download to be cut', () => m.api.downloads.get(theta.id) === 1, 30_000);
        // The API goes away and comes back while it tries again.
        await m.api.restart(1500);
        await becomesServed(m, theta, 'hello from theta', 120_000);
        const states = new Set(
          m.api.reports.flatMap((r) =>
            r.instances.filter((i) => i.id === theta.id).map((i) => i.state),
          ),
        );
        assert.ok(!states.has('failed'), [...states].join());
        assert.ok(states.has('preparing'));
        assert.ok((m.api.downloads.get(theta.id) ?? 0) >= 3);
        const errors = m.api.reports
          .flatMap((r) => r.instances.filter((i) => i.id === theta.id && i.error))
          .map((i) => i.error);
        assert.ok(errors.length > 0, 'the reason was never reported');
      },
    );

    scenario('a wrong SHA-256 fails the app and it is not downloaded again', async () => {
      const wrong = app('wrong', artifact);
      m.api.list = [wrong];
      // The API announces another hash than the file's.
      wrong.artifact = { ...artifact, sha256: 'f'.repeat(64) };
      m.runner.start();
      const failed = await reachState(m, wrong.id, 'failed', 60_000);
      assert.match(failed.error ?? '', /SHA-256/);
      const downloads = m.api.downloads.get(wrong.id);
      await sleep(4000);
      assert.equal(m.api.downloads.get(wrong.id), downloads);
      assert.equal((await ourContainers()).length, 0);
      assert.equal((await m.caddy.get(wrong.host)).status, 503);
    });

    scenario(
      'a runner killed while unpacking leaves nothing half done, and unpacks again',
      async () => {
        const big = await bigArtifact();
        const iota = app('iota', big);
        m.api.list = [iota];
        m.runner.start();
        const tmp = join(m.workDir, 'tmp');
        const leftovers = await until(
          'an unpacking folder',
          async () => {
            const names = existsSync(tmp) ? await readdir(tmp) : [];
            const dirs = names.filter((name) => name.endsWith('.dir'));
            return dirs.length ? dirs : false;
          },
          60_000,
        );
        await m.runner.stop('SIGKILL');
        assert.equal(
          existsSync(join(m.workDir, 'instances', iota.id)),
          false,
          'a half-unpacked folder was published',
        );
        m.runner.start();
        await until(
          'the old temporary folders to be gone',
          async () => {
            const names = await readdir(tmp);
            return leftovers.every((name) => !names.includes(name));
          },
          20_000,
        );
        await becomesServed(m, iota, 'hello from iota', 120_000);
        const ip = (await inspect((await running(iota.id))?.id ?? '')).NetworkSettings.Networks
          .bridge?.IPAddress;
        const last = await fetch(`http://${ip}:3000/file?path=/app/data/f29999.txt`);
        assert.equal((await last.text()).trim(), 'file 29999');
      },
    );

    scenario(
      'removing it from the list stops it and deletes the container, its folder and its route',
      async () => {
        const kappa = app('kappa', artifact);
        m.api.list = [kappa];
        m.runner.start();
        await becomesServed(m, kappa, 'hello from kappa');
        assert.ok(existsSync(join(m.workDir, 'instances', kappa.id)));
        m.api.list = [];
        await until(
          'its host to be a 404',
          async () => (await m.caddy.get(kappa.host)).status === 404,
          60_000,
        );
        await until(
          'the container to be gone',
          async () => (await ourContainers()).length === 0,
          60_000,
        );
        await until(
          'the folder to be gone',
          async () => !existsSync(join(m.workDir, 'instances', kappa.id)),
          30_000,
        );
        await until(
          'it to leave the report',
          () => m.api.last(kappa.id) === undefined && m.api.reports.length > 0,
          30_000,
        );
        const config = JSON.stringify(await m.caddy.config());
        assert.ok(!config.includes(kappa.host));
      },
    );

    scenario(
      'a new definition under the same id stops the old container before it starts the new one',
      async () => {
        const lambda = app('lambda', artifact);
        m.api.list = [lambda];
        m.runner.start();
        await becomesServed(m, lambda, 'hello from lambda');
        let most = 0;
        let stop = false;
        const watcher = (async () => {
          while (!stop) {
            most = Math.max(
              most,
              (await ourContainers()).filter((c) => c.appId === lambda.id).length,
            );
            await sleep(40);
          }
        })();
        m.api.list = [{ ...lambda, env: { APP_NAME: 'lambda-two' } }];
        await becomesServed(m, lambda, 'hello from lambda-two', 90_000);
        stop = true;
        await watcher;
        assert.equal(most, 1, 'two containers of one instance existed at once');
      },
    );

    scenario(
      'an answer that is not valid changes nothing, and a 401 is tried again only once a minute',
      async () => {
        const mu = app('mu', artifact);
        m.api.list = [mu];
        m.runner.start();
        await becomesServed(m, mu, 'hello from mu');
        m.api.rawAnswer = { instances: [{ id: 'not a uuid' }] };
        await sleep(4000);
        assert.equal((await m.caddy.get(mu.host)).body, 'hello from mu');
        assert.match(m.runner.output, /invalid list/);
        assert.equal((await running(mu.id)) !== undefined, true);
        m.api.rawAnswer = undefined;
        const calls = m.api.syncCalls;
        m.api.mode = 'unauthorized';
        await sleep(12_000);
        assert.ok(
          m.api.syncCalls - calls <= 2,
          `${m.api.syncCalls - calls} calls in 12 seconds of 401`,
        );
        assert.equal(
          (await m.caddy.get(mu.host)).body,
          'hello from mu',
          'the app stopped with the API',
        );
        assert.match(m.runner.output, /401/);
        m.api.mode = 'ok';
        const resumed = await until(
          'the sync to resume',
          () => m.api.syncCalls > calls + 3,
          90_000,
        );
        assert.ok(resumed);
      },
    );

    scenario(
      'refuses to start an app without the runtime it needs, and falls back to no other',
      async () => {
        m.runner.start({ RUNNER_TEST_ONLY_RUNTIME: 'doesnotexist' });
        const nu = app('nu', artifact);
        m.api.list = [nu];
        const reported = await until(
          'the reason',
          () => {
            const hit = m.api.last(nu.id);
            return hit?.error?.includes('no doesnotexist runtime') ? hit : false;
          },
          60_000,
        );
        assert.equal(reported.state, 'preparing');
        assert.equal((await ourContainers()).length, 0);
        assert.match(m.api.reports.at(-1)?.error ?? '', /doesnotexist/);
        assert.match(
          m.runner.output,
          /UNSAFE TEST-ONLY SETTING RUNNER_TEST_ONLY_RUNTIME=doesnotexist/,
        );
        assert.equal((await m.caddy.get(nu.host)).status, 503);
      },
    );

    scenario(
      "runs the API's own test app, from the exact answer and archive the API gives",
      async () => {
        const { testAppArtifact, TEST_APP_DEFINITION } =
          await import('../src/testing/cloud-test-app.ts');
        const file = testAppArtifact();
        const id = randomUUID();
        m.api.rawAnswer = {
          instances: [
            {
              id,
              ...TEST_APP_DEFINITION,
              artifact: { sha256: file.sha256, bytes: file.bytes.length },
            },
          ],
        };
        m.api.list = [
          {
            id,
            host: TEST_APP_DEFINITION.host,
            artifact: { gz: file.bytes, sha256: file.sha256, bytes: file.bytes.length },
          },
        ];
        m.runner.start();
        await reachState(m, id, 'running');
        const reply = await m.caddy.get(TEST_APP_DEFINITION.host);
        assert.equal(reply.status, 200);
        assert.match(reply.body, /Codeqlick test app\nnode v24\./);
      },
    );

    scenario('reports which runtime it ran with', async () => {
      m.runner.start();
      await until('the first sync', () => m.api.reports.length > 0);
      assert.match(m.runner.output, new RegExp(`runtime ${RUNTIME}`));
    });
  },
);
