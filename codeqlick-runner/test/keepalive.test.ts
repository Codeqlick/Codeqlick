import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createServer as createTcp, type Server as Tcp, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildConfig, CaddyAdmin } from '../src/caddy.ts';
import { enabled, freePort, RealCaddy, sleep } from './support.ts';

/**
 * A sandbox that dies without closing its connections: Caddy's idle connection to it survives,
 * and Go's transport would retry a GET on a new one to the same address, answered by whichever
 * app has it by then. Port 3000 on the loopback stands for the app's address.
 */

let dir = '';
let caddy: RealCaddy;
let admin: CaddyAdmin;
let options: Parameters<typeof buildConfig>[1];

before(async () => {
  if (!enabled) return;
  dir = await mkdtemp(join(tmpdir(), 'cq-keepalive-'));
  caddy = new RealCaddy(dir, await freePort(), await freePort());
  await caddy.start();
  const url = `http://127.0.0.1:${caddy.adminPort}`;
  admin = new CaddyAdmin(url);
  options = { address: '127.0.0.1', port: caddy.port, trustedProxy: '127.0.0.1', admin: url };
});
after(async () => {
  if (!enabled) return;
  await caddy.kill();
  await rm(dir, { recursive: true, force: true });
});

const listen = (server: Server | Tcp, port: number) =>
  new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });

describe('connections to the apps', { skip: !enabled && 'set CQ_IT=1 (needs Caddy)' }, () => {
  it('never reaches another app through a connection the dead one left open', async () => {
    // The old app: an HTTP server behind a TCP front that can go silent without closing.
    const old = createServer((_request, response) => response.end('old app'));
    await listen(old, 0);
    const oldPort = (old.address() as { port: number }).port;
    const sockets = new Set<Socket>();
    const front = createTcp((client) => {
      sockets.add(client);
      const back = new (client.constructor as typeof Socket)();
      back.connect(oldPort, '127.0.0.1');
      client.pipe(back);
      back.pipe(client);
      client.on('error', () => undefined);
      back.on('error', () => undefined);
    });
    await listen(front, 3000);
    await admin.load(buildConfig([{ host: 'a.test', ip: '127.0.0.1' }], options));
    for (let i = 0; i < 3; i += 1)
      assert.equal((await caddy.get('a.test', '/', 3000, true)).body, 'old app');

    // It dies: nothing listens any more, and what was open stays silent.
    front.close();
    await sleep(50);
    for (const socket of sockets) {
      socket.unpipe();
      socket.on('data', () => undefined);
    }
    // A request is on its way when it happens...
    const inFlight = caddy.get('a.test', '/', 15_000, true).catch(() => ({ status: 0, body: '' }));
    await sleep(500);
    // ...the route goes out, another app gets the address, and the old sockets are reset.
    await admin.load(buildConfig([{ host: 'a.test', ip: null }], options));
    const other = createServer((_request, response) => response.end('another app'));
    await listen(other, 3000);
    for (const socket of sockets) socket.resetAndDestroy();
    const answer = await inFlight;
    assert.notEqual(answer.body, 'another app', `status ${answer.status}`);
    for (let i = 0; i < 20; i += 1) {
      assert.notEqual((await caddy.get('a.test')).body, 'another app');
      await sleep(100);
    }
    other.close();
    old.close();
  });
});
