import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AppFault, Instance, type Exit, type Ports, type RunningContainer } from './instance.ts';
import type { Definition } from './list.ts';
import { definition } from './testing/fixtures.ts';

const container: RunningContainer = { containerId: 'c1', ip: '172.17.0.2', startedAt: 0 };

/** Waits until the signal aborts (a step that never ends by itself). */
const untilAborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !condition(); i += 1) await tick();
  assert.ok(condition(), 'the condition was never reached');
}

/** Ports that record every call; each step can be scripted or made to block. */
function fakePorts(script: Partial<Ports> = {}, calls: string[] = [], startAt = 0) {
  const clock = { now: startAt };
  const sleeps: number[] = [];
  const ports: Ports = {
    prepare: async () => void calls.push('prepare'),
    startContainer: async () => {
      calls.push('start');
      return container;
    },
    health: async () => void calls.push('health'),
    routeIn: async () => void calls.push('routeIn'),
    routeOut: async () => void calls.push('routeOut'),
    waitExit: async (_c, signal) => {
      calls.push('wait');
      return untilAborted(signal).catch(() => null);
    },
    readOutput: async () => 'last words',
    removeContainer: async () => void calls.push('remove'),
    cleanup: async () => void calls.push('cleanup'),
    ranBefore: () => false,
    markRan: async () => void calls.push('markRan'),
    now: () => clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.now += ms;
    },
    log: () => undefined,
    ...script,
  };
  return { ports, calls, sleeps, clock };
}

