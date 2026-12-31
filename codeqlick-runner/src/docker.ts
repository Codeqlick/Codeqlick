import { request } from 'node:http';

/**
 * Docker Engine's API on its local socket (not its command line: variables with line breaks must
 * work and appear in no list of processes). Only what the runner uses.
 */

const API_VERSION = 'v1.44';

export class DockerError extends Error {
  readonly status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

export interface ContainerState {
  Status: string;
  Running: boolean;
  OOMKilled: boolean;
  ExitCode: number;
  StartedAt: string;
  FinishedAt: string;
}

export interface ContainerInfo {
  Id: string;
  Name: string;
  Created: string;
  Config: { Labels: Record<string, string> | null; Image: string };
  State: ContainerState;
  HostConfig: {
    Memory: number;
    MemorySwap: number;
    NanoCpus: number;
    PidsLimit: number | null;
    Runtime: string;
    CgroupParent: string;
    ReadonlyRootfs: boolean;
    Init: boolean | null;
  };
  NetworkSettings: { Networks: Record<string, { IPAddress: string }> | null };
}

export interface ContainerSummary {
  Id: string;
  Names: string[];
  Labels: Record<string, string>;
  State: string;
}

export interface DockerInfo {
  Runtimes: Record<string, unknown>;
  CgroupDriver: string;
  CgroupVersion: string;
}

interface Call {
  json?: unknown;
  timeoutMs?: number;
  /** Stop reading after this many bytes (for logs); the rest is dropped. */
  maxBytes?: number;
  signal?: AbortSignal;
}

interface Reply {
  status: number;
  body: Buffer;
  truncated: boolean;
}

export class Docker {
  readonly socket: string;
  constructor(socket: string) {
    this.socket = socket;
  }

