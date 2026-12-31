import { request } from 'node:http';
import { AppFault, ContainerEnded } from './instance.ts';
import { APP, TIMING } from './limits.ts';

export interface HealthView {
  running: boolean;
  ip: string;
  startedAt: string;
  exitCode: number | null;
}

export interface HealthDeps {
  /** Docker's view of the container, read again at each step. */
  inspect: () => Promise<HealthView | null>;
  /** One request to the container's address; the status, or null when nothing answered. */
  probe: (ip: string) => Promise<number | null>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  now: () => number;
  signal: AbortSignal;
  /** The container as it was started: any other address or start time is another container. */
  expected?: { ip: string; startedAt: number };
}

/**
 * Step 4 of starting an app: its address is read again from Docker, the health path is asked every
 * 2 seconds, three answers between 200 and 399 in a row are needed within 60 seconds, and then the
 * same container must still be running at the same address. A container that ends meanwhile is a
 * crash (`ContainerEnded`); one that is alive but never answers well is the app's fault.
 */
/** Docker's view is of a container that is not the one we started (it came back elsewhere). */
function differs(view: HealthView, expected: HealthDeps['expected']): boolean {
  return (
    expected !== undefined &&
    (view.ip !== expected.ip || Date.parse(view.startedAt) !== expected.startedAt)
  );
}

export async function waitHealthy(deps: HealthDeps): Promise<void> {
  const deadline = deps.now() + TIMING.healthWithinMs;
  let streak = 0;
  let first: HealthView | null = null;
  for (;;) {
    deps.signal.throwIfAborted();
    const view = await deps.inspect();
    if (view === null) throw new ContainerEnded({ exitCode: null });
    if (!view.running) throw new ContainerEnded({ exitCode: view.exitCode });
    if (differs(view, deps.expected)) throw new ContainerEnded({ exitCode: null });
    first ??= view;
    const status = await deps.probe(view.ip);
    streak = status !== null && status >= 200 && status <= 399 ? streak + 1 : 0;
    if (streak >= TIMING.healthAnswersNeeded) break;
    if (deps.now() >= deadline)
      throw new AppFault('the app did not answer its health path in 60 seconds');
    await deps.sleep(TIMING.healthEveryMs, deps.signal);
  }
  const last = await deps.inspect();
  if (last === null) throw new ContainerEnded({ exitCode: null });
  if (!last.running) throw new ContainerEnded({ exitCode: last.exitCode });
  if (differs(last, deps.expected)) throw new ContainerEnded({ exitCode: null });
  if (last.ip !== first.ip || last.startedAt !== first.startedAt)
    throw new Error('the container changed address or restarted while it was checked');
}

/**
 * One health request. The path goes into the request line as it is, never joined into a URL: a
 * path like `//127.0.0.1:2019/` would otherwise name another host. Redirects are not followed, at
 * most 64 KB are read, and the whole request ends after 5 seconds.
 */
export function probeHealth(
  ip: string,
  host: string,
  path: string,
  options: { port?: number; timeoutMs?: number } = {},
): Promise<number | null> {
  return new Promise((resolve) => {
    let finished = false;
    const finish = (status: number | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      req.destroy();
      resolve(status);
    };
    const req = request(
      {
        host: ip,
        port: options.port ?? APP.port,
        method: 'GET',
        path,
        agent: false,
        headers: { Host: host, 'X-Forwarded-Proto': 'https', Connection: 'close' },
      },
      (res) => {
        const status = res.statusCode ?? null;
        let read = 0;
        res.on('data', (chunk: Buffer) => {
          read += chunk.length;
          if (read >= TIMING.healthReadBytes) finish(status);
        });
        res.on('end', () => finish(status));
        res.on('error', () => finish(null));
      },
    );
    const timer = setTimeout(() => finish(null), options.timeoutMs ?? TIMING.healthRequestMs);
    req.on('error', () => finish(null));
    req.end();
  });
}