describe('an instance', () => {
  it('goes preparing, starting, running and routes only after the health check', async () => {
    const { ports, calls } = fakePorts();
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'running');
    assert.deepEqual(calls, ['prepare', 'start', 'health', 'routeIn', 'markRan', 'wait']);
    assert.equal(instance.status().startedAt, 0);
    await instance.stop();
    assert.equal(instance.state, 'stopping');
    assert.deepEqual(calls.slice(-3), ['routeOut', 'routeOut', 'cleanup']);
  });

  /** A stop while it is in each step: nothing after that step runs, and everything is removed. */
  const steps: Array<{ name: string; block: Partial<Ports>; reached: string }> = [
    {
      name: 'preparing (download and unpack)',
      block: { prepare: async (_d, s) => untilAborted(s) },
      reached: 'preparing',
    },
    {
      name: 'creating and starting the container',
      block: { startContainer: async (_d, s) => untilAborted(s) },
      reached: 'starting',
    },
    {
      name: 'the health check',
      block: { health: async (_d, _c, s) => untilAborted(s) },
      reached: 'starting',
    },
    {
      name: 'loading the route',
      block: { routeIn: async (_d, _c, s) => untilAborted(s) },
      reached: 'starting',
    },
    { name: 'running', block: {}, reached: 'running' },
  ];
  const order = ['prepare', 'start', 'health', 'routeIn', 'markRan', 'wait'];
  for (const step of steps) {
    it(`a stop during ${step.name} cancels the rest and cleans up once`, async () => {
      const calls: string[] = [];
      const { ports } = fakePorts(
        Object.fromEntries(
          Object.entries(step.block).map(([name, fn]) => [
            name,
            (...args: unknown[]) => {
              const mark = {
                prepare: 'prepare',
                startContainer: 'start',
                health: 'health',
                routeIn: 'routeIn',
              }[name] as string;
              calls.push(mark);
              return (fn as (...a: unknown[]) => unknown)(...args);
            },
          ]),
        ),
        calls,
      );
      const instance = new Instance(definition(), ports);
      instance.start();
      await until(() => instance.state === step.reached && calls.length > 0);
      const blockedAt =
        step.name === 'running'
          ? 'wait'
          : ({
              'preparing (download and unpack)': 'prepare',
              'creating and starting the container': 'start',
              'the health check': 'health',
              'loading the route': 'routeIn',
            }[step.name] as string);
      await until(() => calls.includes(blockedAt));
      await instance.stop();
      const later = order.slice(order.indexOf(blockedAt) + 1);
      for (const call of later) assert.ok(!calls.includes(call), `${call} ran after the stop`);
      assert.equal(calls.filter((call) => call === 'cleanup').length, 1);
      assert.ok(calls.includes('routeOut'));
      assert.equal(instance.state, 'stopping');
      // A second stop changes nothing.
      await instance.stop();
      assert.equal(calls.filter((call) => call === 'cleanup').length, 1);
    });
  }

  it('a stop during the wait for a flapping app cancels the hold', async () => {
    const exits: Array<Exit | null> = [{ exitCode: 1 }, { exitCode: 1 }, { exitCode: 1 }];
    let hold = false;
    const calls: string[] = [];
    const { ports } = fakePorts(
      {
        waitExit: async (_c, signal, within) => {
          if (within !== undefined) {
            hold = true;
            return untilAborted(signal).catch(() => null);
          }
          calls.push('wait');
          return exits.shift() ?? untilAborted(signal).catch(() => null);
        },
      },
      calls,
    );
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => hold);
    await instance.stop();
    assert.equal(calls.filter((call) => call === 'routeIn').length, 3);
    assert.equal(calls.filter((call) => call === 'cleanup').length, 1);
  });

  it('a crash takes the route out and removes the container before it starts again, 1, 2, 4 s', async () => {
    const exits: Array<Exit | null> = [{ exitCode: 1 }, { exitCode: 2 }, { exitCode: 3 }];
    const { ports, calls, sleeps } = fakePorts({
      waitExit: async (_c, signal) => {
        calls.push('wait');
        return exits.length ? (exits.shift() as Exit) : untilAborted(signal).catch(() => null);
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => calls.filter((call) => call === 'start').length === 4);
    // After every exit: out, removed, and only then the next start.
    const text = calls.join(',');
    assert.match(text, /wait,routeOut,remove,prepare,start/);
    assert.ok(!/wait,prepare/.test(text));
    assert.deepEqual(sleeps.slice(0, 3), [1000, 2000, 4000]);
    assert.equal(instance.restarts, 3);
    assert.equal(instance.exitCode, 3);
    await instance.stop();
  });

  it('reports the last output only for the crash, and reads it before the container goes', async () => {
    let readBefore = false;
    const exits: Array<Exit | null> = [{ exitCode: 137 }];
    const { ports, calls } = fakePorts({
      waitExit: async (_c, signal) => {
        return exits.length ? (exits.shift() as Exit) : untilAborted(signal).catch(() => null);
      },
      readOutput: async () => {
        readBefore = !calls.includes('remove');
        return 'boom';
      },
      sleep: async (_ms, signal) => untilAborted(signal),
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'crashed');
    assert.equal(instance.output, 'boom');
    assert.equal(instance.exitCode, 137);
    assert.equal(readBefore, true);
    await instance.stop();
  });

  it('ten minutes running forgive the earlier crashes', async () => {
    const { ports, sleeps, clock } = fakePorts({});
    let round = 0;
    ports.waitExit = async (_c, signal) => {
      round += 1;
      if (round === 1 || round === 2) return { exitCode: 1 };
      if (round === 3) {
        clock.now += 10 * 60_000;
        return { exitCode: 1 };
      }
      return untilAborted(signal).catch(() => null);
    };
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => round === 4);
    // 1 s, 2 s, then (after ten minutes running) 1 s again, not 4.
    assert.deepEqual(sleeps.slice(0, 3), [1000, 2000, 1000]);
    await instance.stop();
  });

  it('after three crashes in ten minutes the route waits for a whole minute running', async () => {
    const holds: Array<number | undefined> = [];
    let round = 0;
    const { ports, calls } = fakePorts({
      waitExit: async (_c, signal, within) => {
        holds.push(within);
        round += 1;
        if (within === undefined && round <= 6) return { exitCode: 1 };
        if (within !== undefined) return untilAborted(signal).catch(() => null);
        return untilAborted(signal).catch(() => null);
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => holds.some((within) => within !== undefined));
    // The route was loaded three times (the starts before the third crash) and not for the 4th.
    assert.equal(calls.filter((call) => call === 'routeIn').length, 3);
    const within = holds.find((value) => value !== undefined) as number;
    assert.ok(within > 0 && within <= 60_000);
    await instance.stop();
  });

  it('a container that ends in the hold is a crash and never got its route', async () => {
    let round = 0;
    const { ports, calls } = fakePorts({
      waitExit: async (_c, signal, within) => {
        round += 1;
        if (within === undefined && round <= 6) return { exitCode: 1 };
        if (within !== undefined)
          return round < 9 ? { exitCode: 9 } : untilAborted(signal).catch(() => null);
        return untilAborted(signal).catch(() => null);
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.exitCode === 9);
    assert.equal(calls.filter((call) => call === 'routeIn').length, 3);
    await instance.stop();
  });

  it('is failed, and not tried again, when its artifact is wrong and it never ran', async () => {
    let prepares = 0;
    const { ports, calls } = fakePorts({
      prepare: async () => {
        prepares += 1;
        throw new AppFault('the artifact does not match its SHA-256');
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'failed');
    assert.match(instance.error ?? '', /SHA-256/);
    await tick();
    assert.equal(prepares, 1);
    await instance.stop();
    assert.equal(calls.filter((call) => call === 'cleanup').length, 1);
  });

  it('is failed when the health check never passes, with its container removed', async () => {
    const { ports, calls } = fakePorts({
      health: async () => {
        throw new AppFault('the app did not answer its health path in 60 seconds');
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'failed');
    assert.ok(calls.includes('remove'));
    assert.ok(!calls.includes('routeIn'));
    await instance.stop();
  });

  it('counts a fault as a crash, tried again, when that definition has been running once', async () => {
    let health = 0;
    const { ports } = fakePorts({
      ranBefore: () => true,
      health: async () => {
        health += 1;
        if (health === 1) throw new AppFault('slow start after a reboot');
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'running');
    assert.equal(health, 2);
    assert.equal(instance.restarts, 1);
    await instance.stop();
  });

  it('keeps preparing, with the reason, on a network or Docker error, and goes on', async () => {
    let attempts = 0;
    const { ports, sleeps } = fakePorts({
      prepare: async () => {
        attempts += 1;
        if (attempts <= 3) throw new Error(`the API answered 503`);
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'running');
    assert.deepEqual(sleeps.slice(0, 3), [1000, 2000, 4000]);
    assert.equal(instance.error, null);
    await instance.stop();
  });

  it('shows the reason while it waits to try again', async () => {
    const { ports } = fakePorts({
      prepare: async () => {
        throw new Error('the API answered 401');
      },
      sleep: async (_ms, signal) => untilAborted(signal),
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.error !== null);
    assert.equal(instance.state, 'preparing');
    assert.match(instance.error ?? '', /401/);
    await instance.stop();
  });

  it('an adopted app with its route loaded stays running and is not touched', async () => {
    const { ports, calls } = fakePorts();
    const instance = new Instance(definition(), ports, { container, routed: true });
    instance.start();
    await until(() => instance.state === 'running');
    assert.deepEqual(calls, ['markRan', 'wait']);
    await instance.detach();
    assert.ok(!calls.includes('cleanup'));
    assert.ok(!calls.includes('routeOut'));
  });

  it('an adopted app without its route goes on from the health check', async () => {
    const { ports, calls } = fakePorts();
    const instance = new Instance(definition(), ports, { container, routed: false });
    instance.start();
    await until(() => instance.state === 'running');
    assert.deepEqual(calls.slice(0, 3), ['health', 'routeIn', 'markRan']);
    assert.ok(!calls.includes('prepare') && !calls.includes('start'));
    await instance.stop();
  });

  it('keeps trying to stop while Docker does not answer, and never skips it', async () => {
    let failures = 2;
    const { ports, calls } = fakePorts({
      cleanup: async () => {
        calls.push('cleanup');
        if (failures-- > 0) throw new Error('Docker is down');
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'running');
    await instance.stop();
    assert.equal(calls.filter((call) => call === 'cleanup').length, 3);
  });

  it('keeps a live container when Caddy does not answer, and tries the route again', async () => {
    let failures = 2;
    const { ports, calls } = fakePorts({
      routeIn: async () => {
        calls.push('routeIn');
        if (failures-- > 0) throw new Error('Caddy is down');
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'running');
    assert.equal(calls.filter((call) => call === 'routeIn').length, 3);
    assert.equal(calls.filter((call) => call === 'start').length, 1);
    assert.ok(!calls.includes('remove') && !calls.includes('cleanup'), calls.join());
    await instance.stop();
  });

  it('keeps a live container when Docker fails during the check', async () => {
    let failures = 1;
    const { ports, calls } = fakePorts({
      health: async () => {
        calls.push('health');
        if (failures-- > 0) throw new Error('Docker is down');
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'running');
    assert.equal(calls.filter((call) => call === 'start').length, 1);
    assert.ok(!calls.includes('remove'), calls.join());
    await instance.stop();
  });

  it('a disk that cannot note the run does not cost the app its container', async () => {
    const { ports, calls } = fakePorts({
      markRan: async () => {
        throw new Error('no space left on device');
      },
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'running');
    assert.ok(!calls.includes('remove'), calls.join());
    await instance.stop();
  });

  it('says why it prepares again, on one line', async () => {
    const logs: string[] = [];
    let failures = 1;
    const { ports } = fakePorts({
      prepare: async () => {
        if (failures-- > 0) throw new Error('the API answered 503\nto the artifact');
      },
      log: (message) => void logs.push(message),
    });
    const instance = new Instance(definition(), ports);
    instance.start();
    await until(() => instance.state === 'running');
    assert.ok(
      logs.some((line) => /again in 1 s \(the API answered 503 to the artifact\)/.test(line)),
      logs.join('|'),
    );
    await instance.stop();
  });

  it('works with a different definition each time, never mixing them', () => {
    const other: Definition = definition({ id: '2b2b2b2b-2222-4222-8222-22222222bbbb' });
    assert.notEqual(new Instance(definition(), fakePorts().ports).definition.id, other.id);
  });
});