  private call(method: string, path: string, options: Call = {}): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const payload = options.json === undefined ? undefined : JSON.stringify(options.json);
      const req = request(
        {
          socketPath: this.socket,
          path: `/${API_VERSION}${path}`,
          method,
          agent: false,
          headers: payload
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
            : {},
          timeout: options.timeoutMs ?? 30_000,
          signal: options.signal,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          let truncated = false;
          res.on('data', (chunk: Buffer) => {
            if (options.maxBytes !== undefined && size + chunk.length > options.maxBytes) {
              chunks.push(chunk.subarray(0, options.maxBytes - size));
              size = options.maxBytes;
              truncated = true;
              res.destroy();
              return;
            }
            chunks.push(chunk);
            size += chunk.length;
          });
          const done = () =>
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), truncated });
          res.on('end', done);
          res.on('close', done);
          res.on('error', () => done());
        },
      );
      req.on('timeout', () => req.destroy(new DockerError('Docker did not answer in time')));
      req.on('error', (error) =>
        reject(error instanceof DockerError ? error : new DockerError(`Docker: ${error.message}`)),
      );
      if (payload) req.write(payload);
      req.end();
    });
  }

  private async json<T>(method: string, path: string, options?: Call): Promise<T> {
    const reply = await this.call(method, path, options);
    if (reply.status < 200 || reply.status >= 300) throw this.failure(method, path, reply);
    return (reply.body.length ? JSON.parse(reply.body.toString('utf8')) : {}) as T;
  }

  private failure(method: string, path: string, reply: Reply): DockerError {
    let message = reply.body.toString('utf8').slice(0, 300);
    try {
      message = (JSON.parse(message) as { message?: string }).message ?? message;
    } catch {
      /* not JSON */
    }
    return new DockerError(
      `${method} ${path.split('?')[0]}: ${reply.status} ${message}`,
      reply.status,
    );
  }

  async ping(): Promise<void> {
    const reply = await this.call('GET', '/_ping', { timeoutMs: 5_000 });
    if (reply.status !== 200) throw this.failure('GET', '/_ping', reply);
  }

  info(): Promise<DockerInfo> {
    return this.json('GET', '/info', { timeoutMs: 10_000 });
  }

  /** Containers of ours (by label), all states. */
  list(labelFilter: string): Promise<ContainerSummary[]> {
    const filters = encodeURIComponent(JSON.stringify({ label: [labelFilter] }));
    return this.json('GET', `/containers/json?all=true&filters=${filters}`, { timeoutMs: 15_000 });
  }

  async inspect(id: string): Promise<ContainerInfo | null> {
    const reply = await this.call('GET', `/containers/${encodeURIComponent(id)}/json`, {
      timeoutMs: 15_000,
    });
    if (reply.status === 404) return null;
    if (reply.status !== 200) throw this.failure('GET', '/containers/json', reply);
    return JSON.parse(reply.body.toString('utf8')) as ContainerInfo;
  }

  async imageExists(ref: string): Promise<boolean> {
    const reply = await this.call('GET', `/images/${encodeURI(ref)}/json`, { timeoutMs: 15_000 });
    if (reply.status === 404) return false;
    if (reply.status !== 200) throw this.failure('GET', '/images/json', reply);
    return true;
  }

  async pull(ref: string, signal?: AbortSignal): Promise<void> {
    const reply = await this.call('POST', `/images/create?fromImage=${encodeURIComponent(ref)}`, {
      timeoutMs: 10 * 60_000,
      signal,
    });
    if (reply.status !== 200) throw this.failure('POST', '/images/create', reply);
    // Errors of the pull itself come in the stream, as lines of JSON.
    for (const line of reply.body.toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line) as { error?: string };
        if (event.error) throw new DockerError(`pulling ${ref}: ${event.error}`);
      } catch (error) {
        if (error instanceof DockerError) throw error;
      }
    }
  }

  async create(name: string, spec: unknown): Promise<string> {
    const body = await this.json<{ Id: string }>(
      'POST',
      `/containers/create?name=${encodeURIComponent(name)}`,
      { json: spec, timeoutMs: 60_000 },
    );
    return body.Id;
  }

  async start(id: string): Promise<void> {
    const reply = await this.call('POST', `/containers/${id}/start`, { timeoutMs: 60_000 });
    if (reply.status !== 204 && reply.status !== 304)
      throw this.failure('POST', '/containers/start', reply);
  }

  /** SIGTERM, `seconds` seconds, SIGKILL. A container that is already gone is fine. */
  async stop(id: string, seconds: number): Promise<void> {
    const reply = await this.call('POST', `/containers/${id}/stop?t=${seconds}`, {
      timeoutMs: (seconds + 20) * 1000,
    });
    if (![204, 304, 404].includes(reply.status))
      throw this.failure('POST', '/containers/stop', reply);
  }

  async kill(id: string, signal: string): Promise<void> {
    const reply = await this.call('POST', `/containers/${id}/kill?signal=${signal}`);
    if (![204, 404, 409].includes(reply.status))
      throw this.failure('POST', '/containers/kill', reply);
  }

  async remove(id: string): Promise<void> {
    const reply = await this.call('DELETE', `/containers/${id}?force=true&v=true`, {
      timeoutMs: 60_000,
    });
    if (![204, 404].includes(reply.status)) throw this.failure('DELETE', '/containers', reply);
  }

  /** Memory in use, from Docker's stats of the container's group. */
  async memoryBytes(id: string): Promise<number | null> {
    const reply = await this.call('GET', `/containers/${id}/stats?stream=false&one-shot=true`, {
      timeoutMs: 10_000,
    });
    if (reply.status !== 200) return null;
    const stats = JSON.parse(reply.body.toString('utf8')) as {
      memory_stats?: { usage?: number; stats?: Record<string, number> };
    };
    const usage = stats.memory_stats?.usage;
    if (typeof usage !== 'number') return null;
    const cache =
      stats.memory_stats?.stats?.inactive_file ??
      stats.memory_stats?.stats?.total_inactive_file ??
      0;
    return Math.max(0, usage - cache);
  }

  /**
   * The last lines the container printed, never reading more than `maxBytes` at a time: it asks
   * for fewer lines until they fit.
   */
  async lastOutput(id: string, maxBytes: number): Promise<string> {
    let last = '';
    for (const tail of [100, 20, 4, 1]) {
      const reply = await this.call(
        'GET',
        `/containers/${id}/logs?stdout=true&stderr=true&tail=${tail}`,
        { timeoutMs: 15_000, maxBytes },
      );
      if (reply.status === 404) return '';
      if (reply.status !== 200) throw this.failure('GET', '/containers/logs', reply);
      last = demultiplex(reply.body);
      if (!reply.truncated) return last;
    }
    return last;
  }
}

/** Docker's stream of output: frames of an 8-byte header (stream, 3 zeros, size) and the bytes. */
export function demultiplex(buffer: Buffer): string {
  const parts: Buffer[] = [];
  let at = 0;
  while (at + 8 <= buffer.length) {
    const size = buffer.readUInt32BE(at + 4);
    const end = Math.min(buffer.length, at + 8 + size);
    parts.push(buffer.subarray(at + 8, end));
    at = end;
  }
  return Buffer.concat(parts).toString('utf8');
}
