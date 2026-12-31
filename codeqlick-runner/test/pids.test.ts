import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, afterEach } from 'node:test';
import { rm } from 'node:fs/promises';
import { api, cgroupOf, folders, get, launch, made, read, ready } from './launch.ts';
import { docker, enabled, NO_SLICE, RUNTIME, until } from './support.ts';

/**
 * The limit of processes counts, under gVisor, the sandbox's own threads (architecture 8.5), so it
 * is measured with a real app before it is fixed. This runs the test app at several limits, makes
 * it work (requests, children), and prints the most processes its group ever held. The figure is
 * what `LIMITS.pids` is set from.
 */

afterEach(async () => {
  if (made.length) await docker('rm', '-f', ...made.splice(0)).catch(() => undefined);
});
after(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

describe('processes under the runtime', { skip: !enabled && 'set CQ_IT=1 (needs Docker)' }, () => {
  it('measures what a real app holds', { timeout: 280_000 }, async () => {
    void api;
    const rows: string[] = [];
    // A generous limit first: what the app and its sandbox use when nothing stops them.
    const launched = await launch({ pids: 1024 });
    await ready(launched);
    // Load: a hundred requests at once, then thirty children.
    await Promise.all(Array.from({ length: 100 }, () => get(launched.ip, '/health')));
    await get(launched.ip, '/spawn?n=30');
    await new Promise((resolve) => setTimeout(resolve, 500));
    let current = 'n/a';
    let peak = 'n/a';
    if (!NO_SLICE) {
      const group = await cgroupOf(launched.id);
      current = await read(join(group, 'pids.current'));
      peak = await read(join(group, 'pids.peak')).catch(() => 'n/a');
    }
    rows.push(`runtime ${RUNTIME}: at rest after load pids.current=${current} pids.peak=${peak}`);
    console.log(`PIDS_MEASURED ${rows.join(' | ')}`);

    // Whether it starts and works at each limit.
    const outcomes: Record<number, string> = {};
    for (const limit of [32, 64, 128, 256]) {
      const small = await launch({ pids: limit });
      const worked = await until(
        `a limit of ${limit}`,
        async () => (await get(small.ip, '/health').catch(() => '')) === 'health',
        20_000,
      ).then(
        () => 'works',
        () => 'does not start',
      );
      outcomes[limit] = worked;
      await docker('rm', '-f', small.id).catch(() => undefined);
    }
    console.log(`PIDS_LIMITS ${JSON.stringify(outcomes)}`);
    assert.equal(outcomes[256], 'works');
  });
});
