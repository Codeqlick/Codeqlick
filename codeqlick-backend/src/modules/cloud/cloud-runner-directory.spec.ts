import { describe, expect, it, vi } from 'vitest';
import { CloudRunnerDirectory, DIRECTORY_TTL_MS } from './cloud-runner-directory.js';
import type { CloudRunnersRepository } from './cloud-runners.repository.js';

type Row = { id: string; tokenHash: string; address: string };
const row = (tokenHash: string): Row => ({ id: 'r1', tokenHash, address: '10.0.0.2' });

describe('CloudRunnerDirectory', () => {
  it('reads again after a change even when a read was under way that the call joined', async () => {
    let rows = [row('old')];
    const gates: Array<() => void> = [];
    const trusted = vi.fn(async () => {
      const snapshot = rows; // what the read sees at its start
      await new Promise<void>((resolve) => gates.push(resolve));
      return snapshot;
    });
    const directory = new CloudRunnerDirectory({ trusted } as unknown as CloudRunnersRepository);
    const first = directory.find('new'); // starts a read of the old rows
    await Promise.resolve();
    rows = [row('new')]; // the administrator's write ends...
    directory.invalidate(); // ...and the directory is told
    const joined = directory.find('new'); // a call that joins the read under way
    gates.shift()?.();
    await vi.waitFor(() => expect(trusted).toHaveBeenCalledTimes(2));
    gates.shift()?.();
    expect((await joined)?.tokenHash).toBe('new');
    expect((await first)?.tokenHash).toBe('new');
    expect(await directory.find('old')).toBeUndefined();
  });

  it('keeps the list for the expiry and no longer', async () => {
    const trusted = vi.fn(() => Promise.resolve([row('a')]));
    const directory = new CloudRunnerDirectory({ trusted } as unknown as CloudRunnersRepository);
    await directory.find('a', 0);
    await directory.find('a', DIRECTORY_TTL_MS - 1);
    expect(trusted).toHaveBeenCalledTimes(1);
    await directory.find('a', DIRECTORY_TTL_MS);
    expect(trusted).toHaveBeenCalledTimes(2);
  });
});
