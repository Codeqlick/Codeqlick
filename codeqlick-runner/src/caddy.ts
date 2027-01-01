import { request } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { APP } from './limits.ts';

/**
 * Caddy's whole configuration, built by the runner and loaded in one step through the admin API
 * (architecture 8.5, "Caddy"). Nothing here is read from the Caddyfile Caddy starts from: that
 * file is only where it starts, and the first load replaces it.
 */

export interface Route {
  host: string;
  /** The container's address, or null while the app is not running (a 503). */
  ip: string | null;
}

export interface CaddyOptions {
  /** The guest's own address and port: the only listener. */
  address: string;
  port: number;
  /** The host's end of the bridge, the only address trusted for X-Forwarded-*. */
  trustedProxy: string;
  admin: string;
}

/** Closes WebSockets that were open before a load only after this: a change must not cut everyone's. */
export const STREAM_CLOSE_DELAY = '12h';
export const GRACE_PERIOD = '5m';
/**
 * A request that was dialling a container's address when the container died hangs on the dead
 * address, and would be answered by the next container to get it. The dial is cut off here, and
 * the runner starts nothing for a little longer than that after a route goes out.
 */
export const DIAL_TIMEOUT = '2s';
/**
 * No connection to an app is kept open: an idle one survives a sandbox that dies without closing
 * it, and Go's transport retries a GET on a new connection to the same address, which by then may
 * be another app's. Every request opens its own.
 */
export const KEEP_ALIVE = { enabled: false };

function adminListen(admin: string): string {
  const url = new URL(admin);
  return `${url.hostname}:${url.port || '2019'}`;
}

/** The configuration, as a plain object (also what `GET /config/` is compared with). */
export function buildConfig(routes: readonly Route[], options: CaddyOptions): unknown {
  const sorted = [...routes].sort((a, b) => (a.host < b.host ? -1 : a.host > b.host ? 1 : 0));
  const perApp = sorted.map((route) => ({
    match: [{ host: [route.host] }],
    handle:
      route.ip === null
        ? [
            {
              handler: 'static_response',
              status_code: 503,
              headers: { 'Retry-After': ['5'] },
              body: 'This app is not running.',
            },
          ]
        : [
            {
              handler: 'reverse_proxy',
              upstreams: [{ dial: `${route.ip}:${APP.port}` }],
              transport: {
                protocol: 'http',
                dial_timeout: DIAL_TIMEOUT,
                keep_alive: KEEP_ALIVE,
              },
              stream_close_delay: STREAM_CLOSE_DELAY,
            },
          ],
    terminal: true,
  }));
  return {
    admin: { listen: adminListen(options.admin) },
    apps: {
      http: {
        grace_period: GRACE_PERIOD,
        servers: {
          runner: {
            listen: [`${options.address}:${options.port}`],
            automatic_https: { disable: true },
            trusted_proxies: { source: 'static', ranges: [`${options.trustedProxy}/32`] },
            routes: [
              // The machine's own check, only on the machine's own address, so it never hides a
              // path of an app.
              {
                match: [{ host: [options.address], path: ['/__cq_runner'] }],
                handle: [{ handler: 'static_response', status_code: 200, body: 'ok' }],
                terminal: true,
              },
              ...perApp,
              {
                handle: [
                  { handler: 'static_response', status_code: 404, body: 'No app is running here.' },
                ],
                terminal: true,
              },
            ],
          },
        },
      },
    },
  };
}

/** The same configuration, however it was written: parsed, with objects' keys in any order. */
export function sameConfig(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(sortKeys(a), sortKeys(b));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort())
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

/** The routes a loaded configuration points apps' hosts at (what the address rule looks at). */
export function loadedRoutes(config: unknown): Array<{ host: string; dial: string }> {
  const found: Array<{ host: string; dial: string }> = [];
  const servers = (config as { apps?: { http?: { servers?: Record<string, unknown> } } } | null)
    ?.apps?.http?.servers;
  if (!servers || typeof servers !== 'object') return found;
  for (const server of Object.values(servers)) {
    const routes = (server as { routes?: unknown[] } | null)?.routes;
    if (!Array.isArray(routes)) continue;
    for (const route of routes) {
      const entry = route as {
        match?: Array<{ host?: string[] }>;
        handle?: Array<{ handler?: string; upstreams?: Array<{ dial?: string }> }>;
      };
      const hosts = (entry.match ?? []).flatMap((match) => match.host ?? []);
      const dials = (entry.handle ?? [])
        .filter((handler) => handler.handler === 'reverse_proxy')
        .flatMap((handler) => (handler.upstreams ?? []).map((up) => up.dial ?? ''));
      for (const dial of dials) {
        // A route with no host matcher or several is not ours: it is reported with no host, so
        // the address rule takes it out like any other it cannot account for.
        found.push({ host: hosts.length === 1 ? (hosts[0] as string) : '', dial });
      }
    }
  }
  return found;
}

export class CaddyError extends Error {}

/** Caddy's admin API, on localhost. */
export class CaddyAdmin {
  readonly base: URL;
  constructor(admin: string) {
    this.base = new URL(admin);
  }

  private call(
    method: string,
    path: string,
    body?: string,
  ): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: this.base.hostname,
          port: this.base.port || 2019,
          path,
          method,
          agent: false,
          timeout: 15_000,
          headers: {
            // Caddy checks the Origin/Host of admin requests; ours is its own address.
            ...(body === undefined
              ? {}
              : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            // The loaded configuration is ours and small; more than this is not.
            if (size > 8 * 1024 * 1024) res.destroy(new CaddyError('Caddy answered too much'));
            else chunks.push(chunk);
          });
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }),
          );
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new CaddyError('Caddy did not answer in time')));
      req.on('error', (error) =>
        reject(error instanceof CaddyError ? error : new CaddyError(`Caddy: ${error.message}`)),
      );
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  async loaded(): Promise<unknown> {
    const reply = await this.call('GET', '/config/');
    if (reply.status !== 200)
      throw new CaddyError(`Caddy answered ${reply.status} to GET /config/`);
    try {
      return JSON.parse(reply.text) as unknown;
    } catch {
      throw new CaddyError('Caddy sent a configuration that is not JSON');
    }
  }

  async load(config: unknown): Promise<void> {
    const reply = await this.call('POST', '/load', JSON.stringify(config));
    if (reply.status !== 200)
      throw new CaddyError(
        `Caddy refused the configuration: ${reply.status} ${reply.text.slice(0, 200)}`,
      );
  }
}
