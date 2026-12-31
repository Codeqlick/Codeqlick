import { createHash } from 'node:crypto';
import { type Definition, parseAnswer } from './list.ts';
import { LIMITS, TIMING } from './limits.ts';
import { AppFault } from './instance.ts';

/**
 * `401` (the token is not trusted any more) or `429` (too many failed calls) count as no API: the
 * runner tries once a minute and goes on meanwhile.
 */
export class Unauthorized extends Error {
  constructor(status = 401) {
    super(`the API does not accept the runner (${status})`);
  }
}

export interface Report {
  version: string;
  startedAt: string;
  memoryFreeMb: number;
  diskFreeMb: number;
  error: string | null;
  instances: Array<{
    id: string;
    state: string;
    restarts: number;
    startedAt: string | null;
    memoryBytes: number | null;
    exitCode: number | null;
    error: string | null;
    output: string | null;
  }>;
}

export class Api {
  private readonly base: string;
  private readonly token: string;

  constructor(base: string, token: string) {
    this.base = base;
    this.token = token;
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.token}` };
  }

  /** `POST /cloud/runner/sync`: the state, and the whole list that should exist. */
  async sync(report: Report, signal?: AbortSignal): Promise<Definition[]> {
    const response = await fetch(`${this.base}/cloud/runner/sync`, {
      method: 'POST',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
      redirect: 'error',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(TIMING.syncRequestMs)])
        : AbortSignal.timeout(TIMING.syncRequestMs),
    });
    if (response.status === 401 || response.status === 429) {
      await response.body?.cancel();
      throw new Unauthorized(response.status);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`the API answered ${response.status} to the sync`);
    }
    const announced = Number(response.headers.get('content-length') ?? '0');
    if (announced > LIMITS.answerBytes) {
      await response.body?.cancel();
      throw new Error('the API announced an answer over 1 MB');
    }
    // Read at most 1 MB; past it the answer is refused as a whole.
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > LIMITS.answerBytes) throw new Error('the API answer is over 1 MB');
      chunks.push(chunk);
    }
    return parseAnswer(Buffer.concat(chunks).toString('utf8'));
  }

  /**
   * `GET /cloud/runner/instances/:id/artifact` into `file`, checking the SHA-256 and the size
   * announced by the list. Past the announced size, or a complete download with another hash, is
   * the artifact's fault; a download cut short, or any other answer, is the network's.
   */
  async download(
    id: string,
    announced: { sha256: string; bytes: number },
    open: () => Promise<{ write(chunk: Uint8Array): Promise<void> }>,
    signal: AbortSignal,
  ): Promise<void> {
    const response = await fetch(`${this.base}/cloud/runner/instances/${id}/artifact`, {
      headers: this.headers(),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMING.downloadMs)]),
    });
    if (response.status === 401) {
      await response.body?.cancel();
      throw new Unauthorized();
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`the API answered ${response.status} to the artifact download`);
    }
    const length = response.headers.get('content-length');
    if (length !== null && Number(length) > announced.bytes) {
      await response.body.cancel();
      throw new AppFault('the artifact is larger than announced');
    }
    const hash = createHash('sha256');
    const out = await open();
    let received = 0;
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > announced.bytes) throw new AppFault('the artifact is larger than announced');
      hash.update(chunk);
      await out.write(chunk);
    }
    // Fewer bytes than announced is a download that was cut: the network's, never the artifact's.
    if (received < announced.bytes)
      throw new Error(`the download ended after ${received} of ${announced.bytes} bytes`);
    if (hash.digest('hex') !== announced.sha256)
      throw new AppFault('the artifact does not match its SHA-256');
  }
}
