import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { describe, it } from 'node:test';
import { type Api, Unauthorized } from './api.ts';
import type { Definition } from './list.ts';
import type { Settings } from './settings.ts';
import type { Store } from './state.ts';
import type { Supervisor } from './supervisor.ts';
import { pause, SyncLoop } from './sync.ts';
import { definition, ID_B } from './testing/fixtures.ts';

function loop(options: { writeFails?: boolean; lists?: Definition[][] } = {}) {
  const held: Definition[][] = [];
  const reports: Array<{ error: string | null }> = [];
  const list = [definition()];
  const api = {
    sync: async (report: { error: string | null }) => {
      reports.push(report);
      return options.lists?.shift() ?? list;
    },
  } as unknown as Api;
  const supervisor = {
    retry: async () => undefined,
    hold: async (value: Definition[]) => void held.push(value),
    reconcileRoutes: async () => undefined,
    machineError: async () => null,
    instanceReports: async () => [],
  } as unknown as Supervisor;
  const store = {
    writeList: async () => {
      if (options.writeFails) throw new Error('no space left on device');
    },
  } as unknown as Store;
  const settings = {
    testOnly: [],
    workDir: tmpdirPath(),
    period: { syncMs: 5000 },
  } as unknown as Settings;
  return { loop: new SyncLoop(settings, api, supervisor, store), held, reports, list };
}

function tmpdirPath(): string {
  return process.platform === 'win32' ? 'C:\\' : '/';
}

describe('the sync loop', () => {
  it('holds the list, and so obeys a stop, even when the disk is full', async () => {
    const { loop: sync, held, reports, list } = loop({ writeFails: true });
    const error = console.error;
    console.error = () => undefined;
    try {
      await sync.tick();
      await sync.tick();
    } finally {
      console.error = error;
    }
    assert.equal(held.length, 2);
    assert.deepEqual(held[0], list);
    // The disk's error goes out with the next report.
    assert.match(reports[1]?.error ?? '', /cannot be kept on disk/);
  });

  it('stops reporting a disk error once what is held is what is on disk', async () => {
    const other = [definition({ id: ID_B, host: 'b.example.com' })];
    const first = [definition()];
    const { loop: sync, reports } = loop({ lists: [first, other, first, first] });
    // Written once, then the disk fails for the second list, then the first comes back.
    let fail = false;
    (sync as unknown as { store: { writeList: () => Promise<void> } }).store.writeList =
      async () => {
        if (fail) throw new Error('no space left on device');
      };
    const error = console.error;
    console.error = () => undefined;
    try {
      await sync.tick();
      fail = true;
      await sync.tick();
      await sync.tick();
      await sync.tick();
    } finally {
      console.error = error;
    }
    assert.match(reports[2]?.error ?? '', /cannot be kept/);
    assert.equal(reports[3]?.error, null);
  });

  it('says once that the API accepts it, and again after each failure that ended', async () => {
    const { loop: sync } = loop();
    const inside = sync as unknown as {
      api: { sync: () => Promise<Definition[]> };
      supervisor: { reconcileRoutes: () => Promise<void> };
      store: { writeList: () => Promise<void> };
      blockedUntil: number;
    };
    const lines: string[] = [];
    const { error, log } = console;
    console.error = (line: string) => void lines.push(line);
    console.log = (line: string) => void lines.push(line);
    const round = async (): Promise<string> => {
      lines.length = 0;
      await sync.tick();
      return lines.join('|');
    };
    const accepts = 'the API accepts the runner; its list is held';
    const good = inside.api.sync;
    try {
      assert.equal(await round(), accepts);
      assert.equal(await round(), '');
      inside.api.sync = async () => {
        throw new Unauthorized();
      };
      assert.match(await round(), /^the API does not accept the runner \(401\)/);
      // Waiting for the next try is not being accepted.
      assert.equal(await round(), '');
      inside.api.sync = good;
      inside.blockedUntil = 0;
      assert.equal(await round(), accepts);
      inside.api.sync = async () => {
        throw new Error('connect ECONNREFUSED');
      };
      assert.match(await round(), /^sync failed/);
      inside.api.sync = good;
      assert.equal(await round(), accepts);
      // The API answered, but the round did not end well: Caddy, then the disk.
      const routes = inside.supervisor.reconcileRoutes;
      inside.supervisor.reconcileRoutes = async () => {
        throw new Error('Caddy is away');
      };
      assert.match(await round(), /^tick failed: [^|]*$/);
      inside.supervisor.reconcileRoutes = routes;
      assert.equal(await round(), accepts);
      const write = inside.store.writeList;
      inside.store.writeList = async () => {
        throw new Error('no space left on device');
      };
      inside.api.sync = async () => [definition({ id: ID_B, host: 'b.example.com' })];
      assert.match(await round(), /^the list cannot be kept on disk[^|]*$/);
      inside.store.writeList = write;
      assert.equal(await round(), accepts);
    } finally {
      console.error = error;
      console.log = log;
    }
  });

  it('leaves no listener on the signal after a pause', async () => {
    const controller = new AbortController();
    for (let i = 0; i < 50; i += 1) await pause(1, controller.signal);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
});
