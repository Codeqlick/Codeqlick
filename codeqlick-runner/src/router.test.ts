import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildConfig, type Route } from './caddy.ts';
import { Router } from './router.ts';

const options = {
  address: '10.99.0.2',
  port: 8080,
  trustedProxy: '10.99.0.1',
  admin: 'http://127.0.0.1:2019',
};

class FakeCaddy {
  config: unknown = null;
  loads = 0;
  down = false;
  async loaded(): Promise<unknown> {
    if (this.down) throw new Error('Caddy is down');
    return structuredClone(this.config);
  }
  async load(config: unknown): Promise<void> {
    if (this.down) throw new Error('Caddy is down');
    this.config = structuredClone(config);
    this.loads += 1;
  }
}

function setup() {
  const caddy = new FakeCaddy();
  const state = { routes: [] as Route[], now: 1_000_000, sleeps: [] as number[] };
  const router = new Router({
    admin: caddy,
    options,
    routes: () => state.routes,
    now: () => state.now,
    sleep: async (ms) => {
      state.sleeps.push(ms);
      state.now += ms;
    },
  });
  return { caddy, state, router };
}

describe('the router', () => {
  it('gathers changes into at most one load every 5 seconds', async () => {
    const { caddy, state, router } = setup();
    await router.apply(false);
    assert.equal(caddy.loads, 1);
    // Three changes in the same window are one load, after the wait that is left.
    state.now += 1000;
    state.routes = [{ host: 'a.example.com', ip: '172.17.0.2' }];
    const first = router.apply(false);
    const second = router.apply(false);
    state.routes = [
      { host: 'a.example.com', ip: '172.17.0.2' },
      { host: 'b.example.com', ip: '172.17.0.3' },
    ];
    const third = router.apply(false);
    await Promise.all([first, second, third]);
    assert.equal(caddy.loads, 2);
    assert.deepEqual(state.sleeps, [4000]);
    assert.equal(JSON.stringify(caddy.config).includes('172.17.0.3'), true);
  });

  it('does not wait for a route going out', async () => {
    const { caddy, state, router } = setup();
    state.routes = [{ host: 'a.example.com', ip: '172.17.0.2' }];
    await router.apply(false);
    state.routes = [{ host: 'a.example.com', ip: null }];
    await router.apply(true);
    assert.equal(caddy.loads, 2);
    assert.deepEqual(state.sleeps, []);
    assert.equal(JSON.stringify(caddy.config).includes('172.17.0.2'), false);
  });

  it('reads every load back and fails when Caddy does not hold it', async () => {
    const { caddy, router } = setup();
    caddy.load = async () => undefined;
    await assert.rejects(router.apply(true), /does not hold/);
    assert.match(router.error ?? '', /does not hold/);
  });

  it('reconciles: same when Caddy holds it, a load when it restarted', async () => {
    const { caddy, state, router } = setup();
    state.routes = [{ host: 'a.example.com', ip: '172.17.0.2' }];
    await router.apply(false);
    assert.equal(await router.reconcile(), 'same');
    // Caddy restarted and went back to the file it starts from.
    caddy.config = { apps: {} };
    state.now += 5000;
    assert.equal(await router.reconcile(), 'scheduled');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(caddy.loads, 2);
    assert.equal(await router.reconcile(), 'same');
  });

  it('reports Caddy being down as its error and recovers', async () => {
    const { caddy, router } = setup();
    caddy.down = true;
    await router.reconcile();
    assert.match(router.error ?? '', /down/);
    caddy.down = false;
    await router.apply(true);
    assert.equal(router.error, null);
  });

  it('takes out the routes that break the address rule, and only those', async () => {
    const { caddy, state, router } = setup();
    // Caddy holds routes to two addresses; only the first is held by its own container.
    caddy.config = buildConfig(
      [
        { host: 'a.example.com', ip: '172.17.0.2' },
        { host: 'b.example.com', ip: '172.17.0.3' },
      ],
      options,
    );
    state.routes = [
      { host: 'a.example.com', ip: '172.17.0.2' },
      { host: 'b.example.com', ip: null },
    ];
    await router.ensureSound((host, ip) => host === 'a.example.com' && ip === '172.17.0.2');
    assert.equal(caddy.loads, 1);
    const text = JSON.stringify(caddy.config);
    assert.ok(text.includes('172.17.0.2') && !text.includes('172.17.0.3'));
    // Nothing to take out: no load.
    await router.ensureSound((host, ip) => host === 'a.example.com' && ip === '172.17.0.2');
    assert.equal(caddy.loads, 1);
  });

  it('waits after the runner started and after a route went out', async () => {
    const { state, router } = setup();
    state.routes = [{ host: 'a.example.com', ip: '172.17.0.2' }];
    // Just started: requests of the runner before may still be dialling.
    await router.ensureSound(() => true);
    assert.deepEqual(state.sleeps, [3000]);
    await router.apply(true);
    state.sleeps.length = 0;
    await router.ensureSound(() => true);
    assert.deepEqual(state.sleeps, []);
    state.routes = [{ host: 'a.example.com', ip: null }];
    await router.apply(true);
    assert.ok(router.removedRecently('172.17.0.2'));
    state.now += 1000;
    await router.ensureSound(() => false);
    assert.deepEqual(state.sleeps, [2000]);
    assert.ok(!router.removedRecently('172.17.0.2'));
    state.sleeps.length = 0;
    await router.ensureSound(() => false);
    assert.deepEqual(state.sleeps, []);
  });

  it('takes a removal from what Caddy really held, not from the table', async () => {
    const { caddy, state, router } = setup();
    state.now += 10_000;
    // Caddy holds a route our table never had (a runner before this one loaded it).
    caddy.config = buildConfig([{ host: 'old.example.com', ip: '172.17.0.9' }], options);
    state.routes = [{ host: 'new.example.com', ip: null }];
    await router.apply(true);
    assert.ok(router.removedRecently('172.17.0.9'));
    state.sleeps.length = 0;
    await router.ensureSound(() => false);
    assert.deepEqual(state.sleeps, [3000]);
  });

  it('checks again after the wait: a route that came meanwhile goes out before it ends', async () => {
    const { caddy, state, router } = setup();
    state.now += 10_000;
    state.routes = [{ host: 'a.example.com', ip: '172.17.0.4' }];
    await router.apply(true);
    state.routes = [
      { host: 'a.example.com', ip: '172.17.0.4' },
      { host: 'b.example.com', ip: null },
    ];
    // Something else went out a moment ago, so the pass has to wait.
    caddy.config = buildConfig(
      [
        { host: 'a.example.com', ip: '172.17.0.4' },
        { host: 'b.example.com', ip: '172.17.0.5' },
      ],
      options,
    );
    await router.apply(true);
    state.sleeps.length = 0;
    // During the wait the container behind the route turns out to be gone.
    const slept = state.sleeps;
    await router.ensureSound(
      (host) => host === 'a.example.com' && slept.length === 0,
      async () => {
        if (slept.length > 0) state.routes = [{ host: 'a.example.com', ip: null }];
      },
    );
    assert.ok(!JSON.stringify(caddy.config).includes('172.17.0.4'));
    assert.deepEqual(state.sleeps, [3000, 3000]);
  });

  it('a route to an address another host holds is also taken out', async () => {
    const { caddy, state, router } = setup();
    caddy.config = buildConfig([{ host: 'a.example.com', ip: '172.17.0.2' }], options);
    state.routes = [];
    await router.ensureSound(() => false);
    assert.equal(JSON.stringify(caddy.config).includes('172.17.0.2'), false);
  });

  it('gives up when Caddy keeps a route it was told to drop', async () => {
    const { caddy, state, router } = setup();
    caddy.config = buildConfig([{ host: 'a.example.com', ip: '172.17.0.2' }], options);
    state.routes = [{ host: 'a.example.com', ip: '172.17.0.2' }];
    await assert.rejects(
      router.ensureSound(() => false),
      /still has a route/,
    );
  });
});
