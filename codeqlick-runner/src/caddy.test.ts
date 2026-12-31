import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildConfig,
  DIAL_TIMEOUT,
  GRACE_PERIOD,
  loadedRoutes,
  sameConfig,
  STREAM_CLOSE_DELAY,
} from './caddy.ts';

const options = {
  address: '10.99.0.2',
  port: 8080,
  trustedProxy: '10.99.0.1',
  admin: 'http://127.0.0.1:2019',
};

interface Server {
  listen: string[];
  automatic_https: unknown;
  trusted_proxies: unknown;
  routes: Array<{
    match?: Array<Record<string, string[]>>;
    handle: Array<Record<string, unknown>>;
  }>;
}
const server = (config: unknown) =>
  (config as { apps: { http: { servers: { runner: Server } } } }).apps.http.servers.runner;

describe('Caddy configuration', () => {
  it('has the one listener, trusts only the host, and keeps the admin API on localhost', () => {
    const config = buildConfig([], options) as {
      admin: { listen: string };
      apps: { http: { grace_period: string } };
    };
    assert.equal(config.admin.listen, '127.0.0.1:2019');
    assert.equal(config.apps.http.grace_period, GRACE_PERIOD);
    assert.equal(GRACE_PERIOD, '5m');
    assert.deepEqual(server(config).listen, ['10.99.0.2:8080']);
    assert.deepEqual(server(config).automatic_https, { disable: true });
    assert.deepEqual(server(config).trusted_proxies, {
      source: 'static',
      ranges: ['10.99.0.1/32'],
    });
  });

  it('answers 404 to any other host and /__cq_runner only on the machine address', () => {
    const { routes } = server(buildConfig([], options));
    assert.equal(routes.length, 2);
    assert.deepEqual(routes[0]?.match, [{ host: ['10.99.0.2'], path: ['/__cq_runner'] }]);
    assert.equal(routes[0]?.handle[0]?.status_code, 200);
    assert.equal(routes[1]?.match, undefined);
    assert.equal(routes[1]?.handle[0]?.status_code, 404);
  });

  it('sends a running app to its container and any other of the list to a 503', () => {
    const { routes } = server(
      buildConfig(
        [
          { host: 'b.example.com', ip: null },
          { host: 'a.example.com', ip: '172.17.0.5' },
        ],
        options,
      ),
    );
    // Sorted by host, between the check route and the 404.
    assert.deepEqual(routes[1]?.match, [{ host: ['a.example.com'] }]);
    assert.deepEqual(routes[1]?.handle[0], {
      handler: 'reverse_proxy',
      upstreams: [{ dial: '172.17.0.5:3000' }],
      transport: { protocol: 'http', dial_timeout: DIAL_TIMEOUT, keep_alive: { enabled: false } },
      stream_close_delay: STREAM_CLOSE_DELAY,
    });
    assert.equal(STREAM_CLOSE_DELAY, '12h');
    assert.equal(routes[2]?.handle[0]?.status_code, 503);
    assert.equal(routes[2]?.handle[0]?.handler, 'static_response');
    assert.equal(routes[3]?.handle[0]?.status_code, 404);
  });

  it('never lets an app host hide the machine route or the 404', () => {
    const { routes } = server(buildConfig([{ host: 'a.example.com', ip: '172.17.0.5' }], options));
    assert.deepEqual(routes[0]?.match, [{ host: ['10.99.0.2'], path: ['/__cq_runner'] }]);
    for (const route of routes.slice(1, -1)) assert.equal(route.match?.[0]?.path, undefined);
  });

  it('compares parsed JSON: key order and whitespace do not matter, content does', () => {
    const routes = [{ host: 'a.example.com', ip: '172.17.0.5' }];
    const config = buildConfig(routes, options);
    const reparsed = JSON.parse(JSON.stringify(config, null, 4)) as unknown;
    assert.equal(sameConfig(config, reparsed), true);
    const shuffled = JSON.parse(
      JSON.stringify(config, (_key, value: unknown) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).reverse())
          : value,
      ),
    ) as unknown;
    assert.equal(sameConfig(config, shuffled), true);
    assert.equal(
      sameConfig(config, buildConfig([{ host: 'a.example.com', ip: '172.17.0.6' }], options)),
      false,
    );
    assert.equal(sameConfig(config, buildConfig([], options)), false);
    assert.equal(sameConfig(config, null), false);
    assert.equal(sameConfig({ a: [1, 2] }, { a: [2, 1] }), false);
  });

  it('lists the routes a loaded configuration points hosts at', () => {
    const config = buildConfig(
      [
        { host: 'a.example.com', ip: '172.17.0.5' },
        { host: 'b.example.com', ip: null },
      ],
      options,
    );
    assert.deepEqual(loadedRoutes(config), [{ host: 'a.example.com', dial: '172.17.0.5:3000' }]);
    assert.deepEqual(loadedRoutes(null), []);
    assert.deepEqual(loadedRoutes({ apps: { http: { servers: { x: { routes: 'no' } } } } }), []);
    // A route of some other shape (no host, or two) counts, with no host, so it goes out.
    const odd = {
      apps: {
        http: {
          servers: {
            s: {
              routes: [
                { handle: [{ handler: 'reverse_proxy', upstreams: [{ dial: '1.2.3.4:3000' }] }] },
              ],
            },
          },
        },
      },
    };
    assert.deepEqual(loadedRoutes(odd), [{ host: '', dial: '1.2.3.4:3000' }]);
  });
});
