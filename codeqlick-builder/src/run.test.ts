import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { run } from './run.ts';

test('gives the output and the exit code, and lets go of the signal', async () => {
  const { signal } = new AbortController();
  let output = '';
  const code = await run(process.execPath, ['-e', 'console.log("hi"); process.exit(3)'], {
    onOutput: (text) => (output += text),
    signal,
  });
  assert.equal(code, 3);
  assert.equal(output.trim(), 'hi');
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('stops at once when it was already aborted', { timeout: 10_000 }, async () => {
  const code = await run(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
    onOutput: () => undefined,
    signal: AbortSignal.abort(),
  });
  assert.notEqual(code, 0);
});

test(
  'stops a git fetch whose server never answers',
  { timeout: 20_000, skip: process.platform === 'win32' && 'no process groups on Windows' },
  async () => {
    let asked = () => {};
    const connected = new Promise<void>((resolve) => (asked = resolve));
    const server = createServer(() => asked());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const stop = new AbortController();
    try {
      const fetching = run('git', ['ls-remote', `http://127.0.0.1:${port}/a.git`], {
        onOutput: () => undefined,
        signal: stop.signal,
      });
      await connected;
      stop.abort();
      assert.notEqual(await fetching, 0);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  },
);
