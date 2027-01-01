import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, describe, it } from 'node:test';
import { probeHealth, waitHealthy, type HealthView } from './health.ts';
import { AppFault, ContainerEnded } from './instance.ts';

const running = (over: Partial<HealthView> = {}): HealthView => ({
  running: true,
  ip: '172.17.0.2',
  startedAt: 't0',
  exitCode: null,
  ...over,
});

function deps(statuses: Array<number | null>, views: Array<HealthView | null> = []) {
  const clock = { now: 0 };
  const probes: string[] = [];
  const signal = new AbortController().signal;
  return {
    clock,
    probes,
    base: {
      signal,
      now: () => clock.now,
      sleep: async (ms: number) => void (clock.now += ms),
      inspect: async () =>
        views.length ? ((views.length > 1 ? views.shift() : views[0]) ?? null) : running(),
      probe: async (ip: string) => {
        probes.push(ip);
        return statuses.length > 1 ? (statuses.shift() as number | null) : (statuses[0] ?? null);
      },
    },
  };
}

describe('the health check', () => {
  it('a container back at another address or another start time is not the one that was started', async () => {
    const at = '2026-12-31T00:00:00.000Z';
    const expected = { ip: '172.17.0.2', startedAt: Date.parse(at) };
    const { base } = deps([200], [running({ startedAt: at })]);
    await waitHealthy({ ...base, expected });
    for (const other of [
      running({ startedAt: at, ip: '172.17.0.9' }),
      running({ startedAt: '2026-12-31T00:05:00.000Z' }),
    ]) {
      const { base: again } = deps([200], [other]);
      await assert.rejects(waitHealthy({ ...again, expected }), ContainerEnded);
    }
  });

  it('needs three answers between 200 and 399 in a row', async () => {
    const { base, probes } = deps([200, 302, 399]);
    await waitHealthy(base);
    assert.equal(probes.length, 3);
  });

  it('starts counting again after a bad answer', async () => {
    const { base, probes } = deps([200, 200, 500, 200, 200, 200]);
    await waitHealthy(base);
    assert.equal(probes.length, 6);
  });

  it('treats 199 and 400 as bad answers and no answer as one', async () => {
    const { base } = deps([199, 400, null, 404], []);
    await assert.rejects(waitHealthy(base), AppFault);
  });

  it('is the app that is at fault when it does not answer well in 60 seconds', async () => {
    const { base, clock, probes } = deps([503]);
    await assert.rejects(waitHealthy(base), (error: unknown) => {
      assert.ok(error instanceof AppFault);
      assert.match(error.message, /60 seconds/);
      return true;
    });
    assert.ok(clock.now >= 60_000 && clock.now <= 62_000);
    assert.equal(probes.length, 31);
  });

  it('is a crash, not the app at fault, when the container ends meanwhile', async () => {
    const { base } = deps([503], [running(), running({ running: false, exitCode: 1 })]);
    await assert.rejects(waitHealthy(base), (error: unknown) => {
      assert.ok(error instanceof ContainerEnded);
      assert.equal(error.exit.exitCode, 1);
      return true;
    });
  });

  it('is a crash when the container is gone', async () => {
    const { base } = deps([200], [null]);
    await assert.rejects(waitHealthy(base), ContainerEnded);
  });

  it('asks again where Docker says the container is, at each step', async () => {
    const { base, probes } = deps(
      [200],
      [running({ ip: '172.17.0.2' }), running({ ip: '172.17.0.3' }), running({ ip: '172.17.0.3' })],
    );
    await assert.rejects(waitHealthy(base), /changed address/);
    assert.deepEqual(probes.slice(0, 2), ['172.17.0.2', '172.17.0.3']);
  });

  it('afterwards the same container must still be running at the same address', async () => {
    const good = running();
    const { base } = deps([200], [good, good, good, running({ running: false, exitCode: 7 })]);
    await assert.rejects(waitHealthy(base), (error: unknown) => {
      assert.ok(error instanceof ContainerEnded);
      assert.equal(error.exit.exitCode, 7);
      return true;
    });
    const again = deps([200], [good, good, good, running({ startedAt: 't1' })]);
    await assert.rejects(waitHealthy(again.base), /restarted/);
  });

  it('stops at once when it is cancelled', async () => {
    const { base } = deps([503]);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(waitHealthy({ ...base, signal: controller.signal }), /abort/i);
  });
});

describe('one health request', () => {
  const servers: Server[] = [];
  after(() =>
    servers.forEach((server) => {
      server.closeAllConnections();
      server.close();
    }),
  );

  async function serve(handler: Parameters<typeof createServer>[1]): Promise<number> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as { port: number }).port;
  }

  it('sends the app host, X-Forwarded-Proto and the path exactly as it is', async () => {
    let seen: { host?: string; proto?: string; url?: string } = {};
    const port = await serve((req, res) => {
      seen = {
        host: req.headers.host,
        proto: req.headers['x-forwarded-proto'] as string,
        url: req.url,
      };
      res.end('ok');
    });
    assert.equal(
      await probeHealth('127.0.0.1', 'my.example.com', '//127.0.0.1:2019/x?a=1', { port }),
      200,
    );
    assert.deepEqual(seen, {
      host: 'my.example.com',
      proto: 'https',
      url: '//127.0.0.1:2019/x?a=1',
    });
  });

  it('does not follow redirects', async () => {
    let requests = 0;
    const port = await serve((_req, res) => {
      requests += 1;
      res.writeHead(302, { Location: '/elsewhere' }).end();
    });
    assert.equal(await probeHealth('127.0.0.1', 'a.example.com', '/', { port }), 302);
    assert.equal(requests, 1);
  });

  it('reads at most 64 KB of a body that never ends', async () => {
    const port = await serve((_req, res) => {
      res.writeHead(200);
      const timer = setInterval(() => res.write(Buffer.alloc(16 * 1024)), 1);
      res.on('close', () => clearInterval(timer));
    });
    assert.equal(await probeHealth('127.0.0.1', 'a.example.com', '/', { port }), 200);
  });

  it('ends after its time when nothing answers, and when nothing listens', async () => {
    const port = await serve(() => undefined);
    const started = Date.now();
    assert.equal(
      await probeHealth('127.0.0.1', 'a.example.com', '/', { port, timeoutMs: 200 }),
      null,
    );
    assert.ok(Date.now() - started < 2000);
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const free = (closed.address() as { port: number }).port;
    await new Promise((resolve) => closed.close(resolve));
    assert.equal(await probeHealth('127.0.0.1', 'a.example.com', '/', { port: free }), null);
  });
});
